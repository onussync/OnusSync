import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import {
  DAY_MS,
  addDays,
  computeTrialExtension,
  deriveTrialStatus,
  isValidTrialDuration,
  isValidTrialExtension,
  remainingTrialDays,
  type TrialSource,
  type TrialStatus,
} from './trials.domain.js';

/**
 * Trial persistence. A trial is a `tenant_subscriptions` row with status 'trialing' plus one
 * `tenant_trial_claims` row (migration 0049) that makes the claim exclusive per business.
 *
 * The write functions take the caller's open transaction (`PoolClient`) so registration can create
 * the business, its owner and its trial atomically, and so the billing module can write the audit
 * row in the same transaction. They never open or commit a transaction themselves.
 */

/** Subscription states that already give a business a subscription (see tenant_subscriptions index). */
const LIVE_SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'suspended'] as const;

export type ClaimTrialSkipReason =
  | 'plan_unavailable'
  | 'business_not_found'
  | 'subscription_exists'
  | 'already_claimed'
  | 'owner_limit';

export type ClaimTrialResult =
  | {
      status: 'claimed';
      claimId: string;
      subscriptionId: string;
      businessId: string;
      planId: string;
      source: 'auto' | 'admin';
      durationDays: number;
      startedAt: Date;
      endsAt: Date;
    }
  | { status: 'skipped'; reason: ClaimTrialSkipReason };

export interface ClaimTrialParams {
  businessId: string;
  planId: string;
  durationDays: number;
  source: 'auto' | 'admin';
  /** The business owner. Automatic trials are limited to one per owner user. */
  ownerUserId: string | null;
  /** Required for source 'admin'; must be null for 'auto'. */
  platformAdminId: string | null;
  /** The signed-in actor for created_by; null for system-created trials. */
  actorUserId: string | null;
  reason: string | null;
  /** Interval whose catalogue price is snapshotted on the trial subscription. Defaults to monthly. */
  billingInterval?: 'monthly' | 'yearly';
  now?: Date;
}

/**
 * Claims the business's one trial. Returns `skipped` instead of throwing when the trial cannot be
 * granted, because an automatic trial must never fail a business registration. Callers that need
 * an error (administrator assignment) map the reason with {@link trialSkipError}. Every skip
 * happens before the first write, so a skipped call leaves the transaction untouched.
 */
