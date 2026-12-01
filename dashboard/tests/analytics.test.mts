// Step 11.03: tenant analytics summary client (GET /businesses/:businessId/analytics/summary).
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAnalyticsError, getAnalyticsSummary, parseAnalyticsSummary } from '../src/features/analytics/api.ts';
import { defaultAnalyticsQuery, describeRange, isEmptySummary, validateAnalyticsRange } from '../src/features/analytics/dateRange.ts';
import { ApiClientError } from '../src/services/api/client.ts';

const owner = { businessId: 'biz-1', businessName: 'Biz One', role: 'owner' as const };

function makeSummary(overrides: Record<string, unknown> = {}) {
  return {
    metricsVersion: 'analytics-v1',
    businessId: 'biz-1',
    generatedAt: '2026-11-30T10:00:00.000Z',
    range: { from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z', timezone: 'UTC' },
    filters: { includePlayground: false, channels: ['visitor'] },
    conversations: { started: 3, byChannel: { visitor: 3 }, byStatus: { active: 1, pending_human: 1, human_active: 0, closed: 1 }, handoffsRequested: 1 },
    messages: { user: 5, assistant: 5, operator: 1 },
    ai: {
      responses: 5, byStatus: { completed: 3, abstained: 1 }, grounded: 2,
      cacheHits: { exact: 1, semantic: 0 }, byMode: { gemini: 3, mock: 1, unrecorded: 1 },
      tokens: { input: 300, output: 60, total: 360, responsesWithUsage: 4 },
      latencyMs: { sampleSize: 2, avg: 700, p50: 700, p95: 970, max: 1000 },
      estimatedCostUsd: { available: false, value: null, reason: 'No verified model pricing source is configured; token totals are reported instead.' },
    },
    leads: { total: 2, byOrigin: { visitor: 1, staff: 1 }, byStatus: { new: 1, contacted: 1, qualified: 0, archived: 0 } },
    bookings: { total: 2, byOrigin: { visitor: 1, staff: 1 }, byStatus: { pending_approval: 1, confirmed: 1, denied: 0, cancelled: 0, expired: 0 } },
    failures: {
      toolActions: 2, webhookDeliveries: 1, documentIngestion: 1,
      aiRequests: { available: false, value: null, reason: 'Failed AI requests are not persisted; only completed and abstained responses are recorded.' },
    },
    ...overrides,
  };
}

function mockFetch(handler: (url: string) => { status: number; body: unknown }) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const res = handler(String(input));
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = original; } };
}

test('parseAnalyticsSummary accepts the documented 10.04 contract and keeps unavailable metrics unavailable', () => {
  const summary = parseAnalyticsSummary({ analytics: makeSummary() }, 'biz-1');
  assert.equal(summary.ai.estimatedCostUsd.available, false);
  assert.equal(summary.ai.estimatedCostUsd.value, null);
  assert.equal(summary.failures.aiRequests.available, false);
  assert.equal(summary.ai.tokens.total, 360);
  // Empty sample: latency is null, not 0.
  const empty = parseAnalyticsSummary({ analytics: makeSummary({ ai: { ...makeSummary().ai, latencyMs: { sampleSize: 0, avg: null, p50: null, p95: null, max: null } } }) }, 'biz-1');
  assert.equal(empty.ai.latencyMs.avg, null);
});

test('parseAnalyticsSummary rejects another tenant, missing fields, negative or fractional counts, and fabricated metrics', () => {
  const reject = (body: unknown) => assert.throws(() => parseAnalyticsSummary(body, 'biz-1'), (e: unknown) => e instanceof ApiClientError && e.code === 'INVALID_ANALYTICS_RESPONSE');
  reject({ analytics: makeSummary({ businessId: 'biz-2' }) });
  reject({ analytics: { ...makeSummary(), messages: undefined } });
  reject({ analytics: makeSummary({ leads: { total: -1, byOrigin: {}, byStatus: {} } }) });
  reject({ analytics: makeSummary({ messages: { user: 1.5, assistant: 0, operator: 0 } }) });
  reject({ analytics: makeSummary({ range: { from: 'yesterday', to: '2026-11-01T00:00:00.000Z', timezone: 'UTC' } }) });
  // "unavailable" without a reason, or "available" without a real number, is not accepted.
  reject({ analytics: makeSummary({ failures: { ...makeSummary().failures, aiRequests: { available: false, value: 0, reason: 'x' } } }) });
  reject({ analytics: makeSummary({ failures: { ...makeSummary().failures, aiRequests: { available: false, value: null, reason: '' } } }) });
  reject({ analytics: makeSummary({ ai: { ...makeSummary().ai, estimatedCostUsd: { available: true, value: null } } }) });
  reject({ summary: makeSummary() });
  reject(null);
});

