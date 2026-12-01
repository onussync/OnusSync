import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setCsrfToken } from '../src/services/api-client.ts';
import {
  fetchPlatformKnowledgeBaseDetail,
  fetchPlatformKnowledgeBases,
  invalidatePlatformKnowledgeCache,
  retryPlatformKnowledgeDocumentVersion,
} from '../src/services/platform-api.ts';
import { formatBytes } from '../src/utils/validation.ts';

function readFeatureFile(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api knowledge base endpoints target /api/v1/platform/knowledge-bases* and send CSRF on mutations', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null; body: string | null }> = [];
  setCsrfToken('csrf-kb-token');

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
    const documentId = '22222222-2222-4222-8222-222222222222';
    const versionId = '33333333-3333-4333-8333-333333333333';

    await fetchPlatformKnowledgeBases({
      status: 'active',
      healthStatus: 'degraded',
      search: 'Alpha',
      limit: 50,
      offset: 0,
    });
    await fetchPlatformKnowledgeBaseDetail(businessId, {
      documentStatus: 'failed',
      visibility: 'public',
      search: 'faq',
      limit: 25,
      offset: 0,
    });
    await retryPlatformKnowledgeDocumentVersion(documentId, versionId, 'Retry after outage');
    await invalidatePlatformKnowledgeCache(businessId, 'Cache refresh');

    assert.equal(calls.length, 4);
    assert.match(
      calls[0]!.url,
      /\/api\/v1\/platform\/knowledge-bases\?status=active&healthStatus=degraded&search=Alpha/,
    );
    assert.equal(calls[0]!.method, 'GET');
    assert.match(
      calls[1]!.url,
      /\/api\/v1\/platform\/knowledge-bases\/11111111-1111-4111-8111-111111111111\?documentStatus=failed&visibility=public&search=faq/,
    );
    assert.equal(
      calls[2]!.url,
      `/api/v1/platform/knowledge-bases/documents/${documentId}/versions/${versionId}/retry`,
    );
    assert.equal(calls[2]!.method, 'POST');
    assert.equal(calls[2]!.csrf, 'csrf-kb-token');
    assert.equal(calls[3]!.url, `/api/v1/platform/knowledge-bases/${businessId}/invalidate-cache`);
    assert.equal(calls[3]!.method, 'POST');
    assert.equal(calls[3]!.csrf, 'csrf-kb-token');
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('Knowledge Bases UI preserves async guards, privacy boundaries, and modal keyboard handling', () => {
  const kbView = readFeatureFile('../src/features/knowledge-bases/KnowledgeBasesView.tsx');
  const detailPanel = readFeatureFile(
    '../src/features/knowledge-bases/KnowledgeBaseDetailPanel.tsx',
  );
  const actionModal = readFeatureFile(
    '../src/features/knowledge-bases/KnowledgeBaseActionModal.tsx',
  );

  assert.match(kbView, /listSeqRef/);
  assert.match(kbView, /detailSeqRef/);
  assert.match(kbView, /isAbortError/);
  assert.match(actionModal, /event\.key === 'Escape'/);
  assert.doesNotMatch(kbView + detailPanel, /contentText/);
  assert.doesNotMatch(kbView + detailPanel, /chunkText/);
  assert.doesNotMatch(kbView + detailPanel, /\/businesses\//);
});

test('formatBytes formats byte counts cleanly across units', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
});

