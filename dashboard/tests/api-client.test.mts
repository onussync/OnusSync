import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApiClientError,
  apiRequest,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../src/services/api/client.ts';

test('apiRequest attaches credentials, CSRF header on mutations, and handles 401/429', async () => {
  const originalFetch = globalThis.fetch;
  const recorded: Array<{ url: string; method: string; csrf: string | null; credentials?: RequestCredentials }> = [];

  try {
    setCsrfToken('csrf-secret-123');
    let unauthorizedCalls = 0;
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      recorded.push({
        url: String(input),
        method: init?.method ?? 'GET',
        csrf: headers.get('X-CSRF-Token'),
        credentials: init?.credentials,
      });

      if (String(input).endsWith('/businesses')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (String(input).endsWith('/auth/login')) {
        return new Response(
          JSON.stringify({ error: { code: 'TOO_MANY_LOGIN_ATTEMPTS', message: 'Locked' } }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '45',
              'X-Request-Id': 'req-429',
            },
          },
        );
      }

      return new Response(
        JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Expired' } }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-401' },
        },
      );
    }) as typeof fetch;

    const getRes = await apiRequest<{ ok: boolean }>('/businesses');
    assert.equal(getRes.ok, true);
    assert.equal(recorded[0].csrf, null);
    assert.equal(recorded[0].credentials, 'include');

    await apiRequest<{ ok: boolean }>('/businesses', { method: 'POST', body: { name: 'Acme' } });
    assert.equal(recorded[1].csrf, 'csrf-secret-123');

    await assert.rejects(
      () => apiRequest('/auth/login', { method: 'POST', body: {}, skipUnauthorizedHandler: true }),
      (error: unknown) =>
        error instanceof ApiClientError &&
        error.status === 429 &&
        error.retryAfterSeconds === 45 &&
        error.requestId === 'req-429',
    );
    assert.equal(unauthorizedCalls, 0);

    await assert.rejects(
      () => apiRequest('/businesses/123', { method: 'PATCH', body: { name: 'Updated' } }),
      (error: unknown) =>
        error instanceof ApiClientError &&
        error.status === 401 &&
        error.code === 'AUTHENTICATION_REQUIRED',
    );
    assert.equal(unauthorizedCalls, 1);
  } finally {
    setCsrfToken(null);
    setUnauthorizedHandler(null);
    globalThis.fetch = originalFetch;
  }
});


test('a 401 from a request sent under an older session does not end the newer session', async () => {
  const originalFetch = globalThis.fetch;
  let unauthorizedCalls = 0;
  let releaseResponse: (() => void) | null = null;

  try {
    setCsrfToken('session-one');
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    const expired = () =>
      new Response(
        JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Expired' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );

    globalThis.fetch = (async () => {
      await new Promise<void>((resolve) => {
        releaseResponse = resolve;
      });
      return expired();
    }) as typeof fetch;

    // Request starts under session one, then the user signs in again before it returns.
    const stale = apiRequest('/businesses/biz-a/locations');
    await new Promise((resolve) => setImmediate(resolve));
    setCsrfToken('session-two');
    releaseResponse!();
    await assert.rejects(stale, (error: unknown) => error instanceof ApiClientError && error.status === 401);
    assert.equal(unauthorizedCalls, 0, 'stale 401 must not sign out the new session');

    // Concurrent 401s from the current session end it exactly once.
    globalThis.fetch = (async () => expired()) as typeof fetch;
    const results = await Promise.allSettled([
      apiRequest('/businesses/biz-a'),
      apiRequest('/businesses/biz-a/locations'),
      apiRequest('/businesses/biz-a/assistants'),
    ]);
    assert.ok(results.every((result) => result.status === 'rejected'));
    assert.equal(unauthorizedCalls, 1);
  } finally {
    setCsrfToken(null);
    setUnauthorizedHandler(null);
    globalThis.fetch = originalFetch;
  }
});
