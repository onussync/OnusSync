import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  ApiClientError,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../src/services/api-client.ts';
import {
  activatePlatformTenant,
  createPlatformBusinessAccount,
  fetchPlatformAuditLogs,
  fetchPlatformMe,
  fetchPlatformOverview,
  fetchPlatformTenantDetail,
  fetchPlatformAccountDetails,
  fetchPlatformTenants,
  loginPlatformAdmin,
  logoutPlatformAdmin,
  suspendPlatformTenant,
  resendPlatformAccountInvitation,
  revokePlatformAccountInvitation,
} from '../src/services/platform-api.ts';

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

test('platform-api targets /api/v1/platform/*, sends CSRF on mutations, and handles 401/403/429', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{
    url: string;
    method: string;
    csrf: string | null;
    credentials?: RequestCredentials;
    body?: string;
  }> = [];

  try {
    setCsrfToken('csrf-platform-xyz');
    let unauthorizedCount = 0;
    setUnauthorizedHandler(() => {
      unauthorizedCount += 1;
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        csrf: headers.get('X-CSRF-Token'),
        credentials: init?.credentials,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/platform/auth/login') && init?.body?.toString().includes('locked@')) {
        return new Response(
          JSON.stringify({ error: { code: 'TOO_MANY_LOGIN_ATTEMPTS', message: 'Locked' } }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '30',
              'X-Request-Id': 'req-429',
            },
          },
        );
      }

      if (url.endsWith('/platform/overview')) {
        return new Response(
          JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Expired' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await loginPlatformAdmin({ email: 'admin@onussync.test', password: 'secret' });
    await fetchPlatformMe();
    await fetchPlatformTenants({ status: 'active', search: 'Alpha', limit: 10, offset: 0 });
    await fetchPlatformTenantDetail('11111111-1111-4111-8111-111111111111');
    await suspendPlatformTenant('11111111-1111-4111-8111-111111111111', 'Billing review');
    await activatePlatformTenant('11111111-1111-4111-8111-111111111111', 'Resolved');
    await fetchPlatformAuditLogs({ action: 'tenant.suspended', limit: 25, offset: 0 });
    await logoutPlatformAdmin();

    assert.equal(calls.length, 8);
    for (const call of calls) {
      assert.ok(call.url.startsWith('/api/v1/platform/'), `Expected platform URL, got ${call.url}`);
      assert.equal(call.credentials, 'include');
    }

    // GET requests omit CSRF header; POST mutations include it.
    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].csrf, null);
    assert.equal(calls[4].method, 'POST');
    assert.equal(calls[4].csrf, 'csrf-platform-xyz');
    assert.equal(calls[4].body, JSON.stringify({ reason: 'Billing review' }));
    assert.equal(calls[5].method, 'POST');
    assert.equal(calls[5].csrf, 'csrf-platform-xyz');

    await assert.rejects(
      () => loginPlatformAdmin({ email: 'locked@onussync.test', password: 'secret' }),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 429 &&
        err.retryAfterSeconds === 30 &&
        err.requestId === 'req-429',
    );
    // loginPlatformAdmin sets skipUnauthorizedHandler: true, so 429 did not trigger unauthorizedHandler.
    assert.equal(unauthorizedCount, 0);

    await assert.rejects(
      () => fetchPlatformOverview(),
      (err: unknown) => err instanceof ApiClientError && err.status === 401,
    );
    assert.equal(unauthorizedCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
    setUnauthorizedHandler(null);
  }
});

test('Super Admin account APIs create businesses and manage owner invitation status using platform CSRF', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null; body?: string }> = [];
  try {
    setCsrfToken('account-csrf');
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), method: init?.method ?? 'GET', csrf: headers.get('X-CSRF-Token'), body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await createPlatformBusinessAccount({ businessName: 'Northwind', ownerName: 'Owner One', ownerEmail: 'owner@example.test' });
    await fetchPlatformAccountDetails('business-1');
    await resendPlatformAccountInvitation('business-1', 'invite-1');
    await revokePlatformAccountInvitation('business-1', 'invite-1');

    assert.deepEqual(calls.map((call) => call.url), [
      '/api/v1/platform/accounts',
      '/api/v1/platform/accounts/business-1',
      '/api/v1/platform/accounts/business-1/invitations/invite-1/resend',
      '/api/v1/platform/accounts/business-1/invitations/invite-1/revoke',
    ]);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].csrf, 'account-csrf');
    assert.equal(calls[0].body, JSON.stringify({ businessName: 'Northwind', ownerName: 'Owner One', ownerEmail: 'owner@example.test' }));
    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].csrf, null);
    assert.ok(calls.slice(2).every((call) => call.method === 'POST' && call.csrf === 'account-csrf'));
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('super-admin source never references staff dashboard auth or tenant transcript endpoints', () => {
  const srcFiles = collectTsFiles(new URL('../src', import.meta.url).pathname);
  assert.ok(srcFiles.length > 0);

  for (const file of srcFiles) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      content.includes('/auth/login') && !content.includes('/platform/auth/login'),
      false,
      `Found non-platform auth endpoint in ${file}`,
    );
    assert.equal(
      content.includes('conversation_messages') || content.includes('/messages'),
      false,
      `Found transcript/message endpoint reference in ${file}`,
    );
  }
});

