import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { findTenantSubscriptionById, insertBillingAuditLog } from './billing.repository.js';
import type { BillingInterval, TenantSubscriptionRecord } from './billing.types.js';
import { getRuntimePlatformSetting, updatePlatformSettingsCategory } from './settings.service.js';
import { isValidTrialDuration, TRIAL_MAX_DAYS, TRIAL_MIN_DAYS, type TrialStatus } from './trials.domain.js';
import {
  claimTrial,
  extendTrial,
  findTrialBySubscriptionId,
  listTrials,
  trialSkipError,
  type TrialEventRecord,
  type TrialRecord,
} from './trials.repository.js';

/** Quick-pick durations offered by the Super Admin UI. The backend accepts any whole 1-90. */
export const TRIAL_DURATION_PRESETS = [7, 14] as const;

export interface AutoTrialConfig {
  enabled: boolean;
  durationDays: number;
  planId: string;
}

/** Reads the automatic-trial settings. Values are validated again where they are used. */
export async function readAutoTrialConfig(): Promise<AutoTrialConfig> {
  const [enabled, durationDays, planId] = await Promise.all([
    getRuntimePlatformSetting<boolean>('billing', 'autoTrialEnabled'),
    getRuntimePlatformSetting<number>('billing', 'autoTrialDurationDays'),
    getRuntimePlatformSetting<string>('billing', 'autoTrialPlanId'),
  ]);
  return { enabled, durationDays, planId };
}

export type AutoTrialOutcome =
  | { status: 'assigned'; subscriptionId: string; durationDays: number; endsAt: Date }
  | { status: 'skipped'; reason: 'disabled' | 'no_plan' | 'invalid_duration' | 'plan_unavailable' | 'owner_limit' | 'already_claimed' | 'subscription_exists' | 'business_not_found' | 'settings_unavailable' | 'error' };

/**
 * Gives a newly created business its automatic trial inside the registration transaction.
 *
 * It never fails the registration: any problem skips the trial. The claim runs inside a SAVEPOINT,
 * so even a database error rolls back only the trial, not the business or its owner. A skipped
 * business is created with subscription_required = true and no subscription, so it is blocked
 * (fail-closed) until an administrator assigns a trial or plan; it never becomes unmetered.
 */
export async function autoAssignTrial(
  client: PoolClient,
  params: { businessId: string; ownerUserId: string },
): Promise<AutoTrialOutcome> {
  let config: AutoTrialConfig;
  try {
    config = await readAutoTrialConfig();
  } catch {
    console.error('Automatic trial skipped: platform settings could not be read.');
    return { status: 'skipped', reason: 'settings_unavailable' };
  }

  if (!config.enabled) return { status: 'skipped', reason: 'disabled' };
  if (!isValidTrialDuration(config.durationDays)) return { status: 'skipped', reason: 'invalid_duration' };
  if (!config.planId) return { status: 'skipped', reason: 'no_plan' };

  await client.query('SAVEPOINT automatic_trial');
  try {
    const result = await claimTrial(client, {
      businessId: params.businessId,
      planId: config.planId,
      durationDays: config.durationDays,
      source: 'auto',
      ownerUserId: params.ownerUserId,
      platformAdminId: null,
      actorUserId: null,
      reason: null,
    });
    await client.query('RELEASE SAVEPOINT automatic_trial');
    if (result.status === 'skipped') return result;
    return { status: 'assigned', subscriptionId: result.subscriptionId, durationDays: result.durationDays, endsAt: result.endsAt };
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT automatic_trial');
    await client.query('RELEASE SAVEPOINT automatic_trial');
    console.error('Automatic trial skipped: the trial could not be recorded.');
    return { status: 'skipped', reason: 'error' };
  }
}

export type TrialSettingsWarning = 'NO_PLAN_CONFIGURED' | 'PLAN_NOT_FOUND' | 'PLAN_INACTIVE' | 'INVALID_DURATION';

export interface TrialSettingsView {
  autoTrialEnabled: boolean;
  durationDays: number;
  presets: readonly number[];
  minDays: number;
  maxDays: number;
  planId: string | null;
  plan: { id: string; name: string; currency: string; isActive: boolean } | null;
  /** Whether administrators may assign trials manually (the trialAvailabilityEnabled setting). */
  manualAssignmentEnabled: boolean;
  /** Set when automatic trials are enabled but would be skipped; the UI shows it as a warning. */
  warning: TrialSettingsWarning | null;
}

export async function getTrialSettings(): Promise<TrialSettingsView> {
  const [config, manualAssignmentEnabled] = await Promise.all([
    readAutoTrialConfig(),
    getRuntimePlatformSetting<boolean>('billing', 'trialAvailabilityEnabled'),
  ]);

  let plan: TrialSettingsView['plan'] = null;
  if (config.planId) {
    const row = await postgresPool.query<{ id: string; name: string; currency: string; is_active: boolean }>(
      'SELECT id, name, currency, is_active FROM subscription_plans WHERE id = $1',
      [config.planId],
    );
    const found = row.rows[0];
    plan = found ? { id: found.id, name: found.name, currency: found.currency.trim(), isActive: found.is_active } : null;
  }

  let warning: TrialSettingsWarning | null = null;
  if (config.enabled) {
    if (!isValidTrialDuration(config.durationDays)) warning = 'INVALID_DURATION';
    else if (!config.planId) warning = 'NO_PLAN_CONFIGURED';
    else if (!plan) warning = 'PLAN_NOT_FOUND';
    else if (!plan.isActive) warning = 'PLAN_INACTIVE';
  }

  return {
    autoTrialEnabled: config.enabled,
    durationDays: config.durationDays,
    presets: TRIAL_DURATION_PRESETS,
    minDays: TRIAL_MIN_DAYS,
    maxDays: TRIAL_MAX_DAYS,
    planId: config.planId || null,
    plan,
    manualAssignmentEnabled,
    warning,
  };
}

