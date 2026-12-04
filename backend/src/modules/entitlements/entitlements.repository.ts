import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import {
  aiRequestLimitError,
  aiTokenLimitError,
  assertTenantService,
  exceedsWidgetLimit,
  widgetLimitError,
  type TenantEntitlement,
} from './entitlements.policy.js';

type Queryable = Pick<PoolClient, 'query'>;

interface EntitlementRow {
  business_status: string;
  subscription_required: boolean;
  subscription_id: string | null;
  subscription_status: string | null;
  current_period_start: Date | null;
  current_period_end: Date | null;
  trial_ends_at: Date | null;
  grace_period_ends_at: Date | null;
  ai_request_limit: number | null;
  ai_token_limit: string | number | null;
  widget_limit: number | null;
}

/**
 * Load the tenant's status and its current subscription with plan limits. The current
 * subscription is the non-terminal one (at most one, by a partial unique index); otherwise the
 * most recent terminal one, so a cancelled or expired tenant is not treated as unmanaged.
 */
export async function loadTenantEntitlement(db: Queryable, businessId: string): Promise<TenantEntitlement> {
  const result = await db.query<EntitlementRow>(
    `SELECT b.status AS business_status, b.subscription_required,
            sub.id AS subscription_id, sub.status AS subscription_status,
            sub.current_period_start, sub.current_period_end,
            sub.trial_ends_at, sub.grace_period_ends_at,
            sub.ai_request_limit, sub.ai_token_limit, sub.widget_limit
     FROM businesses b
     LEFT JOIN LATERAL (
       SELECT ts.id, ts.status, ts.current_period_start, ts.current_period_end,
              ts.trial_ends_at, ts.grace_period_ends_at,
              p.ai_request_limit, p.ai_token_limit, p.widget_limit
       FROM tenant_subscriptions ts
       JOIN subscription_plans p ON p.id = ts.plan_id
       WHERE ts.business_id = b.id
       ORDER BY (ts.status IN ('trialing', 'active', 'past_due', 'suspended')) DESC,
                ts.created_at DESC, ts.id DESC
       LIMIT 1
     ) sub ON true
     WHERE b.id = $1`,
    [businessId],
  );

  const row = result.rows[0];

  if (!row) {
    throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
  }

  return {
    businessStatus: row.business_status,
    subscriptionRequired: row.subscription_required,
    subscription:
      row.subscription_id === null
        ? null
        : {
            subscriptionId: row.subscription_id,
            status: row.subscription_status ?? '',
            currentPeriodStart: row.current_period_start as Date,
            currentPeriodEnd: row.current_period_end as Date,
            trialEndsAt: row.trial_ends_at,
            gracePeriodEndsAt: row.grace_period_ends_at,
            aiRequestLimit: row.ai_request_limit,
            aiTokenLimit: row.ai_token_limit === null ? null : Number(row.ai_token_limit),
            widgetLimit: row.widget_limit,
          },
  };
}

/** Throw TENANT_SUSPENDED or SUBSCRIPTION_INACTIVE when the tenant may not use AI service. */
export async function assertTenantServiceAvailable(db: Queryable, businessId: string): Promise<void> {
  assertTenantService(await loadTenantEntitlement(db, businessId), new Date());
}

/** Conversation channels that can consume the shared tenant AI allowance. */
export type AiUsageChannel = 'playground' | 'visitor' | 'mobile' | 'web';

/** A reserved AI request in one subscription period; null means the tenant is not metered. */
export interface AiUsageReservation {
  businessId: string;
  subscriptionId: string;
  periodStart: Date;
  /** Ledger row (tenant_ai_usage_events) that makes record/release exactly-once. */
  eventId: string;
}

export interface ReserveAiRequestOptions {
  channel?: AiUsageChannel;
  /**
   * Server-derived key of the turn (never a bare client value). While a reservation with the same
   * key is in flight, a second one is rejected, so a duplicate delivery cannot double-count.
   */
  inFlightKey?: string;
  /** Server-estimated maximum request budget; never accepted from a client. */
  tokenBudget?: number;
}

/** Token counts reported by the AI service for one completed request. */
export interface AiTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHit?: boolean;
}

/** A reservation older than this was abandoned (crash before settle) and may be reaped. */
const STALE_RESERVATION_SECONDS = 600;

const safeCount = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** Micro-USD cost from the server-configured price book (0 when no prices are configured). */
export function computeAiCostMicros(inputTokens: number, outputTokens: number): number {
  const micros =
    (safeCount(inputTokens) * env.aiInputCostMicrosPerMillionTokens +
      safeCount(outputTokens) * env.aiOutputCostMicrosPerMillionTokens) /
    1_000_000;
  return Math.ceil(micros);
}

