import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import type { TenantStatus } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import type {
  BillingInterval,
  BillingInvoiceRecord,
  BillingInvoiceStatus,
  BillingPaymentRecord,
  BillingPaymentStatus,
  PlatformBillingOverview,
  SubscriptionPlanRecord,
  SubscriptionStatus,
  TenantSubscriptionRecord,
} from './billing.types.js';
import { extendTrial } from './trials.repository.js';

interface PlanRow {
  id: string;
  name: string;
  description: string | null;
  monthly_price_cents: number;
  yearly_price_cents: number;
  currency: string;
  default_billing_interval: BillingInterval;
  ai_request_limit: number | null;
  ai_token_limit: string | number | null;
  widget_limit: number | null;
  staff_limit: number | null;
  kb_storage_limit_bytes: string | number | null;
  feature_entitlements: Record<string, boolean | string | number>;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface SubscriptionRow {
  id: string;
  business_id: string;
  business_name: string;
  business_status: TenantStatus;
  plan_id: string;
  plan_name: string;
  plan_is_active: boolean;
  status: SubscriptionStatus;
  billing_interval: BillingInterval;
  unit_price_cents: number;
  currency: string;
  management_mode: 'manual' | 'gateway';
  started_at: Date;
  current_period_start: Date;
  current_period_end: Date;
  renewal_at: Date | null;
  trial_ends_at: Date | null;
  cancelled_at: Date | null;
  grace_period_ends_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapPlanRow(row: PlanRow): SubscriptionPlanRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    monthlyPriceCents: row.monthly_price_cents,
    yearlyPriceCents: row.yearly_price_cents,
    currency: row.currency.trim(),
    defaultBillingInterval: row.default_billing_interval,
    aiRequestLimit: row.ai_request_limit,
    aiTokenLimit: row.ai_token_limit !== null ? Number(row.ai_token_limit) : null,
    widgetLimit: row.widget_limit,
    staffLimit: row.staff_limit,
    kbStorageLimitBytes:
      row.kb_storage_limit_bytes !== null ? Number(row.kb_storage_limit_bytes) : null,
    featureEntitlements: row.feature_entitlements ?? {},
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapSubscriptionRow(row: SubscriptionRow): TenantSubscriptionRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name,
    businessStatus: row.business_status,
    planId: row.plan_id,
    planName: row.plan_name,
    planIsActive: row.plan_is_active,
    status: row.status,
    billingInterval: row.billing_interval,
    unitPriceCents: row.unit_price_cents,
    currency: row.currency.trim(),
    managementMode: row.management_mode,
    startedAt: row.started_at.toISOString(),
    currentPeriodStart: row.current_period_start.toISOString(),
    currentPeriodEnd: row.current_period_end.toISOString(),
    renewalAt: row.renewal_at ? row.renewal_at.toISOString() : null,
    trialEndsAt: row.trial_ends_at ? row.trial_ends_at.toISOString() : null,
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    gracePeriodEndsAt: row.grace_period_ends_at ? row.grace_period_ends_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function insertBillingAuditLog(
  client: PoolClient,
  params: {
    platformAdminId: string;
    actorUserId: string;
    action: string;
    targetType: string;
    targetId: string;
    reason: string | null;
    metadata: Record<string, unknown>;
    requestId: string | null;
  },
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO platform_audit_logs (
       platform_admin_id,
       actor_user_id,
       action,
       target_type,
       target_id,
       reason,
       metadata,
       request_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     RETURNING id`,
    [
      params.platformAdminId,
      params.actorUserId,
      params.action,
      params.targetType,
      params.targetId,
      params.reason,
      JSON.stringify(params.metadata),
      params.requestId,
    ],
  );
  return result.rows[0]!.id;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function computePeriodEnd(start: Date, interval: BillingInterval): Date {
  const end = new Date(start.getTime());
  if (interval === 'yearly') {
    end.setUTCFullYear(end.getUTCFullYear() + 1);
  } else {
    end.setUTCDate(end.getUTCDate() + 30);
  }
  return end;
}

export async function queryBillingOverview(): Promise<PlatformBillingOverview> {
  const [plansRes, subsRes, paymentsRes, invoicesRes] = await Promise.all([
    postgresPool.query<{ total: number; active: number }>(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE is_active)::int AS active
       FROM subscription_plans`,
    ),
    postgresPool.query<{
      total: number;
      subscribed_tenants: number;
      trialing: number;
      active: number;
      past_due: number;
      cancelled: number;
      expired: number;
      suspended: number;
    }>(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(DISTINCT business_id) FILTER (
           WHERE status IN ('trialing', 'active', 'past_due')
         )::int AS subscribed_tenants,
         COUNT(*) FILTER (WHERE status = 'trialing')::int AS trialing,
         COUNT(*) FILTER (WHERE status = 'active')::int AS active,
         COUNT(*) FILTER (WHERE status = 'past_due')::int AS past_due,
         COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
         COUNT(*) FILTER (WHERE status = 'expired')::int AS expired,
         COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended
       FROM tenant_subscriptions`,
    ),
    postgresPool.query<{
      total: number;
      succeeded: number;
      failed: number;
      pending: number;
      refunded: number;
    }>(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
         COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
         COUNT(*) FILTER (WHERE status = 'refunded')::int AS refunded
       FROM billing_payments`,
    ),
    postgresPool.query<{
      total: number;
      open: number;
      paid: number;
      void: number;
      uncollectible: number;
    }>(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'open')::int AS open,
         COUNT(*) FILTER (WHERE status = 'paid')::int AS paid,
         COUNT(*) FILTER (WHERE status = 'void')::int AS void,
         COUNT(*) FILTER (WHERE status = 'uncollectible')::int AS uncollectible
       FROM billing_invoices`,
    ),
  ]);

  const p = plansRes.rows[0];
  const s = subsRes.rows[0];
  const pay = paymentsRes.rows[0];
  const inv = invoicesRes.rows[0];

  return {
    gatewayConfigured: false,
    gatewayStatusReason:
      'No payment gateway is integrated; subscriptions are managed as manual records.',
    revenueAvailable: false,
    mrrCents: null,
    arrCents: null,
    revenueUnavailableReason:
      'MRR and ARR are unavailable until a verified payment gateway is integrated.',
    plans: {
      total: p?.total ?? 0,
      active: p?.active ?? 0,
    },
    subscriptions: {
      total: s?.total ?? 0,
      subscribedTenants: s?.subscribed_tenants ?? 0,
      trialing: s?.trialing ?? 0,
      active: s?.active ?? 0,
      pastDue: s?.past_due ?? 0,
      cancelled: s?.cancelled ?? 0,
      expired: s?.expired ?? 0,
      suspended: s?.suspended ?? 0,
    },
    payments: {
      total: pay?.total ?? 0,
      succeeded: pay?.succeeded ?? 0,
      failed: pay?.failed ?? 0,
      pending: pay?.pending ?? 0,
      refunded: pay?.refunded ?? 0,
    },
    invoices: {
      total: inv?.total ?? 0,
      open: inv?.open ?? 0,
      paid: inv?.paid ?? 0,
      void: inv?.void ?? 0,
      uncollectible: inv?.uncollectible ?? 0,
    },
  };
}

export async function listSubscriptionPlans(params: {
  isActive?: boolean | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ plans: SubscriptionPlanRecord[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.isActive !== undefined) {
    values.push(params.isActive);
    conditions.push(`is_active = $${values.length}`);
  }

  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(`name ILIKE $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM subscription_plans ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const result = await postgresPool.query<PlanRow>(
    `SELECT *
     FROM subscription_plans
     ${whereClause}
     ORDER BY is_active DESC, monthly_price_cents ASC, name ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    listValues,
  );

  return {
    plans: result.rows.map(mapPlanRow),
    total: countRes.rows[0]?.total ?? 0,
  };
}

export async function findSubscriptionPlanById(
  planId: string,
): Promise<SubscriptionPlanRecord | null> {
  const res = await postgresPool.query<PlanRow>(
    `SELECT * FROM subscription_plans WHERE id = $1 LIMIT 1`,
    [planId],
  );
  return res.rows[0] ? mapPlanRow(res.rows[0]) : null;
}

export async function createSubscriptionPlanWithAudit(params: {
  name: string;
  description: string | null;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  defaultBillingInterval: BillingInterval;
  aiRequestLimit: number | null;
  aiTokenLimit: number | null;
  widgetLimit: number | null;
  staffLimit: number | null;
  kbStorageLimitBytes: number | null;
  featureEntitlements: Record<string, boolean | string | number>;
  isActive: boolean;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ plan: SubscriptionPlanRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const inserted = await client.query<PlanRow>(
      `INSERT INTO subscription_plans (
         name, description, monthly_price_cents, yearly_price_cents, currency,
         default_billing_interval, ai_request_limit, ai_token_limit, widget_limit,
         staff_limit, kb_storage_limit_bytes, feature_entitlements, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
       RETURNING *`,
      [
        params.name,
        params.description,
        params.monthlyPriceCents,
        params.yearlyPriceCents,
        params.currency,
        params.defaultBillingInterval,
        params.aiRequestLimit,
        params.aiTokenLimit,
        params.widgetLimit,
        params.staffLimit,
        params.kbStorageLimitBytes,
        JSON.stringify(params.featureEntitlements),
        params.isActive,
      ],
    );

    const plan = mapPlanRow(inserted.rows[0]!);
    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.plan_created',
      targetType: 'subscription_plan',
      targetId: plan.id,
      reason: params.reason,
      metadata: {
        name: plan.name,
        currency: plan.currency,
        monthlyPriceCents: plan.monthlyPriceCents,
        yearlyPriceCents: plan.yearlyPriceCents,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    return { plan, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new HttpError(
        409,
        'PLAN_NAME_ALREADY_EXISTS',
        'A subscription plan with this name already exists.',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function updateSubscriptionPlanWithAudit(params: {
  planId: string;
  updates: {
    name?: string | undefined;
    description?: string | null | undefined;
    monthlyPriceCents?: number | undefined;
    yearlyPriceCents?: number | undefined;
    currency?: string | undefined;
    defaultBillingInterval?: BillingInterval | undefined;
    aiRequestLimit?: number | null | undefined;
    aiTokenLimit?: number | null | undefined;
    widgetLimit?: number | null | undefined;
    staffLimit?: number | null | undefined;
    kbStorageLimitBytes?: number | null | undefined;
    featureEntitlements?: Record<string, boolean | string | number> | undefined;
  };
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ plan: SubscriptionPlanRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const existingRes = await client.query<PlanRow>(
      `SELECT * FROM subscription_plans WHERE id = $1 FOR UPDATE`,
      [params.planId],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
    }

    const u = params.updates;
    const updatedRes = await client.query<PlanRow>(
      `UPDATE subscription_plans
       SET name = $2,
           description = $3,
           monthly_price_cents = $4,
           yearly_price_cents = $5,
           currency = $6,
           default_billing_interval = $7,
           ai_request_limit = $8,
           ai_token_limit = $9,
           widget_limit = $10,
           staff_limit = $11,
           kb_storage_limit_bytes = $12,
           feature_entitlements = $13::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [
        params.planId,
        u.name ?? existing.name,
        u.description !== undefined ? u.description : existing.description,
        u.monthlyPriceCents ?? existing.monthly_price_cents,
        u.yearlyPriceCents ?? existing.yearly_price_cents,
        u.currency ?? existing.currency.trim(),
        u.defaultBillingInterval ?? existing.default_billing_interval,
        u.aiRequestLimit !== undefined ? u.aiRequestLimit : existing.ai_request_limit,
        u.aiTokenLimit !== undefined ? u.aiTokenLimit : existing.ai_token_limit,
        u.widgetLimit !== undefined ? u.widgetLimit : existing.widget_limit,
        u.staffLimit !== undefined ? u.staffLimit : existing.staff_limit,
        u.kbStorageLimitBytes !== undefined
          ? u.kbStorageLimitBytes
          : existing.kb_storage_limit_bytes,
        JSON.stringify(u.featureEntitlements ?? existing.feature_entitlements),
      ],
    );

    const plan = mapPlanRow(updatedRes.rows[0]!);
    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.plan_updated',
      targetType: 'subscription_plan',
      targetId: plan.id,
      reason: params.reason,
      metadata: {
        name: plan.name,
        monthlyPriceCents: plan.monthlyPriceCents,
        yearlyPriceCents: plan.yearlyPriceCents,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    return { plan, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new HttpError(
        409,
        'PLAN_NAME_ALREADY_EXISTS',
        'A subscription plan with this name already exists.',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function transitionPlanActiveStatusWithAudit(params: {
  planId: string;
  targetActive: boolean;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ plan: SubscriptionPlanRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const existingRes = await client.query<PlanRow>(
      `SELECT * FROM subscription_plans WHERE id = $1 FOR UPDATE`,
      [params.planId],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
    }

    if (existing.is_active === params.targetActive) {
      throw new HttpError(
        409,
        params.targetActive ? 'PLAN_ALREADY_ACTIVE' : 'PLAN_ALREADY_INACTIVE',
        params.targetActive
          ? 'Subscription plan is already active.'
          : 'Subscription plan is already inactive.',
      );
    }

    const updatedRes = await client.query<PlanRow>(
      `UPDATE subscription_plans
       SET is_active = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [params.planId, params.targetActive],
    );

    const plan = mapPlanRow(updatedRes.rows[0]!);
    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: params.targetActive ? 'billing.plan_activated' : 'billing.plan_deactivated',
      targetType: 'subscription_plan',
      targetId: plan.id,
      reason: params.reason,
      metadata: { name: plan.name, isActive: plan.isActive },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    return { plan, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const SUBSCRIPTION_SELECT_SQL = `
  SELECT
    ts.id,
    ts.business_id,
    b.name AS business_name,
    b.status AS business_status,
    ts.plan_id,
    sp.name AS plan_name,
    sp.is_active AS plan_is_active,
    ts.status,
    ts.billing_interval,
    ts.unit_price_cents,
    ts.currency,
    ts.management_mode,
    ts.started_at,
    ts.current_period_start,
    ts.current_period_end,
    ts.renewal_at,
    ts.trial_ends_at,
    ts.cancelled_at,
    ts.grace_period_ends_at,
    ts.created_at,
    ts.updated_at
  FROM tenant_subscriptions ts
  INNER JOIN businesses b ON b.id = ts.business_id
  INNER JOIN subscription_plans sp ON sp.id = ts.plan_id
`;

export async function listTenantSubscriptions(params: {
  status?: SubscriptionStatus | undefined;
  planId?: string | undefined;
  businessId?: string | undefined;
  search?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}): Promise<{ subscriptions: TenantSubscriptionRecord[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.status) {
    values.push(params.status);
    conditions.push(`ts.status = $${values.length}`);
  }
  if (params.planId) {
    values.push(params.planId);
    conditions.push(`ts.plan_id = $${values.length}`);
  }
  if (params.businessId) {
    values.push(params.businessId);
    conditions.push(`ts.business_id = $${values.length}`);
  }
  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(`(b.name ILIKE $${values.length} OR sp.name ILIKE $${values.length})`);
  }
  if (params.from) {
    values.push(params.from);
    conditions.push(`ts.created_at >= $${values.length}`);
  }
  if (params.to) {
    values.push(params.to);
    conditions.push(`ts.created_at <= $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM tenant_subscriptions ts
     INNER JOIN businesses b ON b.id = ts.business_id
     INNER JOIN subscription_plans sp ON sp.id = ts.plan_id
     ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const res = await postgresPool.query<SubscriptionRow>(
    `${SUBSCRIPTION_SELECT_SQL}
     ${whereClause}
     ORDER BY ts.created_at DESC, ts.id ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    listValues,
  );

  return {
    subscriptions: res.rows.map(mapSubscriptionRow),
    total: countRes.rows[0]?.total ?? 0,
  };
}

export async function findTenantSubscriptionById(
  subscriptionId: string,
): Promise<TenantSubscriptionRecord | null> {
  const res = await postgresPool.query<SubscriptionRow>(
    `${SUBSCRIPTION_SELECT_SQL} WHERE ts.id = $1 LIMIT 1`,
    [subscriptionId],
  );
  return res.rows[0] ? mapSubscriptionRow(res.rows[0]) : null;
}

export async function createTenantSubscriptionWithAudit(params: {
  businessId: string;
  planId: string;
  billingInterval: BillingInterval;
  trialDays: number;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ subscription: TenantSubscriptionRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const bizRes = await client.query<{ id: string }>(
      `SELECT id FROM businesses WHERE id = $1 FOR UPDATE`,
      [params.businessId],
    );
    if (!bizRes.rows[0]) {
      throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    }

    const planRes = await client.query<PlanRow>(
      `SELECT * FROM subscription_plans WHERE id = $1 FOR UPDATE`,
      [params.planId],
    );
    const plan = planRes.rows[0];
    if (!plan) {
      throw new HttpError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
    }
    if (!plan.is_active) {
      throw new HttpError(
        409,
        'PLAN_INACTIVE',
        'Inactive subscription plans cannot be assigned to new subscriptions.',
      );
    }

    const now = new Date();
    const isTrial = params.trialDays > 0;
    const status: SubscriptionStatus = isTrial ? 'trialing' : 'active';
    const trialEndsAt = isTrial
      ? new Date(now.getTime() + params.trialDays * 24 * 60 * 60 * 1000)
      : null;
    const periodEnd = isTrial
      ? trialEndsAt!
      : computePeriodEnd(now, params.billingInterval);
    const unitPriceCents =
      params.billingInterval === 'yearly' ? plan.yearly_price_cents : plan.monthly_price_cents;

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO tenant_subscriptions (
         business_id, plan_id, status, billing_interval, unit_price_cents, currency,
         management_mode, started_at, current_period_start, current_period_end,
         renewal_at, trial_ends_at, created_by_user_id, updated_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, $7, $8, $8, $9, $10, $10)
       RETURNING id`,
      [
        params.businessId,
        params.planId,
        status,
        params.billingInterval,
        unitPriceCents,
        plan.currency.trim(),
        now,
        periodEnd,
        trialEndsAt,
        params.actorUserId,
      ],
    );

    const subscriptionId = inserted.rows[0]!.id;
    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.subscription_created',
      targetType: 'tenant_subscription',
      targetId: subscriptionId,
      reason: params.reason,
      metadata: {
        businessId: params.businessId,
        planId: params.planId,
        billingInterval: params.billingInterval,
        status,
        managementMode: 'manual',
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    const subscription = await findTenantSubscriptionById(subscriptionId);
    return { subscription: subscription!, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new HttpError(
        409,
        'SUBSCRIPTION_ALREADY_EXISTS',
        'Business already has an active or in-flight subscription.',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function changeSubscriptionPlanWithAudit(params: {
  subscriptionId: string;
  planId: string;
  billingInterval: BillingInterval;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ subscription: TenantSubscriptionRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const subRes = await client.query<{
      id: string;
      business_id: string;
      plan_id: string;
      status: SubscriptionStatus;
      billing_interval: BillingInterval;
    }>(
      `SELECT id, business_id, plan_id, status, billing_interval
       FROM tenant_subscriptions
       WHERE id = $1
       FOR UPDATE`,
      [params.subscriptionId],
    );
    const existing = subRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
    }

    if (existing.status === 'cancelled' || existing.status === 'expired') {
      throw new HttpError(
        409,
        'INVALID_SUBSCRIPTION_STATE',
        `Cannot change plan for a ${existing.status} subscription.`,
      );
    }

    const planRes = await client.query<PlanRow>(
      `SELECT * FROM subscription_plans WHERE id = $1 FOR UPDATE`,
      [params.planId],
    );
    const plan = planRes.rows[0];
    if (!plan) {
      throw new HttpError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
    }
    if (!plan.is_active) {
      throw new HttpError(409, 'PLAN_INACTIVE', 'Cannot switch to an inactive subscription plan.');
    }

    const unitPriceCents =
      params.billingInterval === 'yearly' ? plan.yearly_price_cents : plan.monthly_price_cents;

    await client.query(
      `UPDATE tenant_subscriptions
       SET plan_id = $2,
           billing_interval = $3,
           unit_price_cents = $4,
           currency = $5,
           updated_by_user_id = $6,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [
        existing.id,
        plan.id,
        params.billingInterval,
        unitPriceCents,
        plan.currency.trim(),
        params.actorUserId,
      ],
    );

    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.subscription_plan_changed',
      targetType: 'tenant_subscription',
      targetId: existing.id,
      reason: params.reason,
      metadata: {
        businessId: existing.business_id,
        previousPlanId: existing.plan_id,
        newPlanId: plan.id,
        previousInterval: existing.billing_interval,
        newInterval: params.billingInterval,
        managementMode: 'manual',
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    const subscription = await findTenantSubscriptionById(existing.id);
    return { subscription: subscription!, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function extendSubscriptionWithAudit(params: {
  subscriptionId: string;
  extendDays: number;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ subscription: TenantSubscriptionRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const subRes = await client.query<{
      id: string;
      business_id: string;
      status: SubscriptionStatus;
      current_period_end: Date;
      trial_ends_at: Date | null;
    }>(
      `SELECT id, business_id, status, current_period_end, trial_ends_at
       FROM tenant_subscriptions
       WHERE id = $1
       FOR UPDATE`,
      [params.subscriptionId],
    );
    const existing = subRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
    }

    // A free trial is extended through the trial rules (1-90 days per extension, 180 days in total,
    // recorded in the trial history) so this generic route cannot bypass them.
    if (existing.status === 'trialing' && existing.trial_ends_at) {
      const extension = await extendTrial(client, {
        subscriptionId: existing.id,
        extendDays: params.extendDays,
        platformAdminId: params.platformAdminId,
        reason: params.reason,
      });
      const trialAuditLogId = await insertBillingAuditLog(client, {
        platformAdminId: params.platformAdminId,
        actorUserId: params.actorUserId,
        action: 'billing.trial_extended',
        targetType: 'tenant_subscription',
        targetId: existing.id,
        reason: params.reason,
        metadata: {
          businessId: existing.business_id,
          extendDays: params.extendDays,
          previousEndsAt: extension.previousEndsAt.toISOString(),
          newEndsAt: extension.newEndsAt.toISOString(),
          totalDays: extension.totalDays,
        },
        requestId: params.requestId,
      });
      await client.query('COMMIT');
      const trialSubscription = await findTenantSubscriptionById(existing.id);
      return { subscription: trialSubscription!, auditLogId: trialAuditLogId };
    }

    if (existing.status === 'cancelled' || existing.status === 'expired') {
      throw new HttpError(
        409,
        'INVALID_SUBSCRIPTION_STATE',
        `Cannot extend a ${existing.status} subscription.`,
      );
    }

    const deltaMs = params.extendDays * 24 * 60 * 60 * 1000;
    const nextPeriodEnd = new Date(existing.current_period_end.getTime() + deltaMs);
    const nextTrialEndsAt =
      existing.status === 'trialing' && existing.trial_ends_at
        ? new Date(existing.trial_ends_at.getTime() + deltaMs)
        : existing.trial_ends_at;

    await client.query(
      `UPDATE tenant_subscriptions
       SET current_period_end = $2,
           renewal_at = $2,
           trial_ends_at = $3,
           updated_by_user_id = $4,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [existing.id, nextPeriodEnd, nextTrialEndsAt, params.actorUserId],
    );

    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'billing.subscription_extended',
      targetType: 'tenant_subscription',
      targetId: existing.id,
      reason: params.reason,
      metadata: {
        businessId: existing.business_id,
        extendDays: params.extendDays,
        previousPeriodEnd: existing.current_period_end.toISOString(),
        newPeriodEnd: nextPeriodEnd.toISOString(),
        managementMode: 'manual',
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    const subscription = await findTenantSubscriptionById(existing.id);
    return { subscription: subscription!, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function transitionSubscriptionStatusWithAudit(params: {
  subscriptionId: string;
  targetStatus: 'cancelled' | 'active' | 'suspended';
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ subscription: TenantSubscriptionRecord; auditLogId: string }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const subRes = await client.query<{
      id: string;
      business_id: string;
      status: SubscriptionStatus;
      billing_interval: BillingInterval;
      current_period_end: Date;
    }>(
      `SELECT id, business_id, status, billing_interval, current_period_end
       FROM tenant_subscriptions
       WHERE id = $1
       FOR UPDATE`,
      [params.subscriptionId],
    );
    const existing = subRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
    }

    if (params.targetStatus === 'cancelled') {
      if (existing.status === 'cancelled' || existing.status === 'expired') {
        throw new HttpError(
          409,
          'INVALID_SUBSCRIPTION_STATE',
          `Subscription is already ${existing.status}.`,
        );
      }
      await client.query(
        `UPDATE tenant_subscriptions
         SET status = 'cancelled',
             cancelled_at = CURRENT_TIMESTAMP,
             renewal_at = NULL,
             updated_by_user_id = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [existing.id, params.actorUserId],
      );
    } else if (params.targetStatus === 'suspended') {
      if (existing.status !== 'trialing' && existing.status !== 'active' && existing.status !== 'past_due') {
        throw new HttpError(
          409,
          'INVALID_SUBSCRIPTION_STATE',
          `Cannot suspend a ${existing.status} subscription.`,
        );
      }
      await client.query(
        `UPDATE tenant_subscriptions
         SET status = 'suspended',
             updated_by_user_id = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [existing.id, params.actorUserId],
      );
    } else {
      // reactivate -> active
      if (existing.status === 'active') {
        throw new HttpError(409, 'INVALID_SUBSCRIPTION_STATE', 'Subscription is already active.');
      }
      const now = new Date();
      const needsNewPeriod = existing.current_period_end <= now;
      const nextPeriodStart = needsNewPeriod ? now : undefined;
      const nextPeriodEnd = needsNewPeriod
        ? computePeriodEnd(now, existing.billing_interval)
        : existing.current_period_end;

      await client.query(
        `UPDATE tenant_subscriptions
         SET status = 'active',
             cancelled_at = NULL,
             current_period_start = COALESCE($2, current_period_start),
             current_period_end = $3,
             renewal_at = $3,
             updated_by_user_id = $4,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [existing.id, nextPeriodStart ?? null, nextPeriodEnd, params.actorUserId],
      );
    }

    const action =
      params.targetStatus === 'cancelled'
        ? 'billing.subscription_cancelled'
        : params.targetStatus === 'suspended'
          ? 'billing.subscription_suspended'
          : 'billing.subscription_reactivated';

    const auditLogId = await insertBillingAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action,
      targetType: 'tenant_subscription',
      targetId: existing.id,
      reason: params.reason,
      metadata: {
        businessId: existing.business_id,
        previousStatus: existing.status,
        newStatus: params.targetStatus,
        managementMode: 'manual',
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');
    const subscription = await findTenantSubscriptionById(existing.id);
    return { subscription: subscription!, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new HttpError(
        409,
        'SUBSCRIPTION_ALREADY_EXISTS',
        'Business already has another active subscription.',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listBillingPayments(params: {
  businessId?: string | undefined;
  status?: BillingPaymentStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}): Promise<{ payments: BillingPaymentRecord[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.businessId) {
    values.push(params.businessId);
    conditions.push(`bp.business_id = $${values.length}`);
  }
  if (params.status) {
    values.push(params.status);
    conditions.push(`bp.status = $${values.length}`);
  }
  if (params.from) {
    values.push(params.from);
    conditions.push(`bp.created_at >= $${values.length}`);
  }
  if (params.to) {
    values.push(params.to);
    conditions.push(`bp.created_at <= $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM billing_payments bp ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const res = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    subscription_id: string | null;
    amount_cents: number;
    currency: string;
    status: BillingPaymentStatus;
    provider: string;
    provider_transaction_ref: string | null;
    failure_reason: string | null;
    paid_at: Date | null;
    created_at: Date;
  }>(
    `SELECT
       bp.id, bp.business_id, b.name AS business_name, bp.subscription_id,
       bp.amount_cents, bp.currency, bp.status, bp.provider,
       bp.provider_transaction_ref, bp.failure_reason, bp.paid_at, bp.created_at
     FROM billing_payments bp
     INNER JOIN businesses b ON b.id = bp.business_id
     ${whereClause}
     ORDER BY bp.created_at DESC, bp.id ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    listValues,
  );

  return {
    payments: res.rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      businessName: r.business_name,
      subscriptionId: r.subscription_id,
      amountCents: r.amount_cents,
      currency: r.currency.trim(),
      status: r.status,
      provider: r.provider,
      providerTransactionRef: r.provider_transaction_ref,
      failureReason: r.failure_reason,
      paidAt: r.paid_at ? r.paid_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    })),
    total: countRes.rows[0]?.total ?? 0,
  };
}

export async function findBillingPaymentById(
  paymentId: string,
): Promise<BillingPaymentRecord | null> {
  const res = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    subscription_id: string | null;
    amount_cents: number;
    currency: string;
    status: BillingPaymentStatus;
    provider: string;
    provider_transaction_ref: string | null;
    failure_reason: string | null;
    paid_at: Date | null;
    created_at: Date;
  }>(
    `SELECT
       bp.id, bp.business_id, b.name AS business_name, bp.subscription_id,
       bp.amount_cents, bp.currency, bp.status, bp.provider,
       bp.provider_transaction_ref, bp.failure_reason, bp.paid_at, bp.created_at
     FROM billing_payments bp
     INNER JOIN businesses b ON b.id = bp.business_id
     WHERE bp.id = $1
     LIMIT 1`,
    [paymentId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    businessId: r.business_id,
    businessName: r.business_name,
    subscriptionId: r.subscription_id,
    amountCents: r.amount_cents,
    currency: r.currency.trim(),
    status: r.status,
    provider: r.provider,
    providerTransactionRef: r.provider_transaction_ref,
    failureReason: r.failure_reason,
    paidAt: r.paid_at ? r.paid_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };
}

export async function listBillingInvoices(params: {
  businessId?: string | undefined;
  status?: BillingInvoiceStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}): Promise<{ invoices: BillingInvoiceRecord[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.businessId) {
    values.push(params.businessId);
    conditions.push(`bi.business_id = $${values.length}`);
  }
  if (params.status) {
    values.push(params.status);
    conditions.push(`bi.status = $${values.length}`);
  }
  if (params.from) {
    values.push(params.from);
    conditions.push(`bi.issued_at >= $${values.length}`);
  }
  if (params.to) {
    values.push(params.to);
    conditions.push(`bi.issued_at <= $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM billing_invoices bi ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const res = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    subscription_id: string | null;
    invoice_number: string;
    amount_cents: number;
    tax_cents: number;
    currency: string;
    status: BillingInvoiceStatus;
    issued_at: Date;
    due_at: Date | null;
    paid_at: Date | null;
    has_document: boolean;
    created_at: Date;
  }>(
    `SELECT
       bi.id, bi.business_id, b.name AS business_name, bi.subscription_id,
       bi.invoice_number, bi.amount_cents, bi.tax_cents, bi.currency, bi.status,
       bi.issued_at, bi.due_at, bi.paid_at,
       (bi.document_storage_key IS NOT NULL) AS has_document,
       bi.created_at
     FROM billing_invoices bi
     INNER JOIN businesses b ON b.id = bi.business_id
     ${whereClause}
     ORDER BY bi.issued_at DESC, bi.id ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    listValues,
  );

  return {
    invoices: res.rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      businessName: r.business_name,
      subscriptionId: r.subscription_id,
      invoiceNumber: r.invoice_number,
      amountCents: r.amount_cents,
      taxCents: r.tax_cents,
      currency: r.currency.trim(),
      status: r.status,
      issuedAt: r.issued_at.toISOString(),
      dueAt: r.due_at ? r.due_at.toISOString() : null,
      paidAt: r.paid_at ? r.paid_at.toISOString() : null,
      downloadAvailable: r.has_document,
      createdAt: r.created_at.toISOString(),
    })),
    total: countRes.rows[0]?.total ?? 0,
  };
}

export async function findBillingInvoiceById(
  invoiceId: string,
): Promise<BillingInvoiceRecord | null> {
  const res = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    subscription_id: string | null;
    invoice_number: string;
    amount_cents: number;
    tax_cents: number;
    currency: string;
    status: BillingInvoiceStatus;
    issued_at: Date;
    due_at: Date | null;
    paid_at: Date | null;
    has_document: boolean;
    created_at: Date;
  }>(
    `SELECT
       bi.id, bi.business_id, b.name AS business_name, bi.subscription_id,
       bi.invoice_number, bi.amount_cents, bi.tax_cents, bi.currency, bi.status,
       bi.issued_at, bi.due_at, bi.paid_at,
       (bi.document_storage_key IS NOT NULL) AS has_document,
       bi.created_at
     FROM billing_invoices bi
     INNER JOIN businesses b ON b.id = bi.business_id
     WHERE bi.id = $1
     LIMIT 1`,
    [invoiceId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    businessId: r.business_id,
    businessName: r.business_name,
    subscriptionId: r.subscription_id,
    invoiceNumber: r.invoice_number,
    amountCents: r.amount_cents,
    taxCents: r.tax_cents,
    currency: r.currency.trim(),
    status: r.status,
    issuedAt: r.issued_at.toISOString(),
    dueAt: r.due_at ? r.due_at.toISOString() : null,
    paidAt: r.paid_at ? r.paid_at.toISOString() : null,
    downloadAvailable: r.has_document,
    createdAt: r.created_at.toISOString(),
  };
}