export async function updateTrialSettings(params: {
  autoTrialEnabled?: boolean | undefined;
  autoTrialDurationDays?: number | undefined;
  /** null or undefined leaves/clears: null clears the plan, undefined leaves it unchanged. */
  autoTrialPlanId?: string | null | undefined;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ settings: TrialSettingsView; changes: Array<{ key: string; previousValue: unknown; newValue: unknown }> }> {
  const values: Record<string, string | number | boolean> = {};
  if (params.autoTrialEnabled !== undefined) values.autoTrialEnabled = params.autoTrialEnabled;
  if (params.autoTrialDurationDays !== undefined) values.autoTrialDurationDays = params.autoTrialDurationDays;
  if (params.autoTrialPlanId !== undefined) {
    if (params.autoTrialPlanId !== null) {
      const plan = await postgresPool.query<{ is_active: boolean }>(
        'SELECT is_active FROM subscription_plans WHERE id = $1',
        [params.autoTrialPlanId],
      );
      if (!plan.rows[0]) throw new HttpError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
      if (!plan.rows[0].is_active) {
        throw new HttpError(409, 'PLAN_INACTIVE', 'Only an active plan can be used for automatic trials.');
      }
    }
    values.autoTrialPlanId = params.autoTrialPlanId ?? '';
  }

  const result = await updatePlatformSettingsCategory('billing', values, {
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
    reason: params.reason,
  });
  return { settings: await getTrialSettings(), changes: result.changes };
}

export interface AssignTrialParams {
  businessId: string;
  planId: string;
  durationDays: number;
  billingInterval: BillingInterval;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}

/** Administrator assignment of a trial. Refused when the business has already claimed one. */
export async function assignPlatformTrial(
  params: AssignTrialParams,
): Promise<{ subscription: TenantSubscriptionRecord; trial: TrialRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const owner = await client.query<{ user_id: string }>(
      `SELECT user_id FROM business_members WHERE business_id = $1 AND role = 'owner' ORDER BY created_at ASC LIMIT 1`,
      [params.businessId],
    );

    const claim = await claimTrial(client, {
      businessId: params.businessId,
      planId: params.planId,
      durationDays: params.durationDays,
      source: 'admin',
      ownerUserId: owner.rows[0]?.user_id ?? null,
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      reason: params.reason,
      billingInterval: params.billingInterval,
    });
    if (claim.status === 'skipped') throw trialSkipError(claim.reason);

    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.trial_assigned',
      targetType: 'tenant_subscription',
      targetId: claim.subscriptionId,
      reason: params.reason,
      metadata: {
        businessId: params.businessId,
        planId: params.planId,
        durationDays: claim.durationDays,
        billingInterval: params.billingInterval,
        startedAt: claim.startedAt.toISOString(),
        endsAt: claim.endsAt.toISOString(),
        managementMode: 'manual',
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    const [subscription, found] = await Promise.all([
      findTenantSubscriptionById(claim.subscriptionId),
      findTrialBySubscriptionId(claim.subscriptionId),
    ]);
    return { subscription: subscription!, trial: found!.trial, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function extendPlatformTrial(params: {
  subscriptionId: string;
  extendDays: number;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ subscription: TenantSubscriptionRecord; trial: TrialRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    const extension = await extendTrial(client, {
      subscriptionId: params.subscriptionId,
      extendDays: params.extendDays,
      platformAdminId: params.platformAdminId,
      reason: params.reason,
    });
    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.trial_extended',
      targetType: 'tenant_subscription',
      targetId: params.subscriptionId,
      reason: params.reason,
      metadata: {
        businessId: extension.businessId,
        extendDays: params.extendDays,
        previousEndsAt: extension.previousEndsAt.toISOString(),
        newEndsAt: extension.newEndsAt.toISOString(),
        totalDays: extension.totalDays,
      },
      requestId: params.requestId,
    });
    await client.query('COMMIT');
    const [subscription, found] = await Promise.all([
      findTenantSubscriptionById(params.subscriptionId),
      findTrialBySubscriptionId(params.subscriptionId),
    ]);
    return { subscription: subscription!, trial: found!.trial, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function getPlatformTrials(params: {
  status?: TrialStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { trials, total } = await listTrials(params);
  return { trials, pagination: { total, limit: params.limit, offset: params.offset } };
}

export async function getPlatformTrialHistory(
  subscriptionId: string,
): Promise<{ trial: TrialRecord; events: TrialEventRecord[] }> {
  const found = await findTrialBySubscriptionId(subscriptionId);
  if (!found) throw new HttpError(404, 'TRIAL_NOT_FOUND', 'No trial exists for this subscription.');
  return found;
}
