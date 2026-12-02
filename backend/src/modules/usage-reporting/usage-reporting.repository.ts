import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { loadTenantEntitlement } from '../entitlements/entitlements.repository.js';
import { evaluateTenantService } from '../entitlements/entitlements.policy.js';

// Mobile 09: read-only usage reporting over the Mobile 02 period counters (tenant_ai_usage_periods)
// and the per-request ledger (tenant_ai_usage_events). Nothing here writes, prices or charges.
// Stored channel names map to product names: `visitor` is the website widget.

export const USAGE_CHANNELS = ['widget', 'mobile', 'playground'] as const;
export type UsageChannelLabel = (typeof USAGE_CHANNELS)[number];

const CHANNEL_LABELS: Record<string, UsageChannelLabel> = {
  visitor: 'widget',
  mobile: 'mobile',
  playground: 'playground',
};

export interface ChannelUsage {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHits: number;
  costMicros: number;
}

export interface UsageBreakdown {
  byChannel: Record<UsageChannelLabel, ChannelUsage>;
  total: ChannelUsage;
  /** Requests reserved but not yet settled (their tokens are not known yet). */
  inFlightRequests: number;
  /** Requests refunded because the AI service did not answer; they do not count toward the limit. */
  refundedRequests: number;
}

const emptyChannel = (): ChannelUsage => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  cacheHits: 0,
  costMicros: 0,
});

function emptyBreakdown(): UsageBreakdown {
  return {
    byChannel: { widget: emptyChannel(), mobile: emptyChannel(), playground: emptyChannel() },
    total: emptyChannel(),
    inFlightRequests: 0,
    refundedRequests: 0,
  };
}

interface EventAggregateRow {
  channel: string;
  status: string;
  requests: number;
  input_tokens: string;
  output_tokens: string;
  total_tokens: string;
  cache_hits: number;
  cost_micros: string;
}

function foldEventRows(rows: EventAggregateRow[]): UsageBreakdown {
  const breakdown = emptyBreakdown();

  for (const row of rows) {
    if (row.status === 'released') {
      breakdown.refundedRequests += row.requests;
      continue;
    }

    if (row.status === 'reserved') {
      breakdown.inFlightRequests += row.requests;
    }

    const label = CHANNEL_LABELS[row.channel];
    if (label === undefined) continue;

    // Reserved requests count toward the allowance (as in enforcement) with zero tokens so far.
    for (const target of [breakdown.byChannel[label], breakdown.total]) {
      target.requests += row.requests;
      target.inputTokens += Number(row.input_tokens);
      target.outputTokens += Number(row.output_tokens);
      target.totalTokens += Number(row.total_tokens);
      target.cacheHits += row.cache_hits;
      target.costMicros += Number(row.cost_micros);
    }
  }

  return breakdown;
}

const EVENT_AGGREGATE_SELECT = `
  SELECT channel, status, count(*)::int AS requests,
         COALESCE(sum(input_tokens), 0) AS input_tokens,
         COALESCE(sum(output_tokens), 0) AS output_tokens,
         COALESCE(sum(total_tokens), 0) AS total_tokens,
         (count(*) FILTER (WHERE cache_hit))::int AS cache_hits,
         COALESCE(sum(cost_micros), 0) AS cost_micros
    FROM tenant_ai_usage_events`;

export function costReport(totalMicros: number): { configured: boolean; micros: number | null; usd: number | null } {
  const configured = env.aiInputCostMicrosPerMillionTokens > 0 || env.aiOutputCostMicrosPerMillionTokens > 0;
  return configured
    ? { configured, micros: totalMicros, usd: totalMicros / 1_000_000 }
    : { configured, micros: null, usd: null };
}

export interface TenantUsageSummary {
  businessId: string;
  tenantStatus: string;
  subscription: {
    status: string;
    serviceable: boolean;
    periodStart: string;
    periodEnd: string;
    /** When the allowance resets: the start of the next billing period. */
    resetsAt: string;
  } | null;
  limits: { aiRequests: number | null; aiTokens: number | null };
  period: {
    requests: number;
    tokens: number;
    remainingRequests: number | null;
    remainingTokens: number | null;
    /** Counted before per-channel metering existed (no ledger row), so not attributable. */
    unattributedRequests: number;
    unattributedTokens: number;
  };
  channels: UsageBreakdown;
  history: Array<{ periodStart: string; periodEnd: string; requests: number; tokens: number }>;
}