test('getAnalyticsSummary sends the range to the active workspace only and surfaces server errors', async () => {
  const ok = mockFetch(() => ({ status: 200, body: { analytics: makeSummary() } }));
  try {
    await getAnalyticsSummary(owner, { from: '2026-10-01', to: '2026-10-31', includePlayground: true }, new AbortController().signal);
    const url = new URL(ok.urls[0]!, 'http://localhost');
    assert.equal(url.pathname, '/api/v1/businesses/biz-1/analytics/summary');
    assert.deepEqual(Object.fromEntries(url.searchParams), { from: '2026-10-01', to: '2026-10-31', includePlayground: 'true' });
  } finally { ok.restore(); }

  const denied = mockFetch(() => ({ status: 403, body: { error: { code: 'TENANT_ACCESS_DENIED', message: 'You do not have access to this business.' } } }));
  try {
    await assert.rejects(
      getAnalyticsSummary(owner, defaultAnalyticsQuery(), new AbortController().signal),
      (e: unknown) => e instanceof ApiClientError && e.status === 403 && /permission/.test(formatAnalyticsError(e)),
    );
  } finally { denied.restore(); }

  const badRange = mockFetch(() => ({ status: 400, body: { error: { code: 'INVALID_DATE_RANGE', message: '"from" must be earlier than "to".' } } }));
  try {
    await assert.rejects(getAnalyticsSummary(owner, defaultAnalyticsQuery(), new AbortController().signal), (e: unknown) => formatAnalyticsError(e) === '"from" must be earlier than "to".');
  } finally { badRange.restore(); }

  await assert.rejects(
    getAnalyticsSummary({ ...owner, businessId: '' }, defaultAnalyticsQuery(), new AbortController().signal),
    (e: unknown) => e instanceof ApiClientError && e.status === 403,
  );
});

test('validateAnalyticsRange mirrors the backend window rules', () => {
  assert.equal(validateAnalyticsRange({ from: '2026-11-01', to: '2026-11-01' }), null, 'a single day is valid');
  assert.match(validateAnalyticsRange({ from: '2026-11-02', to: '2026-11-01' }) ?? '', /on or before/);
  assert.match(validateAnalyticsRange({ from: '2026-02-30', to: '2026-03-01' }) ?? '', /valid/);
  assert.match(validateAnalyticsRange({ from: '', to: '2026-03-01' }) ?? '', /valid/);
  assert.equal(validateAnalyticsRange({ from: '2025-01-01', to: '2025-12-31' }), null);
  assert.equal(validateAnalyticsRange({ from: '2024-01-01', to: '2024-12-31' }), null, '366 days (leap year) is the maximum');
  assert.match(validateAnalyticsRange({ from: '2024-01-01', to: '2025-01-01' }) ?? '', /366 days/);
});

test('default range, inclusive display range, and empty-dataset detection', () => {
  assert.deepEqual(defaultAnalyticsQuery(new Date('2026-12-01T18:30:00Z')), { from: '2026-11-02', to: '2026-12-01', includePlayground: false });
  assert.deepEqual(describeRange({ from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z', timezone: 'UTC' }), { from: '2026-10-01', to: '2026-10-31' });
  const base = parseAnalyticsSummary({ analytics: makeSummary() }, 'biz-1');
  assert.equal(isEmptySummary(base), false);
  const zeros = parseAnalyticsSummary({ analytics: makeSummary({
    conversations: { started: 0, byChannel: {}, byStatus: { active: 0, pending_human: 0, human_active: 0, closed: 0 }, handoffsRequested: 0 },
    messages: { user: 0, assistant: 0, operator: 0 },
    ai: { ...makeSummary().ai, responses: 0, byStatus: { completed: 0, abstained: 0 }, grounded: 0, cacheHits: { exact: 0, semantic: 0 }, byMode: { gemini: 0, mock: 0, unrecorded: 0 }, tokens: { input: 0, output: 0, total: 0, responsesWithUsage: 0 }, latencyMs: { sampleSize: 0, avg: null, p50: null, p95: null, max: null } },
    leads: { total: 0, byOrigin: {}, byStatus: {} },
    bookings: { total: 0, byOrigin: {}, byStatus: {} },
    failures: { ...makeSummary().failures, toolActions: 0, webhookDeliveries: 0, documentIngestion: 0 },
  }) }, 'biz-1');
  assert.equal(isEmptySummary(zeros), true);
});
