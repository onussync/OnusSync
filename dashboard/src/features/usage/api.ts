import { apiRequest, ApiClientError } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types.ts';
import type { ChannelUsage, TenantUsage } from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function isChannelUsage(v: unknown): v is ChannelUsage {
  return (
    isRecord(v) &&
    ['requests', 'inputTokens', 'outputTokens', 'totalTokens', 'cacheHits'].every((k) => isCount(v[k])) &&
    (v.cost === undefined || (isRecord(v.cost) && typeof v.cost.configured === 'boolean'))
  );
}

/** Accepts the response only when it has the documented shape and belongs to the active workspace. */
export function parseTenantUsage(raw: unknown, businessId: string): TenantUsage {
  const body = isRecord(raw) ? raw.usage : undefined;
  const channels = isRecord(body) ? body.channels : undefined;
  const byChannel = isRecord(channels) ? channels.byChannel : undefined;
  const ok =
    isRecord(body) &&
    body.businessId === businessId &&
    isRecord(body.limits) &&
    isRecord(body.period) &&
    isCount(body.period.requests) &&
    isCount(body.period.tokens) &&
    isRecord(channels) &&
    isChannelUsage(channels.total) &&
    isRecord(byChannel) &&
    isChannelUsage(byChannel.widget) &&
    isChannelUsage(byChannel.mobile) &&
    isChannelUsage(byChannel.playground) &&
    isCount(channels.inFlightRequests) &&
    isCount(channels.refundedRequests);

  if (!ok) {
    throw new ApiClientError({
      status: 502,
      code: 'INVALID_USAGE_RESPONSE',
      message: 'The usage response could not be verified for this workspace.',
    });
  }
  return body as unknown as TenantUsage;
}

export async function getTenantUsage(membership: UserMembershipSummary, signal: AbortSignal): Promise<TenantUsage> {
  if (!membership.businessId || !['owner', 'operator'].includes(membership.role)) {
    throw new ApiClientError({ status: 403, code: 'INSUFFICIENT_PERMISSIONS', message: 'No authorized workspace.' });
  }
  const raw = await apiRequest<unknown>(`/businesses/${encodeURIComponent(membership.businessId)}/analytics/usage`, { signal });
  signal.throwIfAborted();
  return parseTenantUsage(raw, membership.businessId);
}
