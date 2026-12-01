import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setCsrfToken } from '../src/services/api-client.ts';
import {
  disablePlatformWidget,
  enablePlatformWidget,
  fetchPlatformWidgetDetail,
  fetchPlatformWidgets,
} from '../src/services/platform-api.ts';

function readFeatureFile(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api widget endpoints target /api/v1/platform/widgets* and send CSRF on mutations', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null; body: string | null }> = [];
  setCsrfToken('csrf-widgets-token');

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      csrf: headers.get('x-csrf-token'),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const businessId = '11111111-1111-4111-8111-111111111111';
    const installationId = '22222222-2222-4222-8222-222222222222';

    await fetchPlatformWidgets({
      businessId,
      status: 'active',
      healthStatus: 'healthy',
      search: 'Support',
      limit: 50,
      offset: 0,
    });
    await fetchPlatformWidgetDetail(installationId);
    await disablePlatformWidget(installationId, 'Origin abuse');
    await enablePlatformWidget(installationId, 'Resolved');

    assert.equal(calls.length, 4);
    assert.match(
      calls[0]!.url,
      /\/api\/v1\/platform\/widgets\?businessId=11111111-1111-4111-8111-111111111111&status=active&healthStatus=healthy&search=Support/,
    );
    assert.equal(calls[0]!.method, 'GET');
    assert.equal(calls[1]!.url, `/api/v1/platform/widgets/${installationId}`);
    assert.equal(calls[2]!.url, `/api/v1/platform/widgets/${installationId}/disable`);
    assert.equal(calls[2]!.method, 'POST');
    assert.equal(calls[2]!.csrf, 'csrf-widgets-token');
    assert.equal(calls[3]!.url, `/api/v1/platform/widgets/${installationId}/enable`);
    assert.equal(calls[3]!.method, 'POST');
    assert.equal(calls[3]!.csrf, 'csrf-widgets-token');
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('Widgets UI preserves async guards, privacy boundaries, and modal keyboard handling', () => {
  const widgetsView = readFeatureFile('../src/features/widgets/WidgetsView.tsx');
  const detailPanel = readFeatureFile('../src/features/widgets/WidgetDetailPanel.tsx');
  const actionModal = readFeatureFile('../src/features/widgets/WidgetActionModal.tsx');

  assert.match(widgetsView, /listSeqRef/);
  assert.match(widgetsView, /detailSeqRef/);
  assert.match(widgetsView, /isAbortError/);
  assert.match(detailPanel, /logsSeqRef/);
  assert.match(actionModal, /event\.key === 'Escape'/);
  assert.doesNotMatch(widgetsView + detailPanel, /tokenHash/);
  assert.doesNotMatch(widgetsView + detailPanel, /\/businesses\//);
});