/** Usage of one tenant's current subscription period, by channel, plus recent period totals. */
export async function readTenantUsageSummary(businessId: string): Promise<TenantUsageSummary> {
  const entitlement = await loadTenantEntitlement(postgresPool, businessId);
  const sub = entitlement.subscription;

  const base = {
    businessId,
    tenantStatus: entitlement.businessStatus,
  };

  if (sub === null) {
    return {
      ...base,
      subscription: null,
      limits: { aiRequests: null, aiTokens: null },
      period: {
        requests: 0,
        tokens: 0,
        remainingRequests: null,
        remainingTokens: null,
        unattributedRequests: 0,
        unattributedTokens: 0,
      },
      channels: emptyBreakdown(),
      history: [],
    };
  }

  const [periodResult, events, history] = await Promise.all([
    postgresPool.query<{ ai_request_count: number; ai_token_count: string }>(
      `SELECT ai_request_count, ai_token_count FROM tenant_ai_usage_periods
       WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
      [businessId, sub.subscriptionId, sub.currentPeriodStart],
    ),
    postgresPool.query<EventAggregateRow>(
      `${EVENT_AGGREGATE_SELECT}
        WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3
        GROUP BY channel, status`,
      [businessId, sub.subscriptionId, sub.currentPeriodStart],
    ),
    postgresPool.query<{ period_start: Date; period_end: Date; ai_request_count: number; ai_token_count: string }>(
      `SELECT period_start, period_end, ai_request_count, ai_token_count
         FROM tenant_ai_usage_periods
        WHERE business_id = $1
        ORDER BY period_start DESC
        LIMIT 6`,
      [businessId],
    ),
  ]);

  const requests = periodResult.rows[0]?.ai_request_count ?? 0;
  const tokens = Number(periodResult.rows[0]?.ai_token_count ?? 0);
  const channels = foldEventRows(events.rows);
  const decision = evaluateTenantService(entitlement, new Date());

  return {
    ...base,
    subscription: {
      status: sub.status,
      serviceable: decision.allowed,
      periodStart: sub.currentPeriodStart.toISOString(),
      periodEnd: sub.currentPeriodEnd.toISOString(),
      resetsAt: sub.currentPeriodEnd.toISOString(),
    },
    limits: { aiRequests: sub.aiRequestLimit, aiTokens: sub.aiTokenLimit },
    period: {
      requests,
      tokens,
      remainingRequests: sub.aiRequestLimit === null ? null : Math.max(0, sub.aiRequestLimit - requests),
      remainingTokens: sub.aiTokenLimit === null ? null : Math.max(0, sub.aiTokenLimit - tokens),
      unattributedRequests: Math.max(0, requests - channels.total.requests),
      unattributedTokens: Math.max(0, tokens - channels.total.totalTokens),
    },
    channels,
    history: history.rows.map((row) => ({
      periodStart: row.period_start.toISOString(),
      periodEnd: row.period_end.toISOString(),
      requests: row.ai_request_count,
      tokens: Number(row.ai_token_count),
    })),
  };
}

export interface PlatformUsageTenantRow {
  businessId: string;
  businessName: string;
  usage: UsageBreakdown;
}

export interface PlatformChannelUsage {
  range: { from: string; to: string };
  businessId: string | null;
  channels: UsageBreakdown;
  tenants: PlatformUsageTenantRow[];
}

/**
 * Platform-wide (or one tenant's) channel usage over [from, to), by request creation time.
 * Only a verified platform admin may call this; the business filter is an optional narrowing.
 */
export async function readPlatformChannelUsage(input: {
  from: Date;
  to: Date;
  businessId: string | null;
  tenantLimit: number;
}): Promise<PlatformChannelUsage> {
  const filter = `created_at >= $1 AND created_at < $2 AND ($3::uuid IS NULL OR business_id = $3::uuid)`;
  const params = [input.from, input.to, input.businessId];

  const [overall, perTenant] = await Promise.all([
    postgresPool.query<EventAggregateRow>(`${EVENT_AGGREGATE_SELECT} WHERE ${filter} GROUP BY channel, status`, params),
    postgresPool.query<EventAggregateRow & { business_id: string; business_name: string }>(
      `SELECT e.business_id, b.name AS business_name, e.channel, e.status, e.requests,
              e.input_tokens, e.output_tokens, e.total_tokens, e.cache_hits, e.cost_micros
         FROM (
           SELECT business_id, channel, status, count(*)::int AS requests,
                  COALESCE(sum(input_tokens), 0) AS input_tokens,
                  COALESCE(sum(output_tokens), 0) AS output_tokens,
                  COALESCE(sum(total_tokens), 0) AS total_tokens,
                  (count(*) FILTER (WHERE cache_hit))::int AS cache_hits,
                  COALESCE(sum(cost_micros), 0) AS cost_micros
             FROM tenant_ai_usage_events
            WHERE ${filter}
            GROUP BY business_id, channel, status
         ) e
         JOIN businesses b ON b.id = e.business_id`,
      params,
    ),
  ]);

  const byTenant = new Map<string, { name: string; rows: EventAggregateRow[] }>();
  for (const row of perTenant.rows) {
    const entry = byTenant.get(row.business_id) ?? { name: row.business_name, rows: [] };
    entry.rows.push(row);
    byTenant.set(row.business_id, entry);
  }

  const tenants = [...byTenant.entries()]
    .map(([businessId, entry]) => ({ businessId, businessName: entry.name, usage: foldEventRows(entry.rows) }))
    .sort((a, b) => b.usage.total.totalTokens - a.usage.total.totalTokens || b.usage.total.requests - a.usage.total.requests)
    .slice(0, input.tenantLimit);

  return {
    range: { from: input.from.toISOString(), to: input.to.toISOString() },
    businessId: input.businessId,
    channels: foldEventRows(overall.rows),
    tenants,
  };
}