export async function claimTrial(client: PoolClient, params: ClaimTrialParams): Promise<ClaimTrialResult> {
  if (!isValidTrialDuration(params.durationDays)) {
    throw new HttpError(400, 'INVALID_TRIAL_DURATION', 'Trial duration must be a whole number of days from 1 to 90.');
  }
  if ((params.source === 'admin') !== (params.platformAdminId !== null)) {
    throw new Error('Administrator trials require a platform admin; automatic trials must not have one.');
  }

  const business = await client.query<{ id: string }>('SELECT id FROM businesses WHERE id = $1 FOR UPDATE', [
    params.businessId,
  ]);
  if (!business.rows[0]) return { status: 'skipped', reason: 'business_not_found' };

  const plan = await client.query<{ currency: string; monthly_price_cents: number; yearly_price_cents: number }>(
    `SELECT currency, monthly_price_cents, yearly_price_cents
       FROM subscription_plans
      WHERE id = $1 AND is_active
      FOR SHARE`,
    [params.planId],
  );
  const planRow = plan.rows[0];
  if (!planRow) return { status: 'skipped', reason: 'plan_unavailable' };

  const live = await client.query(
    `SELECT 1 FROM tenant_subscriptions WHERE business_id = $1 AND status = ANY($2::text[]) LIMIT 1`,
    [params.businessId, LIVE_SUBSCRIPTION_STATUSES],
  );
  if (live.rows.length > 0) return { status: 'skipped', reason: 'subscription_exists' };

  const now = params.now ?? new Date();
  const endsAt = addDays(now, params.durationDays);
  const billingInterval = params.billingInterval ?? 'monthly';

  // ON CONFLICT DO NOTHING covers both exclusivity rules (one claim per business, one automatic
  // claim per owner user) without raising an error that would abort the caller's transaction.
  const claim = await client.query<{ id: string }>(
    `INSERT INTO tenant_trial_claims (
       business_id, source, duration_days, started_at, ends_at, owner_user_id, granted_by_platform_admin_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [params.businessId, params.source, params.durationDays, now, endsAt, params.ownerUserId, params.platformAdminId],
  );
  const claimId = claim.rows[0]?.id;
  if (!claimId) {
    const existing = await client.query('SELECT 1 FROM tenant_trial_claims WHERE business_id = $1', [params.businessId]);
    return { status: 'skipped', reason: existing.rows.length > 0 ? 'already_claimed' : 'owner_limit' };
  }

  const subscription = await client.query<{ id: string }>(
    `INSERT INTO tenant_subscriptions (
       business_id, plan_id, status, billing_interval, unit_price_cents, currency,
       management_mode, started_at, current_period_start, current_period_end,
       renewal_at, trial_ends_at, created_by_user_id, updated_by_user_id
     )
     VALUES ($1, $2, 'trialing', $8, $3, $4, 'manual', $5, $5, $6, $6, $6, $7, $7)
     RETURNING id`,
    [
      params.businessId,
      params.planId,
      billingInterval === 'yearly' ? planRow.yearly_price_cents : planRow.monthly_price_cents,
      planRow.currency.trim(),
      now,
      endsAt,
      params.actorUserId,
      billingInterval,
    ],
  );
  const subscriptionId = subscription.rows[0]!.id;

  await client.query('UPDATE tenant_trial_claims SET subscription_id = $2 WHERE id = $1', [claimId, subscriptionId]);

  await client.query(
    `INSERT INTO tenant_trial_events (
       claim_id, business_id, event_type, actor_type, platform_admin_id, days_delta, previous_ends_at, new_ends_at, reason
     )
     VALUES ($1, $2, 'assigned', $3, $4, $5, NULL, $6, $7)`,
    [
      claimId,
      params.businessId,
      params.platformAdminId === null ? 'system' : 'platform_admin',
      params.platformAdminId,
      params.durationDays,
      endsAt,
      params.reason,
    ],
  );

  return {
    status: 'claimed',
    claimId,
    subscriptionId,
    businessId: params.businessId,
    planId: params.planId,
    source: params.source,
    durationDays: params.durationDays,
    startedAt: now,
    endsAt,
  };
}

/** The error an administrator-facing caller should raise for a skipped claim. */
export function trialSkipError(reason: ClaimTrialSkipReason): HttpError {
  switch (reason) {
    case 'business_not_found':
      return new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    case 'plan_unavailable':
      return new HttpError(409, 'PLAN_INACTIVE', 'The selected plan does not exist or is not active.');
    case 'subscription_exists':
      return new HttpError(409, 'SUBSCRIPTION_ALREADY_EXISTS', 'Business already has an active or in-flight subscription.');
    case 'already_claimed':
      return new HttpError(409, 'TRIAL_ALREADY_CLAIMED', 'This business has already used its free trial. Extend the existing trial instead.');
    case 'owner_limit':
      return new HttpError(409, 'TRIAL_OWNER_LIMIT', 'This owner has already received an automatic free trial.');
  }
}

export interface ExtendTrialParams {
  subscriptionId: string;
  extendDays: number;
  platformAdminId: string;
  reason: string;
  now?: Date;
}

export interface ExtendTrialResult {
  claimId: string;
  subscriptionId: string;
  businessId: string;
  previousEndsAt: Date;
  newEndsAt: Date;
  totalDays: number;
}

/** Extends a running (or just elapsed, still 'trialing') trial. Throws {@link HttpError} on rule violations. */
export async function extendTrial(client: PoolClient, params: ExtendTrialParams): Promise<ExtendTrialResult> {
  if (!isValidTrialExtension(params.extendDays)) {
    throw new HttpError(400, 'INVALID_TRIAL_EXTENSION', 'A trial extension must be a whole number of days from 1 to 90.');
  }

  const subscription = await client.query<{
    id: string;
    business_id: string;
    status: string;
    trial_ends_at: Date | null;
  }>(
    `SELECT id, business_id, status, trial_ends_at
       FROM tenant_subscriptions
      WHERE id = $1
      FOR UPDATE`,
    [params.subscriptionId],
  );
  const sub = subscription.rows[0];
  if (!sub) throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
  if (sub.status !== 'trialing' || sub.trial_ends_at === null) {
    throw new HttpError(409, 'INVALID_SUBSCRIPTION_STATE', 'Only a subscription that is still a free trial can have its trial extended.');
  }

  const claim = await client.query<{ id: string; started_at: Date }>(
    'SELECT id, started_at FROM tenant_trial_claims WHERE business_id = $1 FOR UPDATE',
    [sub.business_id],
  );
  const claimRow = claim.rows[0];
  if (!claimRow) throw new HttpError(409, 'TRIAL_CLAIM_MISSING', 'This trial has no claim record and cannot be extended.');

  const now = params.now ?? new Date();
  const extension = computeTrialExtension(claimRow.started_at, sub.trial_ends_at, params.extendDays, now);
  if ('error' in extension) {
    throw new HttpError(
      409,
      'TRIAL_EXTENSION_LIMIT',
      `A trial cannot run longer than ${extension.maxTotalDays} days in total.`,
    );
  }

  await client.query(
    `UPDATE tenant_subscriptions
        SET current_period_end = $2, renewal_at = $2, trial_ends_at = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1`,
    [sub.id, extension.newEndsAt],
  );
  await client.query('UPDATE tenant_trial_claims SET ends_at = $2 WHERE id = $1', [claimRow.id, extension.newEndsAt]);
  await client.query(
    `INSERT INTO tenant_trial_events (
       claim_id, business_id, event_type, actor_type, platform_admin_id, days_delta, previous_ends_at, new_ends_at, reason
     )
     VALUES ($1, $2, 'extended', 'platform_admin', $3, $4, $5, $6, $7)`,
    [claimRow.id, sub.business_id, params.platformAdminId, params.extendDays, sub.trial_ends_at, extension.newEndsAt, params.reason],
  );

  return {
    claimId: claimRow.id,
    subscriptionId: sub.id,
    businessId: sub.business_id,
    previousEndsAt: sub.trial_ends_at,
    newEndsAt: extension.newEndsAt,
    totalDays: extension.totalDays,
  };
}

// ---------------------------------------------------------------------------------------------
// Reads (platform administrators only; the callers sit behind requirePlatformAdmin)
// ---------------------------------------------------------------------------------------------

export interface TrialRecord {
  claimId: string;
  businessId: string;
  businessName: string;
  subscriptionId: string | null;
  planId: string | null;
  planName: string | null;
  source: TrialSource;
  status: TrialStatus;
  durationDays: number;
  startedAt: string;
  endsAt: string;
  remainingDays: number;
  /** Total length from start to the current end, including extensions. */
  totalDays: number;
}

export interface TrialEventRecord {
  id: string;
  eventType: 'assigned' | 'extended';
  actorType: 'system' | 'platform_admin';
  platformAdminId: string | null;
  daysDelta: number;
  previousEndsAt: string | null;
  newEndsAt: string;
  reason: string | null;
  createdAt: string;
}

interface TrialRow {
  claim_id: string;
  business_id: string;
  business_name: string;
  subscription_id: string | null;
  plan_id: string | null;
  plan_name: string | null;
  source: TrialSource;
  duration_days: number;
  started_at: Date;
  ends_at: Date;
  subscription_status: string | null;
  trial_ends_at: Date | null;
}

const TRIAL_SELECT_SQL = `
  SELECT c.id AS claim_id, c.business_id, b.name AS business_name,
         ts.id AS subscription_id, ts.plan_id, sp.name AS plan_name,
         c.source, c.duration_days, c.started_at, c.ends_at,
         ts.status AS subscription_status, ts.trial_ends_at
    FROM tenant_trial_claims c
    JOIN businesses b ON b.id = c.business_id
    LEFT JOIN tenant_subscriptions ts ON ts.id = c.subscription_id
    LEFT JOIN subscription_plans sp ON sp.id = ts.plan_id`;

function mapTrialRow(row: TrialRow, now: Date): TrialRecord {
  const status = deriveTrialStatus(
    row.subscription_id === null ? null : { status: row.subscription_status ?? '', trialEndsAt: row.trial_ends_at },
    now,
  );
  return {
    claimId: row.claim_id,
    businessId: row.business_id,
    businessName: row.business_name,
    subscriptionId: row.subscription_id,
    planId: row.plan_id,
    planName: row.plan_name,
    source: row.source,
    status,
    durationDays: row.duration_days,
    startedAt: row.started_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    remainingDays: status === 'active' ? remainingTrialDays(row.ends_at, now) : 0,
    totalDays: Math.ceil((row.ends_at.getTime() - row.started_at.getTime()) / DAY_MS),
  };
}

/** SQL for each derived status, evaluated against $1 = now. */
const STATUS_FILTER_SQL: Record<TrialStatus, string> = {
  active: `ts.status = 'trialing' AND ts.trial_ends_at > $1`,
  expired: `ts.status = 'trialing' AND (ts.trial_ends_at IS NULL OR ts.trial_ends_at <= $1)`,
  converted: `ts.status IN ('active', 'past_due')`,
  ended: `ts.status IN ('cancelled', 'suspended', 'expired')`,
  no_subscription: `ts.id IS NULL`,
};

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

export async function listTrials(params: {
  status?: TrialStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ trials: TrialRecord[]; total: number }> {
  const now = new Date();
  const conditions: string[] = [];
  const values: unknown[] = [now];

  if (params.status) conditions.push(STATUS_FILTER_SQL[params.status]);
  if (params.search) {
    values.push(`%${escapeLike(params.search)}%`);
    conditions.push(`b.name ILIKE $${values.length} ESCAPE '\\'`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  values.push(params.limit, params.offset);
  const result = await postgresPool.query<TrialRow & { total: string }>(
    // $1 is always referenced (typed select column) so Postgres can infer it even without a status filter.
    `${TRIAL_SELECT_SQL.replace(
      'SELECT c.id AS claim_id',
      'SELECT count(*) OVER() AS total, $1::timestamptz AS evaluated_at, c.id AS claim_id',
    )}
      ${where}
      ORDER BY c.ends_at ASC, c.id ASC
      LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  return {
    trials: result.rows.map((row) => mapTrialRow(row, now)),
    total: result.rows[0] ? Number(result.rows[0].total) : 0,
  };
}

export async function findTrialBySubscriptionId(
  subscriptionId: string,
): Promise<{ trial: TrialRecord; events: TrialEventRecord[] } | null> {
  const now = new Date();
  const trial = await postgresPool.query<TrialRow>(`${TRIAL_SELECT_SQL} WHERE ts.id = $1`, [subscriptionId]);
  const row = trial.rows[0];
  if (!row) return null;

  const events = await postgresPool.query<{
    id: string;
    event_type: 'assigned' | 'extended';
    actor_type: 'system' | 'platform_admin';
    platform_admin_id: string | null;
    days_delta: number;
    previous_ends_at: Date | null;
    new_ends_at: Date;
    reason: string | null;
    created_at: Date;
  }>(
    `SELECT id, event_type, actor_type, platform_admin_id, days_delta, previous_ends_at, new_ends_at, reason, created_at
       FROM tenant_trial_events
      WHERE claim_id = $1
      ORDER BY created_at ASC, id ASC`,
    [row.claim_id],
  );

  return {
    trial: mapTrialRow(row, now),
    events: events.rows.map((event) => ({
      id: event.id,
      eventType: event.event_type,
      actorType: event.actor_type,
      platformAdminId: event.platform_admin_id,
      daysDelta: event.days_delta,
      previousEndsAt: event.previous_ends_at ? event.previous_ends_at.toISOString() : null,
      newEndsAt: event.new_ends_at.toISOString(),
      reason: event.reason,
      createdAt: event.created_at.toISOString(),
    })),
  };
}
