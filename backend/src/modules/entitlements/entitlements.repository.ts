import type { PoolClient } from 'pg';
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
    `SELECT b.status AS business_status,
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

/** A reserved AI request in one subscription period; null means the tenant is not metered. */
export interface AiUsageReservation {
  businessId: string;
  subscriptionId: string;
  periodStart: Date;
}

/**
 * Reserve one AI request before calling the AI service. The conditional upsert takes the period
 * row lock and re-checks both limits against the latest committed counts, so concurrent turns
 * can never push ai_request_count past the plan limit. The token limit is checked against usage
 * already recorded; in-flight turns may overshoot it by at most their own token usage.
 */
export async function reserveAiRequest(businessId: string): Promise<AiUsageReservation | null> {
  const subscription = assertTenantService(await loadTenantEntitlement(postgresPool, businessId), new Date());

  if (subscription === null) {
    return null;
  }

  const reserved = await postgresPool.query<{ ai_request_count: number }>(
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
    const usage = await postgresPool.query<{ ai_request_count: number }>(
      `SELECT ai_request_count FROM tenant_ai_usage_periods
       WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
      [businessId, subscription.subscriptionId, subscription.currentPeriodStart],
    );
    const requestCount = usage.rows[0]?.ai_request_count ?? 0;
    const requestLimitHit = subscription.aiRequestLimit !== null && requestCount >= subscription.aiRequestLimit;

    throw requestLimitHit ? aiRequestLimitError() : aiTokenLimitError();
  }

  return {
    businessId,
    subscriptionId: subscription.subscriptionId,
    periodStart: subscription.currentPeriodStart,
  };
}

/** Add the tokens a completed AI call consumed to its reserved period. */
export async function recordAiTokenUsage(reservation: AiUsageReservation, tokens: number): Promise<void> {
  const safeTokens = Number.isFinite(tokens) && tokens > 0 ? Math.floor(tokens) : 0;

  if (safeTokens === 0) {
    return;
  }

  await postgresPool.query(
    `UPDATE tenant_ai_usage_periods
     SET ai_token_count = ai_token_count + $4, updated_at = CURRENT_TIMESTAMP
     WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
    [reservation.businessId, reservation.subscriptionId, reservation.periodStart, safeTokens],
  );
}

/** Give back a reserved request when the turn failed before the AI service answered. */
export async function releaseAiRequest(reservation: AiUsageReservation): Promise<void> {
  await postgresPool.query(
    `UPDATE tenant_ai_usage_periods
     SET ai_request_count = GREATEST(ai_request_count - 1, 0), updated_at = CURRENT_TIMESTAMP
     WHERE business_id = $1 AND subscription_id = $2 AND period_start = $3`,
    [reservation.businessId, reservation.subscriptionId, reservation.periodStart],
  );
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
