import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  fetchPlatformAiUsageModels,
  fetchPlatformAiUsageOverview,
  fetchPlatformAiUsageProviders,
  fetchPlatformAiUsageTenantDetail,
  fetchPlatformAiUsageTenants,
  fetchPlatformAiUsageTrends,
} from '../src/services/platform-api.ts';

function readFeatureFile(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api AI usage endpoints target /api/v1/platform/ai-usage/* with filters', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const businessId = '11111111-1111-4111-8111-111111111111';
    const scope = {
      from: '2026-11-01',
      to: '2026-11-30',
      businessId,
      provider: 'gemini' as const,
      model: 'gemini-2.5-flash-lite',
    };

    await fetchPlatformAiUsageOverview(scope);
    await fetchPlatformAiUsageTrends(scope);
    await fetchPlatformAiUsageTenants({
      ...scope,
      sortBy: 'totalTokens',
      sortOrder: 'desc',
      limit: 25,
      offset: 0,
    });
    await fetchPlatformAiUsageTenantDetail(businessId, { from: '2026-11-01', to: '2026-11-30' });
    await fetchPlatformAiUsageModels({ ...scope, limit: 25, offset: 0 });
    await fetchPlatformAiUsageProviders(scope);

    assert.equal(calls.length, 6);
    assert.match(calls[0]!.url, /\/api\/v1\/platform\/ai-usage\/overview\?from=2026-11-01/);
    assert.match(calls[1]!.url, /\/api\/v1\/platform\/ai-usage\/trends\?from=2026-11-01/);
    assert.match(calls[2]!.url, /\/api\/v1\/platform\/ai-usage\/tenants\?.*sortBy=totalTokens/);
    assert.match(
      calls[3]!.url,
      /\/api\/v1\/platform\/ai-usage\/tenants\/11111111-1111-4111-8111-111111111111\?from=2026-11-01/,
    );
    assert.match(calls[4]!.url, /\/api\/v1\/platform\/ai-usage\/models\?from=2026-11-01/);
    assert.match(calls[5]!.url, /\/api\/v1\/platform\/ai-usage\/providers\?from=2026-11-01/);
    for (const call of calls) {
      assert.equal(call.method, 'GET');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AiUsageView and AiUsageTenantDetailPanel enforce async guards, cost-unavailable state, and privacy', () => {
  const aiUsageView = readFeatureFile('../src/features/ai-usage/AiUsageView.tsx');
  const detailPanel = readFeatureFile('../src/features/ai-usage/AiUsageTenantDetailPanel.tsx');

  assert.match(aiUsageView, /dataSeqRef/);
  assert.match(aiUsageView, /detailSeqRef/);
  assert.match(aiUsageView, /isAbortError/);
  assert.match(aiUsageView, /Estimated Cost: Unavailable/);
  assert.match(detailPanel, /Unavailable/);
  assert.doesNotMatch(aiUsageView + detailPanel, /\/businesses\//);
  assert.doesNotMatch(aiUsageView + detailPanel, /\/conversations/);
});

