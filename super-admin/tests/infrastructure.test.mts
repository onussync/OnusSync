import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchPlatformInfrastructureHistory,
  fetchPlatformInfrastructureMetrics,
  fetchPlatformInfrastructureOverview,
  fetchPlatformInfrastructureServiceDetail,
  fetchPlatformInfrastructureServices,
} from '../src/services/platform-api.ts';

test('infrastructure API client functions target /api/v1/platform/infrastructure/* with refresh flag', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    await fetchPlatformInfrastructureOverview();
    await fetchPlatformInfrastructureOverview({ refresh: true });
    await fetchPlatformInfrastructureServices({ refresh: true });
    await fetchPlatformInfrastructureServiceDetail('postgres', { refresh: true });
    await fetchPlatformInfrastructureMetrics();
    await fetchPlatformInfrastructureHistory();

    assert.equal(requestedUrls[0]?.endsWith('/api/v1/platform/infrastructure/overview'), true);
    assert.equal(
      requestedUrls[1]?.endsWith('/api/v1/platform/infrastructure/overview?refresh=true'),
      true,
    );
    assert.equal(
      requestedUrls[2]?.endsWith('/api/v1/platform/infrastructure/services?refresh=true'),
      true,
    );
    assert.equal(
      requestedUrls[3]?.endsWith('/api/v1/platform/infrastructure/services/postgres?refresh=true'),
      true,
    );
    assert.equal(requestedUrls[4]?.endsWith('/api/v1/platform/infrastructure/metrics'), true);
    assert.equal(requestedUrls[5]?.endsWith('/api/v1/platform/infrastructure/history'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

