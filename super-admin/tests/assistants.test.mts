import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setCsrfToken } from '../src/services/api-client.ts';
import {
  disablePlatformAssistantPublicAccess,
  enablePlatformAssistantPublicAccess,
  fetchPlatformAssistantDetail,
  fetchPlatformAssistants,
} from '../src/services/platform-api.ts';

function readFeatureFile(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api assistant endpoints target /api/v1/platform/assistants* and send CSRF on mutations', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null; body: string | null }> = [];
  setCsrfToken('csrf-assistants-token');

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
    const assistantId = '11111111-1111-4111-8111-111111111111';
    const businessId = '22222222-2222-4222-8222-222222222222';

    await fetchPlatformAssistants({
      businessId,
      publishState: 'published',
      publicAccessStatus: 'active',
      search: 'concierge',
      limit: 25,
      offset: 0,
    });
    await fetchPlatformAssistantDetail(assistantId);
    await disablePlatformAssistantPublicAccess(assistantId, 'Tool error spike');
    await enablePlatformAssistantPublicAccess(assistantId, 'Resolved');

    assert.equal(calls.length, 4);
    assert.match(
      calls[0]!.url,
      /\/api\/v1\/platform\/assistants\?businessId=22222222-2222-4222-8222-222222222222&publishState=published&publicAccessStatus=active&search=concierge/,
    );
    assert.equal(calls[0]!.method, 'GET');
    assert.equal(calls[1]!.url, `/api/v1/platform/assistants/${assistantId}`);
    assert.equal(calls[2]!.url, `/api/v1/platform/assistants/${assistantId}/public-access/disable`);
    assert.equal(calls[2]!.method, 'POST');
    assert.equal(calls[2]!.csrf, 'csrf-assistants-token');
    assert.equal(calls[3]!.url, `/api/v1/platform/assistants/${assistantId}/public-access/enable`);
    assert.equal(calls[3]!.method, 'POST');
    assert.equal(calls[3]!.csrf, 'csrf-assistants-token');
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('Assistants UI components preserve async guards, privacy boundaries, and modal keyboard handling', () => {
  const assistantsView = readFeatureFile('../src/features/assistants/AssistantsView.tsx');
  const detailPanel = readFeatureFile('../src/features/assistants/AssistantDetailPanel.tsx');
  const accessModal = readFeatureFile('../src/features/assistants/AssistantPublicAccessModal.tsx');

  assert.match(assistantsView, /listSeqRef/);
  assert.match(assistantsView, /detailSeqRef/);
  assert.match(assistantsView, /isAbortError/);
  assert.match(detailPanel, /logsSeqRef/);
  assert.match(accessModal, /event\.key === 'Escape'/);
  assert.doesNotMatch(assistantsView + detailPanel, /systemInstructions/);
  assert.doesNotMatch(assistantsView + detailPanel, /\/conversations/);
  assert.doesNotMatch(assistantsView + detailPanel, /\/businesses\//);
});

