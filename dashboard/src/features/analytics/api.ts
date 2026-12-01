import { apiRequest, ApiClientError } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types.ts';
import type { AnalyticsQuery, AnalyticsSummary, CountMap, OptionalMetric, OriginStatusCounts } from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isNullableMeasure = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const isInstant = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));

function hasCounts(v: unknown, keys: readonly string[]): v is Record<string, number> {
  return isRecord(v) && keys.every((k) => isCount(v[k]));
}

function isCountMap(v: unknown): v is CountMap {
  return isRecord(v) && Object.values(v).every(isCount);
}

function isOriginStatus(v: unknown): v is OriginStatusCounts {
  return isRecord(v) && isCount(v.total) && isCountMap(v.byOrigin) && isCountMap(v.byStatus);
}

/** Unavailable metrics must carry a reason; an available one must carry a real number. */
function isOptionalMetric(v: unknown): v is OptionalMetric {
  if (!isRecord(v)) return false;
  if (v.available === false) return v.value === null && typeof v.reason === 'string' && v.reason.trim().length > 0;
  return v.available === true && typeof v.value === 'number' && Number.isFinite(v.value) && v.value >= 0;
}

/**
 * Accepts the summary only when every field has the documented shape and it belongs to the
 * active workspace. Anything else is rejected rather than partially rendered.
 */
export function parseAnalyticsSummary(raw: unknown, businessId: string): AnalyticsSummary {
  const body = isRecord(raw) ? raw.analytics : undefined;
  const ok =
    isRecord(body) &&
    typeof body.metricsVersion === 'string' &&
    body.businessId === businessId &&
    isInstant(body.generatedAt) &&
    isRecord(body.range) && isInstant(body.range.from) && isInstant(body.range.to) && typeof body.range.timezone === 'string' &&
    isRecord(body.filters) && typeof body.filters.includePlayground === 'boolean' &&
    Array.isArray(body.filters.channels) && body.filters.channels.every((c) => typeof c === 'string') &&
    isRecord(body.conversations) && isCount(body.conversations.started) && isCount(body.conversations.handoffsRequested) &&
    isCountMap(body.conversations.byChannel) && isCountMap(body.conversations.byStatus) &&
    hasCounts(body.messages, ['user', 'assistant', 'operator']) &&
    isRecord(body.ai) && isCount(body.ai.responses) && isCount(body.ai.grounded) &&
    hasCounts(body.ai.byStatus, ['completed', 'abstained']) &&
    hasCounts(body.ai.cacheHits, ['exact', 'semantic']) &&
    isCountMap(body.ai.byMode) &&
    hasCounts(body.ai.tokens, ['input', 'output', 'total', 'responsesWithUsage']) &&
    isRecord(body.ai.latencyMs) && isCount(body.ai.latencyMs.sampleSize) &&
    ['avg', 'p50', 'p95', 'max'].every((k) => isNullableMeasure((body.ai as { latencyMs: Record<string, unknown> }).latencyMs[k])) &&
    isOptionalMetric(body.ai.estimatedCostUsd) &&
    isOriginStatus(body.leads) &&
    isOriginStatus(body.bookings) &&
    hasCounts(body.failures, ['toolActions', 'webhookDeliveries', 'documentIngestion']) &&
    isOptionalMetric(body.failures.aiRequests);

  if (!ok) {
    throw new ApiClientError({
      status: 502,
      code: 'INVALID_ANALYTICS_RESPONSE',
      message: 'The analytics response could not be verified for this workspace.',
    });
  }
  return body as unknown as AnalyticsSummary;
}

export async function getAnalyticsSummary(
  membership: UserMembershipSummary,
  query: AnalyticsQuery,
  signal: AbortSignal,
): Promise<AnalyticsSummary> {
  if (!membership.businessId || !['owner', 'operator'].includes(membership.role)) {
    throw new ApiClientError({ status: 403, code: 'INSUFFICIENT_PERMISSIONS', message: 'No authorized workspace.' });
  }
  const params = new URLSearchParams({
    from: query.from,
    to: query.to,
    includePlayground: String(query.includePlayground),
  });
  const raw = await apiRequest<unknown>(
    `/businesses/${encodeURIComponent(membership.businessId)}/analytics/summary?${params.toString()}`,
    { signal },
  );
  signal.throwIfAborted();
  return parseAnalyticsSummary(raw, membership.businessId);
}

export function formatAnalyticsError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 403) return 'You do not have permission to view analytics for this workspace.';
    // 400 INVALID_DATE_RANGE / VALIDATION_ERROR messages describe the query only, so they are shown as-is.
    return error.message;
  }
  return error instanceof Error ? error.message : 'Unable to load analytics.';
}
