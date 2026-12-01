import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ApiClientError,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../src/services/api-client.ts';
import { fetchPlatformMe, fetchPlatformOverview } from '../src/services/platform-api.ts';

test('api-client sessionEpoch prevents stale 401 from clearing a newer login session', async () => {
  const originalFetch = globalThis.fetch;
  let unauthorizedCalls = 0;

  try {
    setCsrfToken('old-csrf');
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    globalThis.fetch = (async () => {
      // Simulate a new login completing while the old request was in flight.
      setCsrfToken('new-csrf');
      return new Response(
        JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Old session expired' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    await assert.rejects(
      () => fetchPlatformOverview(),
      (err: unknown) => err instanceof ApiClientError && err.status === 401,
    );
    assert.equal(unauthorizedCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
    setUnauthorizedHandler(null);
  }
});

test('api-client handles 403 and non-JSON error responses without triggering unauthorizedHandler', async () => {
  const originalFetch = globalThis.fetch;
  let unauthorizedCalls = 0;

  try {
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    globalThis.fetch = (async () =>
      new Response('Forbidden Gateway', {
        status: 403,
        headers: { 'Content-Type': 'text/plain', 'X-Request-Id': 'req-403' },
      })) as typeof fetch;

    await assert.rejects(
      () => fetchPlatformOverview(),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 403 &&
        err.code === 'HTTP_ERROR' &&
        err.requestId === 'req-403',
    );
    assert.equal(unauthorizedCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setUnauthorizedHandler(null);
  }
});

test('fetchPlatformMe forwards AbortSignal and skips unauthorizedHandler', async () => {
  const originalFetch = globalThis.fetch;
  let unauthorizedCalls = 0;

  try {
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.ok(init?.signal instanceof AbortSignal);
      return new Response(
        JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED', message: 'Not signed in' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const controller = new AbortController();
    await assert.rejects(
      () => fetchPlatformMe({ signal: controller.signal }),
      (err: unknown) => err instanceof ApiClientError && err.status === 401,
    );
    assert.equal(unauthorizedCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setUnauthorizedHandler(null);
  }
});

test('Phase 14.03.03 hardening regressions in LoginForm, App, TenantsView, TenantActionModal, and AuditLogsView', () => {
  const loginSrc = readFileSync(
    new URL('../src/features/auth/LoginForm.tsx', import.meta.url),
    'utf8',
  );
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const tenantsSrc = readFileSync(
    new URL('../src/features/tenants/TenantsView.tsx', import.meta.url),
    'utf8',
  );
  const modalSrc = readFileSync(
    new URL('../src/features/tenants/TenantActionModal.tsx', import.meta.url),
    'utf8',
  );
  const auditSrc = readFileSync(
    new URL('../src/features/audit-logs/AuditLogsView.tsx', import.meta.url),
    'utf8',
  );

  // LoginForm duplicate-submit guard, disabled inputs, and sessionNotice
  assert.equal(loginSrc.includes('if (submitting) {\n      return;\n    }'), true);
  assert.equal(loginSrc.includes('sessionNotice'), true);
  assert.equal(loginSrc.includes('disabled={submitting}'), true);

  // App bootstrap AbortController, active status check, session expiry notice, and filter version
  assert.equal(appSrc.includes('fetchPlatformMe({ signal: controller.signal })'), true);
  assert.equal(appSrc.includes("me.platformAdmin.status !== 'active'"), true);
  assert.equal(appSrc.includes('setSessionNotice('), true);
  assert.equal(appSrc.includes('tenantFilterVersion'), true);
  assert.equal(appSrc.includes('auditFilterVersion'), true);

  // TenantsView clears mismatched selectedTenant before loading and labels search input
  assert.equal(
    tenantsSrc.includes('setSelectedTenant((prev) => (prev && prev.id === businessId ? prev : null))'),
    true,
  );
  assert.equal(tenantsSrc.includes('aria-label="Search business name"'), true);

  // TenantActionModal Escape key dismissal and aria-invalid
  assert.equal(modalSrc.includes("event.key === 'Escape' && !submitting"), true);
  assert.equal(modalSrc.includes('aria-invalid={Boolean(displayedError)}'), true);

  // AuditLogsView clears targetIdError on input edit and clears expandedLogId on reload
  assert.equal(auditSrc.includes('setExpandedLogId(null)'), true);
  assert.equal(auditSrc.includes('setTargetIdError(null)'), true);
});