/**
 * Reserve one AI request before calling the AI service. The conditional upsert takes the period
 * row lock and re-checks both limits against the latest committed counts, so concurrent turns
 * (from any channel: they share one tenant row) can never push ai_request_count past the plan
 * limit. The token limit is checked against usage already recorded; in-flight turns may
 * overshoot it by at most their own token usage. The ledger row is written in the same
 * transaction, so a counted request always has exactly one event.
 */
export async function reserveAiRequest(
  businessId: string,
  options: ReserveAiRequestOptions = {},
): Promise<AiUsageReservation | null> {
  const subscription = assertTenantService(await loadTenantEntitlement(postgresPool, businessId), new Date());

  if (subscription === null) {
    return null;
  }

  const channel = options.channel ?? 'visitor';
  const inFlightKey = options.inFlightKey ?? null;
  const requestedTokenBudget = options.tokenBudget ?? 0;
  if (!Number.isSafeInteger(requestedTokenBudget) || requestedTokenBudget < 0) {
    throw new HttpError(500, 'AI_USAGE_RESERVATION_INVALID', 'AI usage reservation is invalid.');
  }
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    await reapStaleReservations(client, businessId, subscription.subscriptionId, subscription.currentPeriodStart);

    const reserved = await client.query<{ ai_request_count: number }>(
      `INSERT INTO tenant_ai_usage_periods AS u (
         business_id, subscription_id, period_start, period_end, ai_request_count
       )
       SELECT $1, $2, $3, $4, 1
       WHERE ($5::integer IS NULL OR $5::integer > 0)
         AND ($6::bigint IS NULL OR $6::bigint > 0)
       ON CONFLICT (business_id, subscription_id, period_start) DO UPDATE
         SET ai_request_count = u.ai_request_count + 1,
             period_end = GREATEST(u.period_end, EXCLUDED.period_end),
             updated_at = CURRENT_TIMESTAMP
         WHERE ($5::integer IS NULL OR u.ai_request_count < $5::integer)
           AND ($6::bigint IS NULL OR u.ai_token_count < $6::bigint)
       RETURNING u.ai_request_count`,
      [
        businessId,
        subscription.subscriptionId,
        subscription.currentPeriodStart,
        subscription.currentPeriodEnd,
        subscription.aiRequestLimit,
        subscription.aiTokenLimit,
      ],
    );

    if (reserved.rows.length === 0) {
      // Nothing was reserved: report the limit that blocked it.
      const usage = await client.query<{ ai_request_count: number }>(
        `SELECT ai_request_count FROM tenant_ai_usage_periods
         WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
        [businessId, subscription.subscriptionId, subscription.currentPeriodStart],
      );
      await client.query('ROLLBACK');
      const requestCount = usage.rows[0]?.ai_request_count ?? 0;
      const requestLimitHit = subscription.aiRequestLimit !== null && requestCount >= subscription.aiRequestLimit;

      throw requestLimitHit ? aiRequestLimitError() : aiTokenLimitError();
    }

    if (subscription.aiTokenLimit !== null) {
      const usage = await client.query<{ ai_token_count: string; reserved_tokens: string }>(
        `SELECT u.ai_token_count::text AS ai_token_count,
                COALESCE((SELECT sum(e.total_tokens) FROM tenant_ai_usage_events e
                           WHERE e.business_id = u.business_id AND e.subscription_id = u.subscription_id
                             AND e.period_start = u.period_start AND e.status = 'reserved'), 0)::text AS reserved_tokens
           FROM tenant_ai_usage_periods u
          WHERE u.business_id = $1 AND u.subscription_id = $2 AND u.period_start = $3`,
        [businessId, subscription.subscriptionId, subscription.currentPeriodStart],
      );
      const used = BigInt(usage.rows[0]!.ai_token_count);
      const inFlight = BigInt(usage.rows[0]!.reserved_tokens);
      const limit = BigInt(subscription.aiTokenLimit);
      if (used + inFlight + BigInt(requestedTokenBudget) > limit) {
        await client.query('ROLLBACK');
        throw aiTokenLimitError();
      }
    }

    const event = await client.query<{ id: string }>(
      `INSERT INTO tenant_ai_usage_events (business_id, subscription_id, period_start, channel, in_flight_key, total_tokens)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (business_id, in_flight_key) WHERE status = 'reserved' AND in_flight_key IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [businessId, subscription.subscriptionId, subscription.currentPeriodStart, channel, inFlightKey,
        subscription.aiTokenLimit === null ? 0 : requestedTokenBudget],
    );

    if (event.rows.length === 0) {
      // The same turn is already reserved and in flight: do not count it twice.
      await client.query('ROLLBACK');
      throw new HttpError(409, 'AI_REQUEST_IN_PROGRESS', 'This request is already being processed.');
    }

    await client.query('COMMIT');

    return {
      businessId,
      subscriptionId: subscription.subscriptionId,
      periodStart: subscription.currentPeriodStart,
      eventId: event.rows[0]!.id,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Refund a reservation that was abandoned (process crash) so it cannot block its key forever. */
async function reapStaleReservations(
  client: Queryable,
  businessId: string,
  subscriptionId: string,
  periodStart: Date,
): Promise<void> {
  const stale = await client.query<{ subscription_id: string; period_start: Date }>(
    `UPDATE tenant_ai_usage_events
     SET status = 'released', released_at = CURRENT_TIMESTAMP
     WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3 AND status = 'reserved'
       AND created_at < CURRENT_TIMESTAMP - make_interval(secs => $4)
     RETURNING subscription_id, period_start`,
    [businessId, subscriptionId, periodStart, STALE_RESERVATION_SECONDS],
  );

  if (stale.rows.length > 0) {
    await client.query(
      `UPDATE tenant_ai_usage_periods
       SET ai_request_count = GREATEST(ai_request_count - $4, 0), updated_at = CURRENT_TIMESTAMP
       WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
      [businessId, subscriptionId, periodStart, stale.rows.length],
    );
  }
}

/**
 * Add the tokens a completed AI call consumed to its reserved period and settle its ledger row.
 * Exactly-once: only a still-reserved event transitions, so a repeated call adds nothing.
 * Accepts a bare total for callers that only know the total.
 */
export async function recordAiTokenUsage(
  reservation: AiUsageReservation,
  usage: number | AiTokenUsage,
): Promise<void> {
  const normalized: AiTokenUsage =
    typeof usage === 'number' ? { inputTokens: 0, outputTokens: 0, totalTokens: usage } : usage;
  const input = safeCount(normalized.inputTokens);
  const output = safeCount(normalized.outputTokens);
  // Never let the total fall below the parts; the AI service's own total wins when larger.
  const total = Math.max(safeCount(normalized.totalTokens), input + output);
  const cost = computeAiCostMicros(input, output);
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');
    const settled = await client.query(
      `UPDATE tenant_ai_usage_events
       SET status = 'completed', completed_at = CURRENT_TIMESTAMP,
           input_tokens = $3, output_tokens = $4, total_tokens = $5, cost_micros = $6, cache_hit = $7
       WHERE business_id = $1 AND id = $2 AND status = 'reserved'`,
      [reservation.businessId, reservation.eventId, input, output, total, cost, normalized.cacheHit === true],
    );

    if ((settled.rowCount ?? 0) > 0 && total > 0) {
      await client.query(
        `UPDATE tenant_ai_usage_periods
         SET ai_token_count = ai_token_count + $4, updated_at = CURRENT_TIMESTAMP
         WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
        [reservation.businessId, reservation.subscriptionId, reservation.periodStart, total],
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Give back a reserved request when the turn failed before the AI service answered. Exactly-once:
 * only a still-reserved event is refunded, so a repeated release (or a release after the usage
 * was recorded) never decrements the counter again.
 */
export async function releaseAiRequest(reservation: AiUsageReservation): Promise<void> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');
    const released = await client.query(
      `UPDATE tenant_ai_usage_events
       SET status = 'released', released_at = CURRENT_TIMESTAMP
       WHERE business_id = $1 AND id = $2 AND status = 'reserved'`,
      [reservation.businessId, reservation.eventId],
    );

    if ((released.rowCount ?? 0) > 0) {
      await client.query(
        `UPDATE tenant_ai_usage_periods
         SET ai_request_count = GREATEST(ai_request_count - 1, 0), updated_at = CURRENT_TIMESTAMP
         WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
        [reservation.businessId, reservation.subscriptionId, reservation.periodStart],
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Enforce the plan's widget_limit before another installation becomes active. Must run inside
 * the caller's transaction: the business row lock serializes concurrent create/enable calls.
 */
export async function assertWidgetInstallationCapacity(
  client: PoolClient,
  businessId: string,
  excludeInstallationId: string | null,
): Promise<void> {
  await client.query('SELECT 1 FROM businesses WHERE id = $1 FOR UPDATE', [businessId]);
  const entitlement = await loadTenantEntitlement(client, businessId);
  const widgetLimit = entitlement.subscription?.widgetLimit ?? null;

  if (widgetLimit === null) {
    return;
  }

  const active = await client.query<{ total: number }>(
    `SELECT count(*)::integer AS total
     FROM widget_installations
     WHERE business_id = $1 AND status = 'active' AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [businessId, excludeInstallationId],
  );

  if (exceedsWidgetLimit(widgetLimit, active.rows[0]?.total ?? 0)) {
    throw widgetLimitError();
  }
}
