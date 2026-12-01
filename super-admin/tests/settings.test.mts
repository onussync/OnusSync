import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setCsrfToken } from '../src/services/api-client.ts';
import {
  fetchPlatformSettings,
  fetchPlatformSettingsCategory,
  fetchPlatformSettingsHistory,
  resetPlatformSettingsCategory,
  updatePlatformSettingsCategory,
} from '../src/services/platform-api.ts';

test('platform settings API uses protected platform endpoints and sends CSRF for changes', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; csrf: string | null; body: string | null }> = [];
  setCsrfToken('settings-csrf-token');
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({ url: String(input), method: init?.method ?? 'GET', csrf: headers.get('x-csrf-token'), body: typeof init?.body === 'string' ? init.body : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    await fetchPlatformSettings();
    await fetchPlatformSettingsCategory('security');
    await fetchPlatformSettingsHistory('general');
    await updatePlatformSettingsCategory('general', { maintenanceMode: true }, 'Scheduled maintenance');
    await resetPlatformSettingsCategory('general', 'Maintenance completed');
    assert.deepEqual(requests.map((request) => request.url), [
      '/api/v1/platform/settings',
      '/api/v1/platform/settings/security',
      '/api/v1/platform/settings/general/history',
      '/api/v1/platform/settings/general',
      '/api/v1/platform/settings/general/reset',
    ]);
    assert.equal(requests[3]!.csrf, 'settings-csrf-token');
    assert.equal(requests[4]!.csrf, 'settings-csrf-token');
    assert.deepEqual(JSON.parse(requests[4]!.body ?? '{}'), { confirmation: 'RESET', reason: 'Maintenance completed' });
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('settings page exposes safe editing, read-only status, confirmation, history, and responsive category controls', () => {
  const view = readFileSync(new URL('../src/features/settings/PlatformSettingsView.tsx', import.meta.url), 'utf8');
  assert.match(view, /aria-label="Platform settings categories"/);
  assert.match(view, /Read only/);
  assert.match(view, /window\.confirm\(`Save/);
  assert.match(view, /Reset category/);
  assert.match(view, /Settings change history/);
  assert.match(view, /beforeunload/);
  assert.match(view, /Support website must use http or https/);
});
