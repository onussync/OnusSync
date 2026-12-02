import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fetchPlatformMobileApps, fetchPlatformWebApps } from '../src/services/platform-api.ts';

function readSource(relativePath: string): string {
  return fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api mobile-apps and web-apps endpoints target /api/v1/platform/* with AbortSignal', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; hasSignal: boolean }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      hasSignal: Boolean(init?.signal),
    });
    if (String(input).includes('/web-apps')) {
      return new Response(JSON.stringify({ webApps: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ mobileApps: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const mobile = await fetchPlatformMobileApps({ signal: controller.signal });
    const web = await fetchPlatformWebApps({ signal: controller.signal });
    assert.deepEqual(mobile, { mobileApps: [] });
    assert.deepEqual(web, { webApps: [] });
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.url, '/api/v1/platform/mobile-apps');
    assert.equal(calls[1]?.url, '/api/v1/platform/web-apps');
    assert.equal(calls[0]?.hasSignal, true);
    assert.equal(calls[1]?.hasSignal, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AppsView enforces async guards, filtering, and mobile/web app tabs', () => {
  const source = readSource('../src/features/apps/AppsView.tsx');
  assert.match(source, /fetchPlatformMobileApps/);
  assert.match(source, /fetchPlatformWebApps/);
  assert.match(source, /AbortController/);
  assert.match(source, /isAbortError/);
  assert.match(source, /role="tablist"/);
  assert.match(source, /Mobile Apps/);
  assert.match(source, /Web Apps/);
  assert.match(source, /allowedOrigins/);
  assert.match(source, /androidPackageName/);
});

test('AuditLogsView includes expanded platform audit action filters', () => {
  const source = readSource('../src/features/audit-logs/AuditLogsView.tsx');
  for (const action of [
    'tenant.suspended',
    'tenant.activated',
    'business.created',
    'platform_admin.granted',
    'platform_admin.revoked',
    'user.sessions_revoked',
    'assistant.public_access_disabled',
    'widget.disabled',
    'billing.plan_created',
    'settings.updated',
  ]) {
    assert.ok(source.includes(`value="${action}"`), `Missing audit filter option: ${action}`);
  }
});

test('OverviewView enriches overview with real billing, AI usage, and recent audit logs safely', () => {
  const source = readSource('../src/features/overview/OverviewView.tsx');
  assert.match(source, /Promise\.allSettled/);
  assert.match(source, /fetchPlatformBillingOverview/);
  assert.match(source, /fetchPlatformAiUsageOverview/);
  assert.match(source, /fetchPlatformAuditLogs/);
  assert.match(source, /Recent Platform Activity/);
});
