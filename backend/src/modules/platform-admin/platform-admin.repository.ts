import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import type { BusinessRole, TenantStatus } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { enqueueIngestionJob } from '../ingestion-jobs/ingestion-jobs.repository.js';
import { bumpKnowledgeEpoch } from '../vector-cleanup/vector-cleanup.repository.js';
import type {
  PlatformAdminRecord,
  PlatformAiProvider,
  PlatformAiUsageModelSummary,
  PlatformAiUsageOverview,
  PlatformAiUsageProviderSummary,
  PlatformAiUsageTenantDetail,
  PlatformAiUsageTenantSummary,
  PlatformAiUsageTrendPoint,
  PlatformAssistantConfigOverview,
  PlatformAssistantDetail,
  PlatformAssistantHealthStatus,
  PlatformAssistantPublicAccessStatus,
  PlatformAssistantPublishState,
  PlatformAssistantSummary,
  PlatformAssistantUsageStats,
  PlatformAssistantWidgetInstallation,
  PlatformAuditLogEntry,
  PlatformKnowledgeBaseDetail,
  PlatformKnowledgeBaseDocument,
  PlatformKnowledgeBaseFailure,
  PlatformKnowledgeBaseHealthStatus,
  PlatformKnowledgeBaseSummary,
  PlatformKnowledgeDocumentStatus,
  PlatformKnowledgeDocumentVisibility,
  PlatformOverview,
  PlatformQdrantCollectionHealth,
  PlatformTenantDetail,
  PlatformTenantMember,
  PlatformTenantSummary,
  PlatformUserAdminStatus,
  PlatformUserDetail,
  PlatformUserMembership,
  PlatformUserSummary,
  PlatformWidgetDetail,
  PlatformWidgetDiagnostics,
  PlatformWidgetHealthStatus,
  PlatformWidgetOriginUsage,
  PlatformWidgetStatus,
  PlatformWidgetSummary,
} from './platform-admin.types.js';

interface TenantSummaryRow {
  id: string;
  name: string;
  status: TenantStatus;
  suspended_at: Date | null;
  suspended_reason: string | null;
  created_at: Date;
  updated_at: Date;
  member_count: number;
  location_count: number;
  assistant_count: number;
  document_count: number;
  conversation_count: number;
}

interface TenantDetailRow extends TenantSummaryRow {
  lead_count: number;
  booking_count: number;
}

function mapTenantSummary(row: TenantSummaryRow): PlatformTenantSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    suspendedAt: row.suspended_at ? row.suspended_at.toISOString() : null,
    suspendedReason: row.suspended_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    memberCount: row.member_count,
    locationCount: row.location_count,
    assistantCount: row.assistant_count,
    documentCount: row.document_count,
    conversationCount: row.conversation_count,
  };
}

export async function findActivePlatformAdminByUserId(
  userId: string,
): Promise<PlatformAdminRecord | null> {
  const result = await postgresPool.query<{
    id: string;
    user_id: string;
    status: 'active' | 'revoked';
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, user_id, status, created_at, updated_at
     FROM platform_admins
     WHERE user_id = $1 AND status = 'active'
     LIMIT 1`,
    [userId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listPlatformTenants(params: {
  status?: TenantStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ tenants: PlatformTenantSummary[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.status) {
    values.push(params.status);
    conditions.push(`b.status = $${values.length}`);
  }

  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(`b.name ILIKE $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM businesses b ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<TenantSummaryRow>(
    `SELECT
       b.id,
       b.name,
       b.status,
       b.suspended_at,
       b.suspended_reason,
       b.created_at,
       b.updated_at,
       (SELECT COUNT(*)::int FROM business_members bm WHERE bm.business_id = b.id) AS member_count,
       (SELECT COUNT(*)::int FROM business_locations bl WHERE bl.business_id = b.id) AS location_count,
       (SELECT COUNT(*)::int FROM assistants a WHERE a.business_id = b.id) AS assistant_count,
       (SELECT COUNT(*)::int FROM documents d WHERE d.business_id = b.id) AS document_count,
       (SELECT COUNT(*)::int FROM conversations c WHERE c.business_id = b.id) AS conversation_count
     FROM businesses b
     ${whereClause}
     ORDER BY b.created_at DESC, b.id ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    tenants: result.rows.map(mapTenantSummary),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function findPlatformTenantById(
  businessId: string,
): Promise<PlatformTenantDetail | null> {
  const result = await postgresPool.query<TenantDetailRow>(
    `SELECT
       b.id,
       b.name,
       b.status,
       b.suspended_at,
       b.suspended_reason,
       b.created_at,
       b.updated_at,
       (SELECT COUNT(*)::int FROM business_members bm WHERE bm.business_id = b.id) AS member_count,
       (SELECT COUNT(*)::int FROM business_locations bl WHERE bl.business_id = b.id) AS location_count,
       (SELECT COUNT(*)::int FROM assistants a WHERE a.business_id = b.id) AS assistant_count,
       (SELECT COUNT(*)::int FROM documents d WHERE d.business_id = b.id) AS document_count,
       (SELECT COUNT(*)::int FROM conversations c WHERE c.business_id = b.id) AS conversation_count,
       (SELECT COUNT(*)::int FROM leads l WHERE l.business_id = b.id) AS lead_count,
       (SELECT COUNT(*)::int FROM booking_requests br WHERE br.business_id = b.id) AS booking_count
     FROM businesses b
     WHERE b.id = $1
     LIMIT 1`,
    [businessId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    ...mapTenantSummary(row),
    leadCount: row.lead_count,
    bookingCount: row.booking_count,
  };
}

export async function listPlatformTenantMembers(
  businessId: string,
): Promise<PlatformTenantMember[] | null> {
  const businessCheck = await postgresPool.query<{ id: string }>(
    `SELECT id FROM businesses WHERE id = $1 LIMIT 1`,
    [businessId],
  );
  if (!businessCheck.rows[0]) {
    return null;
  }

  const result = await postgresPool.query<{
    membership_id: string;
    user_id: string;
    business_id: string;
    email: string;
    display_name: string;
    role: BusinessRole | 'staff';
    invitation_type: 'business_owner' | 'staff' | null;
    membership_status: 'pending' | 'active' | 'inactive';
    has_credentials: boolean;
    active_session_count: number;
    last_seen_at: Date | null;
    created_at: Date;
    updated_at: Date;
    deactivated_at: Date | null;
  }>(
    `SELECT
       bm.id AS membership_id,
       u.id AS user_id,
       bm.business_id,
       u.email,
       u.display_name,
       bm.role,
       latest_invite.invitation_type,
       bm.status AS membership_status,
       EXISTS (SELECT 1 FROM user_credentials uc WHERE uc.user_id = u.id) AS has_credentials,
       (
         SELECT COUNT(*)::int
         FROM staff_sessions ss
         WHERE ss.user_id = u.id
           AND ss.revoked_at IS NULL
           AND ss.expires_at > CURRENT_TIMESTAMP
       ) AS active_session_count,
       (
         SELECT MAX(ss.last_seen_at)
         FROM staff_sessions ss
         WHERE ss.user_id = u.id
       ) AS last_seen_at,
       bm.created_at,
       bm.updated_at,
       bm.deactivated_at
     FROM business_members bm
     INNER JOIN users u ON u.id = bm.user_id
     LEFT JOIN LATERAL (
       SELECT ai.invitation_type
       FROM account_invitations ai
       WHERE ai.membership_id = bm.id
         AND ai.business_id = bm.business_id
       ORDER BY ai.created_at DESC
       LIMIT 1
     ) latest_invite ON TRUE
     WHERE bm.business_id = $1
     ORDER BY CASE bm.role WHEN 'owner' THEN 0 WHEN 'operator' THEN 1 ELSE 2 END, bm.created_at ASC, bm.id ASC`,
    [businessId],
  );

  return result.rows.map((row) => ({
    membershipId: row.membership_id,
    userId: row.user_id,
    businessId: row.business_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    invitationType: row.invitation_type,
    membershipStatus: row.membership_status,
    accountStatus: row.has_credentials ? 'active' : 'pending_activation',
    activeSessionCount: row.active_session_count,
    lastSeenAt: row.last_seen_at ? row.last_seen_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    deactivatedAt: row.deactivated_at ? row.deactivated_at.toISOString() : null,
  }));
}

export async function transitionTenantStatusWithAudit(params: {
  businessId: string;
  targetStatus: TenantStatus;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ tenant: PlatformTenantSummary; auditLogId: string }> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const existingResult = await client.query<{ id: string; status: TenantStatus }>(
      `SELECT id, status FROM businesses WHERE id = $1 FOR UPDATE`,
      [params.businessId],
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    }

    if (existing.status === params.targetStatus) {
      if (params.targetStatus === 'suspended') {
        throw new HttpError(409, 'TENANT_ALREADY_SUSPENDED', 'Tenant is already suspended.');
      }
      throw new HttpError(409, 'TENANT_ALREADY_ACTIVE', 'Tenant is already active.');
    }

    let revokedVisitorSessionCount = 0;

    if (params.targetStatus === 'suspended') {
      await client.query(
        `UPDATE businesses
         SET status = 'suspended',
             suspended_at = CURRENT_TIMESTAMP,
             suspended_reason = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [params.businessId, params.reason],
      );

      // Mobile 02: cut off live public widget sessions in the same transaction. Reactivation
      // does not restore them; visitors start a new session.
      const revoked = await client.query(
        `UPDATE visitor_sessions
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE business_id = $1 AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP`,
        [params.businessId],
      );
      revokedVisitorSessionCount = revoked.rowCount ?? 0;
    } else {
      await client.query(
        `UPDATE businesses
         SET status = 'active',
             suspended_at = NULL,
             suspended_reason = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [params.businessId],
      );
    }

    const action = params.targetStatus === 'suspended' ? 'tenant.suspended' : 'tenant.activated';
    const auditResult = await client.query<{ id: string }>(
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
       VALUES ($1, $2, $3, 'business', $4, $5, $6::jsonb, $7)
       RETURNING id`,
      [
        params.platformAdminId,
        params.actorUserId,
        action,
        params.businessId,
        params.reason,
        JSON.stringify({
          previousStatus: existing.status,
          newStatus: params.targetStatus,
          ...(params.targetStatus === 'suspended' ? { revokedVisitorSessionCount } : {}),
        }),
        params.requestId,
      ],
    );

    await client.query('COMMIT');

    const updated = await findPlatformTenantById(params.businessId);
    if (!updated) {
      throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    }

    return {
      tenant: updated,
      auditLogId: auditResult.rows[0]!.id,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listPlatformAuditLogs(params: {
  targetId?: string | undefined;
  action?: string | undefined;
  actor?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}): Promise<{ auditLogs: PlatformAuditLogEntry[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.targetId) {
    values.push(params.targetId);
    conditions.push(`pal.target_id = $${values.length}`);
  }

  if (params.action) {
    values.push(params.action);
    conditions.push(`pal.action = $${values.length}`);
  }

  if (params.actor) {
    const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.actor);
    if (uuidLike) {
      values.push(params.actor.toLowerCase());
      conditions.push(`pal.actor_user_id = $${values.length}`);
    } else {
      values.push(`%${params.actor}%`);
      conditions.push(`(u.email ILIKE $${values.length} OR u.display_name ILIKE $${values.length})`);
    }
  }

  if (params.from) {
    values.push(params.from.toISOString());
    conditions.push(`pal.created_at >= $${values.length}::timestamptz`);
  }

  if (params.to) {
    values.push(params.to.toISOString());
    conditions.push(`pal.created_at <= $${values.length}::timestamptz`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM platform_audit_logs pal
     INNER JOIN users u ON u.id = pal.actor_user_id
     ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<{
    id: string;
    platform_admin_id: string;
    actor_user_id: string;
    actor_email: string;
    actor_display_name: string;
    action: string;
    target_type: string;
    target_id: string | null;
    reason: string | null;
    metadata: Record<string, unknown>;
    request_id: string | null;
    created_at: Date;
  }>(
    `SELECT
       pal.id,
       pal.platform_admin_id,
       pal.actor_user_id,
       u.email AS actor_email,
       u.display_name AS actor_display_name,
       pal.action,
       pal.target_type,
       pal.target_id,
       pal.reason,
       pal.metadata,
       pal.request_id,
       pal.created_at
     FROM platform_audit_logs pal
     INNER JOIN users u ON u.id = pal.actor_user_id
     ${whereClause}
     ORDER BY pal.created_at DESC, pal.id ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    auditLogs: result.rows.map((row) => ({
      id: row.id,
      platformAdminId: row.platform_admin_id,
      actorUserId: row.actor_user_id,
      actorEmail: row.actor_email,
      actorDisplayName: row.actor_display_name,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      reason: row.reason,
      metadata: row.metadata,
      requestId: row.request_id,
      createdAt: row.created_at.toISOString(),
    })),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function queryPlatformUsageCounts(): Promise<PlatformOverview['usage']> {
  const result = await postgresPool.query<{
    tenants_total: number;
    tenants_active: number;
    tenants_suspended: number;
    users_total: number;
    platform_admins_active: number;
    locations: number;
    assistants: number;
    documents: number;
    conversations: number;
    leads: number;
    bookings: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM businesses) AS tenants_total,
       (SELECT COUNT(*)::int FROM businesses WHERE status = 'active') AS tenants_active,
       (SELECT COUNT(*)::int FROM businesses WHERE status = 'suspended') AS tenants_suspended,
       (SELECT COUNT(*)::int FROM users) AS users_total,
       (SELECT COUNT(*)::int FROM platform_admins WHERE status = 'active') AS platform_admins_active,
       (SELECT COUNT(*)::int FROM business_locations) AS locations,
       (SELECT COUNT(*)::int FROM assistants) AS assistants,
       (SELECT COUNT(*)::int FROM documents) AS documents,
       (SELECT COUNT(*)::int FROM conversations) AS conversations,
       (SELECT COUNT(*)::int FROM leads) AS leads,
       (SELECT COUNT(*)::int FROM booking_requests) AS bookings`,
  );

  const row = result.rows[0];
  return {
    tenants: {
      total: row?.tenants_total ?? 0,
      active: row?.tenants_active ?? 0,
      suspended: row?.tenants_suspended ?? 0,
    },
    users: {
      total: row?.users_total ?? 0,
      platformAdminsActive: row?.platform_admins_active ?? 0,
    },
    resources: {
      locations: row?.locations ?? 0,
      assistants: row?.assistants ?? 0,
      documents: row?.documents ?? 0,
      conversations: row?.conversations ?? 0,
      leads: row?.leads ?? 0,
      bookings: row?.bookings ?? 0,
    },
  };
}

interface UserSummaryRow {
  id: string;
  email: string;
  display_name: string;
  created_at: Date;
  updated_at: Date;
  platform_admin_status: PlatformUserAdminStatus;
  membership_count: number;
  active_session_count: number;
  last_seen_at: Date | null;
}

function mapUserSummary(row: UserSummaryRow): PlatformUserSummary {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    platformAdminStatus: row.platform_admin_status,
    membershipCount: row.membership_count,
    activeSessionCount: row.active_session_count,
    lastSeenAt: row.last_seen_at ? row.last_seen_at.toISOString() : null,
  };
}

async function insertPlatformAuditLog(
  client: PoolClient,
  params: {
    platformAdminId: string;
    actorUserId: string;
    action: string;
    targetType: string;
    targetId: string | null;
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

export async function listPlatformUsers(params: {
  platformAdminStatus?: PlatformUserAdminStatus | undefined;
  businessId?: string | undefined;
  businessRole?: 'owner' | 'operator' | 'staff' | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ users: PlatformUserSummary[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.platformAdminStatus === 'active') {
    conditions.push(`pa.status = 'active'`);
  } else if (params.platformAdminStatus === 'revoked') {
    conditions.push(`pa.status = 'revoked'`);
  } else if (params.platformAdminStatus === 'none') {
    conditions.push(`pa.id IS NULL`);
  }

  if (params.businessId || params.businessRole) {
    const memberConditions: string[] = ['bm.user_id = u.id'];
    if (params.businessId) {
      values.push(params.businessId);
      memberConditions.push(`bm.business_id = $${values.length}`);
    }
    if (params.businessRole === 'owner') {
      memberConditions.push(`bm.role = 'owner'`);
    } else if (params.businessRole === 'operator') {
      memberConditions.push(`bm.role = 'operator'`);
    } else if (params.businessRole === 'staff') {
      memberConditions.push(
        `bm.role = 'operator' AND EXISTS (SELECT 1 FROM account_invitations ai WHERE ai.membership_id = bm.id AND ai.invitation_type = 'staff')`,
      );
    }
    conditions.push(`EXISTS (SELECT 1 FROM business_members bm WHERE ${memberConditions.join(' AND ')})`);
  }

  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(`(u.email ILIKE $${values.length} OR u.display_name ILIKE $${values.length})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM users u
     LEFT JOIN platform_admins pa ON pa.user_id = u.id
     ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<UserSummaryRow>(
    `SELECT
       u.id,
       u.email,
       u.display_name,
       u.created_at,
       u.updated_at,
       COALESCE(pa.status, 'none') AS platform_admin_status,
       (SELECT COUNT(*)::int FROM business_members bm WHERE bm.user_id = u.id) AS membership_count,
       (SELECT COUNT(*)::int FROM staff_sessions ss WHERE ss.user_id = u.id AND ss.revoked_at IS NULL AND ss.expires_at > CURRENT_TIMESTAMP) AS active_session_count,
       (SELECT MAX(ss.last_seen_at) FROM staff_sessions ss WHERE ss.user_id = u.id) AS last_seen_at
     FROM users u
     LEFT JOIN platform_admins pa ON pa.user_id = u.id
     ${whereClause}
     ORDER BY u.created_at DESC, u.id ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    users: result.rows.map(mapUserSummary),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function findPlatformUserById(userId: string): Promise<PlatformUserDetail | null> {
  const userResult = await postgresPool.query<
    UserSummaryRow & {
      pa_id: string | null;
      pa_status: 'active' | 'revoked' | null;
      pa_created_at: Date | null;
      pa_updated_at: Date | null;
    }
  >(
    `SELECT
       u.id,
       u.email,
       u.display_name,
       u.created_at,
       u.updated_at,
       COALESCE(pa.status, 'none') AS platform_admin_status,
       (SELECT COUNT(*)::int FROM business_members bm WHERE bm.user_id = u.id) AS membership_count,
       (SELECT COUNT(*)::int FROM staff_sessions ss WHERE ss.user_id = u.id AND ss.revoked_at IS NULL AND ss.expires_at > CURRENT_TIMESTAMP) AS active_session_count,
       (SELECT MAX(ss.last_seen_at) FROM staff_sessions ss WHERE ss.user_id = u.id) AS last_seen_at,
       pa.id AS pa_id,
       pa.status AS pa_status,
       pa.created_at AS pa_created_at,
       pa.updated_at AS pa_updated_at
     FROM users u
     LEFT JOIN platform_admins pa ON pa.user_id = u.id
     WHERE u.id = $1
     LIMIT 1`,
    [userId],
  );

  const row = userResult.rows[0];
  if (!row) {
    return null;
  }

  const membershipsResult = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    business_status: TenantStatus;
    role: BusinessRole;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       bm.id,
       bm.business_id,
       b.name AS business_name,
       b.status AS business_status,
       bm.role,
       bm.created_at,
       bm.updated_at
     FROM business_members bm
     INNER JOIN businesses b ON b.id = bm.business_id
     WHERE bm.user_id = $1
     ORDER BY b.name ASC, bm.created_at ASC`,
    [userId],
  );

  const memberships: PlatformUserMembership[] = membershipsResult.rows.map((m) => ({
    id: m.id,
    businessId: m.business_id,
    businessName: m.business_name,
    businessStatus: m.business_status,
    role: m.role,
    createdAt: m.created_at.toISOString(),
    updatedAt: m.updated_at.toISOString(),
  }));

  const platformAdmin: PlatformAdminRecord | null =
    row.pa_id && row.pa_status && row.pa_created_at && row.pa_updated_at
      ? {
          id: row.pa_id,
          userId: row.id,
          status: row.pa_status,
          createdAt: row.pa_created_at.toISOString(),
          updatedAt: row.pa_updated_at.toISOString(),
        }
      : null;

  return {
    ...mapUserSummary(row),
    platformAdmin,
    memberships,
  };
}

export async function grantPlatformAdminWithAudit(params: {
  targetUserId: string;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ user: PlatformUserDetail; auditLogId: string }> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const userCheck = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
      [params.targetUserId],
    );
    if (!userCheck.rows[0]) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const existingAdmin = await client.query<{ id: string; status: 'active' | 'revoked' }>(
      `SELECT id, status FROM platform_admins WHERE user_id = $1 FOR UPDATE`,
      [params.targetUserId],
    );

    const existing = existingAdmin.rows[0];
    let previousStatus: PlatformUserAdminStatus = 'none';
    if (existing) {
      if (existing.status === 'active') {
        throw new HttpError(
          409,
          'PLATFORM_ADMIN_ALREADY_ACTIVE',
          'User already has active platform administrator access.',
        );
      }
      previousStatus = 'revoked';
      await client.query(
        `UPDATE platform_admins SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [existing.id],
      );
    } else {
      await client.query(
        `INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active')`,
        [params.targetUserId],
      );
    }

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'platform_admin.granted',
      targetType: 'user',
      targetId: params.targetUserId,
      reason: params.reason,
      metadata: { previousStatus, newStatus: 'active' },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformUserById(params.targetUserId);
    if (!updated) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    return { user: updated, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokePlatformAdminWithAudit(params: {
  targetUserId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ user: PlatformUserDetail; auditLogId: string; revokedSessionsCount: number }> {
  if (params.targetUserId === params.actorUserId) {
    throw new HttpError(
      409,
      'SELF_REVOKE_FORBIDDEN',
      'You cannot revoke your own platform administrator access.',
    );
  }

  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const userCheck = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
      [params.targetUserId],
    );
    if (!userCheck.rows[0]) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const activeAdmins = await client.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM platform_admins WHERE status = 'active' FOR UPDATE`,
    );

    const targetRecord = activeAdmins.rows.find((row) => row.user_id === params.targetUserId);
    if (!targetRecord) {
      throw new HttpError(
        409,
        'PLATFORM_ADMIN_NOT_ACTIVE',
        'User does not have active platform administrator access.',
      );
    }

    if (activeAdmins.rows.length <= 1) {
      throw new HttpError(
        409,
        'LAST_PLATFORM_ADMIN_FORBIDDEN',
        'Cannot revoke the last active platform administrator.',
      );
    }

    await client.query(
      `UPDATE platform_admins SET status = 'revoked', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [targetRecord.id],
    );

    const revokedSessions = await client.query<{ id: string }>(
      `UPDATE staff_sessions
       SET revoked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [params.targetUserId],
    );

    const revokedSessionsCount = revokedSessions.rowCount ?? revokedSessions.rows.length;

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'platform_admin.revoked',
      targetType: 'user',
      targetId: params.targetUserId,
      reason: params.reason,
      metadata: {
        previousStatus: 'active',
        newStatus: 'revoked',
        revokedSessionsCount,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformUserById(params.targetUserId);
    if (!updated) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    return { user: updated, auditLogId, revokedSessionsCount };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeUserSessionsWithAudit(params: {
  targetUserId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ user: PlatformUserDetail; auditLogId: string; revokedSessionsCount: number }> {
  if (params.targetUserId === params.actorUserId) {
    throw new HttpError(
      409,
      'SELF_SESSION_REVOKE_FORBIDDEN',
      'Use sign out to end your own active session.',
    );
  }

  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const userCheck = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
      [params.targetUserId],
    );
    if (!userCheck.rows[0]) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const revokedSessions = await client.query<{ id: string }>(
      `UPDATE staff_sessions
       SET revoked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [params.targetUserId],
    );

    const revokedSessionsCount = revokedSessions.rowCount ?? revokedSessions.rows.length;

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'user.sessions_revoked',
      targetType: 'user',
      targetId: params.targetUserId,
      reason: params.reason,
      metadata: { revokedSessionsCount },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformUserById(params.targetUserId);
    if (!updated) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    return { user: updated, auditLogId, revokedSessionsCount };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function addUserMembershipWithAudit(params: {
  targetUserId: string;
  businessId: string;
  role: BusinessRole;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ user: PlatformUserDetail; membershipId: string; auditLogId: string }> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const userCheck = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1`,
      [params.targetUserId],
    );
    if (!userCheck.rows[0]) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const businessCheck = await client.query<{ id: string }>(
      `SELECT id FROM businesses WHERE id = $1`,
      [params.businessId],
    );
    if (!businessCheck.rows[0]) {
      throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    }

    const existingMembership = await client.query<{ id: string }>(
      `SELECT id FROM business_members WHERE business_id = $1 AND user_id = $2 FOR UPDATE`,
      [params.businessId, params.targetUserId],
    );
    if (existingMembership.rows[0]) {
      throw new HttpError(
        409,
        'MEMBERSHIP_ALREADY_EXISTS',
        'User is already a member of this business.',
      );
    }

    const insertResult = await client.query<{ id: string }>(
      `INSERT INTO business_members (business_id, user_id, role)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [params.businessId, params.targetUserId, params.role],
    );
    const membershipId = insertResult.rows[0]!.id;

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'membership.added',
      targetType: 'user',
      targetId: params.targetUserId,
      reason: params.reason,
      metadata: {
        businessId: params.businessId,
        membershipId,
        role: params.role,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformUserById(params.targetUserId);
    if (!updated) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    return { user: updated, membershipId, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateUserMembershipRoleWithAudit(params: {
  targetUserId: string;
  membershipId: string;
  role: BusinessRole;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ user: PlatformUserDetail; auditLogId: string }> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const existingResult = await client.query<{
      id: string;
      business_id: string;
      role: BusinessRole;
    }>(
      `SELECT id, business_id, role
       FROM business_members
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [params.membershipId, params.targetUserId],
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND', 'Business membership not found.');
    }

    if (existing.role === params.role) {
      throw new HttpError(
        409,
        'MEMBERSHIP_ROLE_UNCHANGED',
        `Member already holds the ${params.role} role.`,
      );
    }

    if (existing.role === 'owner' && params.role !== 'owner') {
      const owners = await client.query<{ id: string }>(
        `SELECT id FROM business_members WHERE business_id = $1 AND role = 'owner' FOR UPDATE`,
        [existing.business_id],
      );
      if (owners.rows.length <= 1) {
        throw new HttpError(
          409,
          'LAST_BUSINESS_OWNER_FORBIDDEN',
          'Cannot demote the last owner of a business.',
        );
      }
    }

    await client.query(
      `UPDATE business_members
       SET role = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [existing.id, params.role],
    );

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'membership.role_updated',
      targetType: 'user',
      targetId: params.targetUserId,
      reason: params.reason,
      metadata: {
        businessId: existing.business_id,
        membershipId: existing.id,
        previousRole: existing.role,
        newRole: params.role,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformUserById(params.targetUserId);
    if (!updated) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    return { user: updated, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function removeUserMembershipWithAudit(params: {
  targetUserId: string;
  membershipId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{ user: PlatformUserDetail; auditLogId: string }> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const existingResult = await client.query<{
      id: string;
      business_id: string;
      role: BusinessRole;
    }>(
      `SELECT id, business_id, role
       FROM business_members
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [params.membershipId, params.targetUserId],
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND', 'Business membership not found.');
    }

    if (existing.role === 'owner') {
      const owners = await client.query<{ id: string }>(
        `SELECT id FROM business_members WHERE business_id = $1 AND role = 'owner' FOR UPDATE`,
        [existing.business_id],
      );
      if (owners.rows.length <= 1) {
        throw new HttpError(
          409,
          'LAST_BUSINESS_OWNER_FORBIDDEN',
          'Cannot remove the last owner of a business.',
        );
      }
    }

    await client.query(`DELETE FROM business_members WHERE id = $1`, [existing.id]);

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'membership.removed',
      targetType: 'user',
      targetId: params.targetUserId,
      reason: params.reason,
      metadata: {
        businessId: existing.business_id,
        membershipId: existing.id,
        removedRole: existing.role,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformUserById(params.targetUserId);
    if (!updated) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    return { user: updated, auditLogId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface AssistantSummaryRow {
  id: string;
  business_id: string;
  business_name: string;
  business_status: TenantStatus;
  location_id: string | null;
  location_name: string | null;
  display_name: string;
  published_version_number: number | null;
  draft_version_number: number | null;
  total_versions: number;
  active_widget_count: number;
  disabled_widget_count: number;
  conversation_count: number;
  assistant_response_count: number;
  abstained_count: number;
  tool_failure_count: number;
  latency_p95_ms: string | number | null;
  last_activity_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function roundOrNull(value: unknown): number | null {
  const parsed = toNumberOrNull(value);
  return parsed === null ? null : Math.round(parsed);
}

function derivePublicAccessStatus(
  activeWidgetCount: number,
  disabledWidgetCount: number,
): PlatformAssistantPublicAccessStatus {
  if (activeWidgetCount > 0) return 'active';
  if (disabledWidgetCount > 0) return 'disabled';
  return 'none';
}

function deriveHealthStatus(params: {
  businessStatus: TenantStatus;
  publishedVersionNumber: number | null;
  assistantResponseCount: number;
  abstainedCount: number;
  toolFailureCount: number;
  latencyP95Ms: number | null;
}): PlatformAssistantHealthStatus {
  if (params.businessStatus === 'suspended') {
    return 'suspended';
  }
  if (params.publishedVersionNumber === null) {
    return 'unpublished';
  }
  const highAbstainRate =
    params.assistantResponseCount > 0 &&
    params.abstainedCount / params.assistantResponseCount >= 0.5;
  const highLatency = params.latencyP95Ms !== null && params.latencyP95Ms > 5000;
  if (params.toolFailureCount > 0 || highAbstainRate || highLatency) {
    return 'degraded';
  }
  return 'healthy';
}

function mapAssistantSummary(row: AssistantSummaryRow): PlatformAssistantSummary {
  const publishState: PlatformAssistantPublishState =
    row.published_version_number !== null ? 'published' : 'draft_only';
  const publicAccessStatus = derivePublicAccessStatus(
    row.active_widget_count,
    row.disabled_widget_count,
  );
  const latencyP95Ms = roundOrNull(row.latency_p95_ms);
  const healthStatus = deriveHealthStatus({
    businessStatus: row.business_status,
    publishedVersionNumber: row.published_version_number,
    assistantResponseCount: row.assistant_response_count,
    abstainedCount: row.abstained_count,
    toolFailureCount: row.tool_failure_count,
    latencyP95Ms,
  });

  return {
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name,
    businessStatus: row.business_status,
    locationId: row.location_id,
    locationName: row.location_name,
    displayName: row.display_name,
    publishState,
    publishedVersionNumber: row.published_version_number,
    draftVersionNumber: row.draft_version_number,
    totalVersions: row.total_versions,
    publicAccessStatus,
    activeWidgetCount: row.active_widget_count,
    disabledWidgetCount: row.disabled_widget_count,
    healthStatus,
    conversationCount: row.conversation_count,
    assistantResponseCount: row.assistant_response_count,
    toolFailureCount: row.tool_failure_count,
    lastActivityAt: row.last_activity_at ? row.last_activity_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const ASSISTANT_SUMMARY_BASE_SQL = `
  FROM assistants a
  INNER JOIN businesses b ON b.id = a.business_id
  LEFT JOIN business_locations bl ON bl.id = a.location_id
  LEFT JOIN assistant_versions pv
    ON pv.assistant_id = a.id AND pv.status = 'published'
  LEFT JOIN assistant_versions dv
    ON dv.assistant_id = a.id AND dv.status = 'draft'
  LEFT JOIN LATERAL (
    SELECT av.display_name
    FROM assistant_versions av
    WHERE av.assistant_id = a.id
    ORDER BY
      CASE av.status
        WHEN 'published' THEN 0
        WHEN 'draft' THEN 1
        ELSE 2
      END,
      av.version_number DESC
    LIMIT 1
  ) latest_v ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*)::int AS conversation_count,
      MAX(COALESCE(c.last_message_at, c.created_at)) AS last_activity_at
    FROM conversations c
    WHERE c.business_id = a.business_id
      AND c.assistant_id = a.id
      AND c.deleted_at IS NULL
  ) conv_stats ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*)::int AS assistant_response_count,
      COUNT(*) FILTER (WHERE cm.metadata->>'aiStatus' = 'abstained')::int AS abstained_count,
      percentile_cont(0.95) WITHIN GROUP (
        ORDER BY
          CASE WHEN jsonb_typeof(cm.metadata->'latencyMs') = 'number'
                AND cm.metadata->>'mode' = 'gemini'
                AND cm.metadata->>'cacheLayer' IS NULL
               THEN (cm.metadata->>'latencyMs')::numeric END
      ) AS latency_p95_ms
    FROM conversation_messages cm
    INNER JOIN conversations c
      ON c.business_id = cm.business_id AND c.id = cm.conversation_id
    WHERE cm.business_id = a.business_id
      AND c.assistant_id = a.id
      AND c.deleted_at IS NULL
      AND cm.role = 'assistant'
  ) msg_stats ON TRUE
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS tool_failure_count
    FROM (
      SELECT
        CASE WHEN jsonb_typeof(cm.metadata->'toolExecutionsJson') = 'string'
              AND pg_input_is_valid(cm.metadata->>'toolExecutionsJson', 'jsonb')
             THEN (cm.metadata->>'toolExecutionsJson')::jsonb END AS executions
      FROM conversation_messages cm
      INNER JOIN conversations c
        ON c.business_id = cm.business_id AND c.id = cm.conversation_id
      WHERE cm.business_id = a.business_id
        AND c.assistant_id = a.id
        AND c.deleted_at IS NULL
        AND cm.role = 'assistant'
    ) parsed
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(parsed.executions) = 'array' THEN parsed.executions ELSE '[]'::jsonb END
    ) AS execution
    WHERE execution->>'status' IN ('rejected', 'failed')
  ) tool_stats ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*) FILTER (WHERE wi.status = 'active')::int AS active_widget_count,
      COUNT(*) FILTER (WHERE wi.status = 'disabled')::int AS disabled_widget_count
    FROM widget_installations wi
    WHERE wi.business_id = a.business_id AND wi.assistant_id = a.id
  ) widget_stats ON TRUE
`;

export async function listPlatformAssistants(params: {
  businessId?: string | undefined;
  publishState?: PlatformAssistantPublishState | undefined;
  publicAccessStatus?: PlatformAssistantPublicAccessStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ assistants: PlatformAssistantSummary[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.businessId) {
    values.push(params.businessId);
    conditions.push(`a.business_id = $${values.length}`);
  }

  if (params.publishState === 'published') {
    conditions.push(`pv.id IS NOT NULL`);
  } else if (params.publishState === 'draft_only') {
    conditions.push(`pv.id IS NULL`);
  }

  if (params.publicAccessStatus === 'active') {
    conditions.push(`COALESCE(widget_stats.active_widget_count, 0) > 0`);
  } else if (params.publicAccessStatus === 'disabled') {
    conditions.push(
      `COALESCE(widget_stats.active_widget_count, 0) = 0 AND COALESCE(widget_stats.disabled_widget_count, 0) > 0`,
    );
  } else if (params.publicAccessStatus === 'none') {
    conditions.push(
      `COALESCE(widget_stats.active_widget_count, 0) = 0 AND COALESCE(widget_stats.disabled_widget_count, 0) = 0`,
    );
  }

  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(
      `(COALESCE(latest_v.display_name, '') ILIKE $${values.length} OR b.name ILIKE $${values.length})`,
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     ${ASSISTANT_SUMMARY_BASE_SQL}
     ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<AssistantSummaryRow>(
    `SELECT
       a.id,
       a.business_id,
       b.name AS business_name,
       b.status AS business_status,
       a.location_id,
       bl.name AS location_name,
       COALESCE(latest_v.display_name, 'Unnamed Assistant') AS display_name,
       pv.version_number AS published_version_number,
       dv.version_number AS draft_version_number,
       (SELECT COUNT(*)::int FROM assistant_versions av_all WHERE av_all.assistant_id = a.id) AS total_versions,
       COALESCE(widget_stats.active_widget_count, 0)::int AS active_widget_count,
       COALESCE(widget_stats.disabled_widget_count, 0)::int AS disabled_widget_count,
       COALESCE(conv_stats.conversation_count, 0)::int AS conversation_count,
       COALESCE(msg_stats.assistant_response_count, 0)::int AS assistant_response_count,
       COALESCE(msg_stats.abstained_count, 0)::int AS abstained_count,
       COALESCE(tool_stats.tool_failure_count, 0)::int AS tool_failure_count,
       msg_stats.latency_p95_ms,
       conv_stats.last_activity_at,
       a.created_at,
       a.updated_at
     ${ASSISTANT_SUMMARY_BASE_SQL}
     ${whereClause}
     ORDER BY a.created_at DESC, a.id ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    assistants: result.rows.map(mapAssistantSummary),
    total: countResult.rows[0]?.total ?? 0,
  };
}

interface AssistantConfigRow {
  id: string;
  version_number: number;
  status: 'draft' | 'published';
  display_name: string;
  language: string;
  tone: string;
  temperature: number | null;
  max_output_tokens: number | null;
  max_context_messages: number | null;
  allowed_tools: string[];
  allowed_knowledge_scopes: string[];
  knowledge_location_scope: string;
  selected_knowledge_location_count: number;
  published_at: Date | null;
  updated_at: Date;
}

function mapConfigOverview(row: AssistantConfigRow): PlatformAssistantConfigOverview {
  return {
    versionId: row.id,
    versionNumber: row.version_number,
    status: row.status,
    displayName: row.display_name,
    language: row.language,
    tone: row.tone,
    modelSettings: {
      temperature: toNumberOrNull(row.temperature),
      maxOutputTokens: toNumberOrNull(row.max_output_tokens),
      maxContextMessages: toNumberOrNull(row.max_context_messages),
    },
    allowedTools: row.allowed_tools,
    allowedKnowledgeScopes: row.allowed_knowledge_scopes,
    knowledgeLocationScope: row.knowledge_location_scope,
    selectedKnowledgeLocationCount: row.selected_knowledge_location_count,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function findPlatformAssistantById(
  assistantId: string,
): Promise<PlatformAssistantDetail | null> {
  const summaryResult = await postgresPool.query<AssistantSummaryRow>(
    `SELECT
       a.id,
       a.business_id,
       b.name AS business_name,
       b.status AS business_status,
       a.location_id,
       bl.name AS location_name,
       COALESCE(latest_v.display_name, 'Unnamed Assistant') AS display_name,
       pv.version_number AS published_version_number,
       dv.version_number AS draft_version_number,
       (SELECT COUNT(*)::int FROM assistant_versions av_all WHERE av_all.assistant_id = a.id) AS total_versions,
       COALESCE(widget_stats.active_widget_count, 0)::int AS active_widget_count,
       COALESCE(widget_stats.disabled_widget_count, 0)::int AS disabled_widget_count,
       COALESCE(conv_stats.conversation_count, 0)::int AS conversation_count,
       COALESCE(msg_stats.assistant_response_count, 0)::int AS assistant_response_count,
       COALESCE(msg_stats.abstained_count, 0)::int AS abstained_count,
       COALESCE(tool_stats.tool_failure_count, 0)::int AS tool_failure_count,
       msg_stats.latency_p95_ms,
       conv_stats.last_activity_at,
       a.created_at,
       a.updated_at
     ${ASSISTANT_SUMMARY_BASE_SQL}
     WHERE a.id = $1
     LIMIT 1`,
    [assistantId],
  );

  const summaryRow = summaryResult.rows[0];
  if (!summaryRow) {
    return null;
  }

  const summary = mapAssistantSummary(summaryRow);

  // Read-only structural configuration overview: explicitly omits system_instructions,
  // welcome_message, fallback_message, and description to protect tenant prompt data.
  const versionsResult = await postgresPool.query<AssistantConfigRow>(
    `SELECT
       av.id,
       av.version_number,
       av.status,
       av.display_name,
       av.language,
       av.tone,
       CASE WHEN jsonb_typeof(av.model_settings->'temperature') = 'number'
            THEN (av.model_settings->>'temperature')::double precision END AS temperature,
       CASE WHEN jsonb_typeof(av.model_settings->'maxOutputTokens') = 'number'
            THEN (av.model_settings->>'maxOutputTokens')::int END AS max_output_tokens,
       CASE WHEN jsonb_typeof(av.model_settings->'maxContextMessages') = 'number'
            THEN (av.model_settings->>'maxContextMessages')::int END AS max_context_messages,
       av.allowed_tools,
       av.allowed_knowledge_scopes,
       av.knowledge_location_scope,
       (SELECT COUNT(*)::int
        FROM assistant_version_knowledge_locations avkl
        WHERE avkl.assistant_version_id = av.id) AS selected_knowledge_location_count,
       av.published_at,
       av.updated_at
     FROM assistant_versions av
     WHERE av.assistant_id = $1
       AND av.status IN ('published', 'draft')`,
    [assistantId],
  );

  const publishedRow = versionsResult.rows.find((row) => row.status === 'published') ?? null;
  const draftRow = versionsResult.rows.find((row) => row.status === 'draft') ?? null;

  const usageResult = await postgresPool.query<{
    conversations_total: number;
    conversations_visitor: number;
    conversations_playground: number;
    handoffs_requested: number;
    ai_responses_total: number;
    ai_completed: number;
    ai_abstained: number;
    ai_grounded: number;
    exact_cache_hits: number;
    semantic_cache_hits: number;
    gemini_responses: number;
    mock_responses: number;
    input_tokens: string | number | null;
    output_tokens: string | number | null;
    total_tokens: string | number | null;
    latency_sample_size: number;
    latency_avg_ms: string | number | null;
    latency_p95_ms: string | number | null;
    tool_failures: number;
  }>(
    `WITH scoped_conversations AS (
       SELECT id, channel
       FROM conversations
       WHERE business_id = $1 AND assistant_id = $2 AND deleted_at IS NULL
     ),
     scoped_assistant_messages AS (
       SELECT cm.metadata
       FROM conversation_messages cm
       INNER JOIN scoped_conversations sc ON sc.id = cm.conversation_id
       WHERE cm.business_id = $1 AND cm.role = 'assistant'
     ),
     parsed_tools AS (
       SELECT
         CASE WHEN jsonb_typeof(metadata->'toolExecutionsJson') = 'string'
               AND pg_input_is_valid(metadata->>'toolExecutionsJson', 'jsonb')
              THEN (metadata->>'toolExecutionsJson')::jsonb END AS executions
       FROM scoped_assistant_messages
     )
     SELECT
       (SELECT COUNT(*)::int FROM scoped_conversations) AS conversations_total,
       (SELECT COUNT(*)::int FROM scoped_conversations WHERE channel = 'visitor') AS conversations_visitor,
       (SELECT COUNT(*)::int FROM scoped_conversations WHERE channel = 'playground') AS conversations_playground,
       (SELECT COUNT(*)::int
        FROM conversation_handoffs ch
        INNER JOIN scoped_conversations sc ON sc.id = ch.conversation_id
        WHERE ch.business_id = $1) AS handoffs_requested,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages) AS ai_responses_total,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->>'aiStatus' = 'completed') AS ai_completed,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->>'aiStatus' = 'abstained') AS ai_abstained,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->'grounded' = 'true'::jsonb) AS ai_grounded,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->>'cacheLayer' = 'exact') AS exact_cache_hits,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->>'cacheLayer' = 'semantic') AS semantic_cache_hits,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->>'mode' = 'gemini') AS gemini_responses,
       (SELECT COUNT(*)::int FROM scoped_assistant_messages WHERE metadata->>'mode' = 'mock') AS mock_responses,
       (SELECT COALESCE(SUM(CASE WHEN jsonb_typeof(metadata->'inputTokens') = 'number'
                                THEN (metadata->>'inputTokens')::numeric END), 0)
        FROM scoped_assistant_messages) AS input_tokens,
       (SELECT COALESCE(SUM(CASE WHEN jsonb_typeof(metadata->'outputTokens') = 'number'
                                THEN (metadata->>'outputTokens')::numeric END), 0)
        FROM scoped_assistant_messages) AS output_tokens,
       (SELECT COALESCE(SUM(CASE WHEN jsonb_typeof(metadata->'totalTokens') = 'number'
                                THEN (metadata->>'totalTokens')::numeric END), 0)
        FROM scoped_assistant_messages) AS total_tokens,
       (SELECT COUNT(
          CASE WHEN jsonb_typeof(metadata->'latencyMs') = 'number'
                AND metadata->>'mode' = 'gemini'
                AND metadata->>'cacheLayer' IS NULL
               THEN 1 END
        )::int FROM scoped_assistant_messages) AS latency_sample_size,
       (SELECT AVG(
          CASE WHEN jsonb_typeof(metadata->'latencyMs') = 'number'
                AND metadata->>'mode' = 'gemini'
                AND metadata->>'cacheLayer' IS NULL
               THEN (metadata->>'latencyMs')::numeric END
        ) FROM scoped_assistant_messages) AS latency_avg_ms,
       (SELECT percentile_cont(0.95) WITHIN GROUP (
          ORDER BY
            CASE WHEN jsonb_typeof(metadata->'latencyMs') = 'number'
                  AND metadata->>'mode' = 'gemini'
                  AND metadata->>'cacheLayer' IS NULL
                 THEN (metadata->>'latencyMs')::numeric END
        ) FROM scoped_assistant_messages) AS latency_p95_ms,
       (SELECT COUNT(*)::int
        FROM parsed_tools
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(executions) = 'array' THEN executions ELSE '[]'::jsonb END
        ) AS execution
        WHERE execution->>'status' IN ('rejected', 'failed')) AS tool_failures`,
    [summary.businessId, assistantId],
  );

  const uRow = usageResult.rows[0];
  const usage: PlatformAssistantUsageStats = {
    conversationsTotal: uRow?.conversations_total ?? 0,
    conversationsVisitor: uRow?.conversations_visitor ?? 0,
    conversationsPlayground: uRow?.conversations_playground ?? 0,
    handoffsRequested: uRow?.handoffs_requested ?? 0,
    aiResponsesTotal: uRow?.ai_responses_total ?? 0,
    aiCompleted: uRow?.ai_completed ?? 0,
    aiAbstained: uRow?.ai_abstained ?? 0,
    aiGrounded: uRow?.ai_grounded ?? 0,
    exactCacheHits: uRow?.exact_cache_hits ?? 0,
    semanticCacheHits: uRow?.semantic_cache_hits ?? 0,
    geminiResponses: uRow?.gemini_responses ?? 0,
    mockResponses: uRow?.mock_responses ?? 0,
    inputTokens: toNumberOrNull(uRow?.input_tokens) ?? 0,
    outputTokens: toNumberOrNull(uRow?.output_tokens) ?? 0,
    totalTokens: toNumberOrNull(uRow?.total_tokens) ?? 0,
    latencySampleSize: uRow?.latency_sample_size ?? 0,
    latencyAvgMs: roundOrNull(uRow?.latency_avg_ms),
    latencyP95Ms: roundOrNull(uRow?.latency_p95_ms),
    toolFailures: uRow?.tool_failures ?? 0,
  };

  const widgetsResult = await postgresPool.query<{
    id: string;
    name: string;
    status: 'active' | 'disabled';
    allowed_origin_count: number;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       id,
       name,
       status,
       COALESCE(cardinality(allowed_origins), 0)::int AS allowed_origin_count,
       created_at,
       updated_at
     FROM widget_installations
     WHERE business_id = $1 AND assistant_id = $2
     ORDER BY created_at DESC, id ASC`,
    [summary.businessId, assistantId],
  );

  const widgetInstallations: PlatformAssistantWidgetInstallation[] = widgetsResult.rows.map(
    (row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      allowedOriginCount: row.allowed_origin_count,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }),
  );

  return {
    ...summary,
    publishedConfig: publishedRow ? mapConfigOverview(publishedRow) : null,
    draftConfig: draftRow ? mapConfigOverview(draftRow) : null,
    usage,
    widgetInstallations,
  };
}

export async function transitionAssistantPublicAccessWithAudit(params: {
  assistantId: string;
  targetStatus: 'active' | 'disabled';
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{
  assistant: PlatformAssistantDetail;
  updatedInstallationCount: number;
  revokedVisitorSessionCount: number;
  auditLogId: string;
}> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const assistantCheck = await client.query<{ id: string; business_id: string }>(
      `SELECT id, business_id FROM assistants WHERE id = $1 FOR UPDATE`,
      [params.assistantId],
    );
    const assistantRow = assistantCheck.rows[0];
    if (!assistantRow) {
      throw new HttpError(404, 'ASSISTANT_NOT_FOUND', 'Assistant not found.');
    }

    const widgetRows = await client.query<{ id: string; status: 'active' | 'disabled' }>(
      `SELECT id, status
       FROM widget_installations
       WHERE business_id = $1 AND assistant_id = $2
       FOR UPDATE`,
      [assistantRow.business_id, params.assistantId],
    );

    if (widgetRows.rows.length === 0) {
      throw new HttpError(
        409,
        'NO_WIDGET_INSTALLATIONS',
        'Assistant has no widget installations for public access control.',
      );
    }

    const fromStatus = params.targetStatus === 'disabled' ? 'active' : 'disabled';
    const matchingIds = widgetRows.rows
      .filter((row) => row.status === fromStatus)
      .map((row) => row.id);

    if (matchingIds.length === 0) {
      if (params.targetStatus === 'disabled') {
        throw new HttpError(
          409,
          'PUBLIC_ACCESS_ALREADY_DISABLED',
          'Assistant public widget access is already disabled.',
        );
      }
      throw new HttpError(
        409,
        'PUBLIC_ACCESS_ALREADY_ACTIVE',
        'Assistant public widget access is already active.',
      );
    }

    await client.query(
      `UPDATE widget_installations
       SET status = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = ANY($1::uuid[])`,
      [matchingIds, params.targetStatus],
    );

    let revokedVisitorSessionCount = 0;
    if (params.targetStatus === 'disabled') {
      const revokedSessions = await client.query<{ id: string }>(
        `UPDATE visitor_sessions
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE business_id = $1
           AND installation_id = ANY($2::uuid[])
           AND revoked_at IS NULL
           AND expires_at > CURRENT_TIMESTAMP
         RETURNING id`,
        [assistantRow.business_id, matchingIds],
      );
      revokedVisitorSessionCount = revokedSessions.rowCount ?? revokedSessions.rows.length;
    }

    const action =
      params.targetStatus === 'disabled'
        ? 'assistant.public_access_disabled'
        : 'assistant.public_access_enabled';

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action,
      targetType: 'assistant',
      targetId: params.assistantId,
      reason: params.reason,
      metadata: {
        businessId: assistantRow.business_id,
        updatedInstallationCount: matchingIds.length,
        revokedVisitorSessionCount,
        newPublicAccessStatus: params.targetStatus,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformAssistantById(params.assistantId);
    if (!updated) {
      throw new HttpError(404, 'ASSISTANT_NOT_FOUND', 'Assistant not found.');
    }

    return {
      assistant: updated,
      updatedInstallationCount: matchingIds.length,
      revokedVisitorSessionCount,
      auditLogId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface KnowledgeBaseSummaryRow {
  business_id: string;
  business_name: string;
  business_status: TenantStatus;
  total_documents: number;
  ready_documents: number;
  processing_documents: number;
  failed_documents: number;
  total_chunks: number;
  active_bytes: string | number;
  total_version_bytes: string | number;
  failed_ingestion_jobs: number;
  pending_ingestion_jobs: number;
  failed_cleanup_jobs: number;
  pending_cleanup_jobs: number;
  qdrant_collections: string[];
  knowledge_epoch: string | number;
  last_indexed_at: Date | null;
  last_document_updated_at: Date | null;
}

function deriveKnowledgeBaseHealthStatus(row: {
  business_status: TenantStatus;
  total_documents: number;
  failed_documents: number;
  failed_ingestion_jobs: number;
  failed_cleanup_jobs: number;
}): PlatformKnowledgeBaseHealthStatus {
  if (row.business_status === 'suspended') {
    return 'suspended';
  }
  if (row.failed_documents > 0 || row.failed_ingestion_jobs > 0 || row.failed_cleanup_jobs > 0) {
    return 'degraded';
  }
  if (row.total_documents === 0) {
    return 'empty';
  }
  return 'healthy';
}

function mapKnowledgeBaseSummary(row: KnowledgeBaseSummaryRow): PlatformKnowledgeBaseSummary {
  return {
    businessId: row.business_id,
    businessName: row.business_name,
    businessStatus: row.business_status,
    healthStatus: deriveKnowledgeBaseHealthStatus(row),
    totalDocuments: row.total_documents,
    readyDocuments: row.ready_documents,
    processingDocuments: row.processing_documents,
    failedDocuments: row.failed_documents,
    totalChunks: row.total_chunks,
    activeBytes: Number(row.active_bytes ?? 0),
    totalVersionBytes: Number(row.total_version_bytes ?? 0),
    failedIngestionJobs: row.failed_ingestion_jobs,
    pendingIngestionJobs: row.pending_ingestion_jobs,
    failedCleanupJobs: row.failed_cleanup_jobs,
    pendingCleanupJobs: row.pending_cleanup_jobs,
    qdrantCollections: row.qdrant_collections ?? [],
    knowledgeEpoch: Number(row.knowledge_epoch ?? 1),
    lastIndexedAt: row.last_indexed_at ? row.last_indexed_at.toISOString() : null,
    lastDocumentUpdatedAt: row.last_document_updated_at
      ? row.last_document_updated_at.toISOString()
      : null,
  };
}

const KNOWLEDGE_BASE_SUMMARY_CTE = `
  kb_stats AS (
    SELECT
      b.id AS business_id,
      b.name AS business_name,
      b.status AS business_status,
      COALESCE(doc_agg.total_documents, 0)::int AS total_documents,
      COALESCE(doc_agg.ready_documents, 0)::int AS ready_documents,
      COALESCE(doc_agg.processing_documents, 0)::int AS processing_documents,
      COALESCE(doc_agg.failed_documents, 0)::int AS failed_documents,
      COALESCE(doc_agg.public_documents, 0)::int AS public_documents,
      COALESCE(doc_agg.staff_only_documents, 0)::int AS staff_only_documents,
      doc_agg.last_document_updated_at,
      COALESCE(ver_agg.total_chunks, 0)::int AS total_chunks,
      COALESCE(ver_agg.active_bytes, 0)::bigint AS active_bytes,
      COALESCE(ver_agg.total_version_bytes, 0)::bigint AS total_version_bytes,
      COALESCE(ver_agg.qdrant_collections, '{}'::text[]) AS qdrant_collections,
      ver_agg.last_indexed_at,
      COALESCE(ing_agg.failed_ingestion_jobs, 0)::int AS failed_ingestion_jobs,
      COALESCE(ing_agg.pending_ingestion_jobs, 0)::int AS pending_ingestion_jobs,
      COALESCE(cln_agg.failed_cleanup_jobs, 0)::int AS failed_cleanup_jobs,
      COALESCE(cln_agg.pending_cleanup_jobs, 0)::int AS pending_cleanup_jobs,
      COALESCE(bkv.knowledge_epoch, 1)::bigint AS knowledge_epoch,
      bkv.last_invalidated_at,
      bkv.last_reason AS last_invalidated_reason
    FROM businesses b
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*)::int AS total_documents,
        COUNT(*) FILTER (WHERE d.status = 'ready')::int AS ready_documents,
        COUNT(*) FILTER (WHERE d.status IN ('uploaded', 'processing'))::int AS processing_documents,
        COUNT(*) FILTER (WHERE d.status = 'failed')::int AS failed_documents,
        COUNT(*) FILTER (WHERE d.visibility = 'public')::int AS public_documents,
        COUNT(*) FILTER (WHERE d.visibility = 'staff_only')::int AS staff_only_documents,
        MAX(d.updated_at) AS last_document_updated_at
      FROM documents d
      WHERE d.business_id = b.id AND d.deleted_at IS NULL
    ) doc_agg ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(SUM(CASE WHEN dv.status = 'ready' THEN dv.chunk_count ELSE 0 END), 0)::int AS total_chunks,
        COALESCE(SUM(CASE WHEN dv.status = 'ready' THEN dv.byte_size ELSE 0 END), 0)::bigint AS active_bytes,
        COALESCE(SUM(CASE WHEN dv.status <> 'deleted' THEN dv.byte_size ELSE 0 END), 0)::bigint AS total_version_bytes,
        ARRAY(
          SELECT DISTINCT dv2.qdrant_collection
          FROM document_versions dv2
          WHERE dv2.business_id = b.id
            AND dv2.status = 'ready'
            AND dv2.qdrant_collection IS NOT NULL
          ORDER BY dv2.qdrant_collection ASC
        ) AS qdrant_collections,
        MAX(dv.indexed_at) AS last_indexed_at
      FROM document_versions dv
      INNER JOIN documents d ON d.business_id = dv.business_id AND d.id = dv.document_id
      WHERE dv.business_id = b.id AND d.deleted_at IS NULL
    ) ver_agg ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) FILTER (WHERE j.status = 'failed')::int AS failed_ingestion_jobs,
        COUNT(*) FILTER (WHERE j.status IN ('queued', 'leased'))::int AS pending_ingestion_jobs
      FROM document_ingestion_jobs j
      WHERE j.business_id = b.id
    ) ing_agg ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) FILTER (WHERE vc.status = 'failed')::int AS failed_cleanup_jobs,
        COUNT(*) FILTER (WHERE vc.status IN ('queued', 'leased'))::int AS pending_cleanup_jobs
      FROM vector_cleanup_jobs vc
      WHERE vc.business_id = b.id
    ) cln_agg ON TRUE
    LEFT JOIN business_knowledge_versions bkv ON bkv.business_id = b.id
  )
`;

export async function listPlatformKnowledgeBases(params: {
  status?: TenantStatus | undefined;
  healthStatus?: PlatformKnowledgeBaseHealthStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ knowledgeBases: PlatformKnowledgeBaseSummary[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.status) {
    values.push(params.status);
    conditions.push(`kb.business_status = $${values.length}`);
  }

  if (params.healthStatus === 'suspended') {
    conditions.push(`kb.business_status = 'suspended'`);
  } else if (params.healthStatus === 'degraded') {
    conditions.push(
      `kb.business_status <> 'suspended' AND (kb.failed_documents > 0 OR kb.failed_ingestion_jobs > 0 OR kb.failed_cleanup_jobs > 0)`,
    );
  } else if (params.healthStatus === 'empty') {
    conditions.push(
      `kb.business_status <> 'suspended' AND kb.failed_documents = 0 AND kb.failed_ingestion_jobs = 0 AND kb.failed_cleanup_jobs = 0 AND kb.total_documents = 0`,
    );
  } else if (params.healthStatus === 'healthy') {
    conditions.push(
      `kb.business_status <> 'suspended' AND kb.failed_documents = 0 AND kb.failed_ingestion_jobs = 0 AND kb.failed_cleanup_jobs = 0 AND kb.total_documents > 0`,
    );
  }

  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(`kb.business_name ILIKE $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await postgresPool.query<{ total: number }>(
    `WITH ${KNOWLEDGE_BASE_SUMMARY_CTE}
     SELECT COUNT(*)::int AS total
     FROM kb_stats kb
     ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<KnowledgeBaseSummaryRow>(
    `WITH ${KNOWLEDGE_BASE_SUMMARY_CTE}
     SELECT
       kb.business_id,
       kb.business_name,
       kb.business_status,
       kb.total_documents,
       kb.ready_documents,
       kb.processing_documents,
       kb.failed_documents,
       kb.total_chunks,
       kb.active_bytes,
       kb.total_version_bytes,
       kb.failed_ingestion_jobs,
       kb.pending_ingestion_jobs,
       kb.failed_cleanup_jobs,
       kb.pending_cleanup_jobs,
       kb.qdrant_collections,
       kb.knowledge_epoch,
       kb.last_indexed_at,
       kb.last_document_updated_at
     FROM kb_stats kb
     ${whereClause}
     ORDER BY kb.failed_documents DESC, kb.total_documents DESC, kb.business_name ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    knowledgeBases: result.rows.map(mapKnowledgeBaseSummary),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function queryPlatformQdrantCollectionHealth(): Promise<{
  collections: PlatformQdrantCollectionHealth[];
  failedCleanupJobsTotal: number;
  pendingCleanupJobsTotal: number;
}> {
  const collectionsResult = await postgresPool.query<{
    name: string;
    indexed_version_count: number;
    total_chunks: number;
    embedding_model: string | null;
    embedding_dimensions: number | null;
    last_indexed_at: Date | null;
  }>(
    `SELECT
       dv.qdrant_collection AS name,
       COUNT(*)::int AS indexed_version_count,
       COALESCE(SUM(dv.chunk_count), 0)::int AS total_chunks,
       MAX(dv.embedding_model) AS embedding_model,
       MAX(dv.embedding_dimensions)::int AS embedding_dimensions,
       MAX(dv.indexed_at) AS last_indexed_at
     FROM document_versions dv
     INNER JOIN documents d ON d.business_id = dv.business_id AND d.id = dv.document_id
     WHERE d.deleted_at IS NULL
       AND dv.status = 'ready'
       AND dv.qdrant_collection IS NOT NULL
     GROUP BY dv.qdrant_collection
     ORDER BY dv.qdrant_collection ASC`,
  );

  const cleanupTotals = await postgresPool.query<{
    failed_total: number;
    pending_total: number;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_total,
       COUNT(*) FILTER (WHERE status IN ('queued', 'leased'))::int AS pending_total
     FROM vector_cleanup_jobs`,
  );

  return {
    collections: collectionsResult.rows.map((row) => ({
      name: row.name,
      indexedVersionCount: row.indexed_version_count,
      totalChunks: row.total_chunks,
      embeddingModel: row.embedding_model,
      embeddingDimensions: row.embedding_dimensions,
      lastIndexedAt: row.last_indexed_at ? row.last_indexed_at.toISOString() : null,
    })),
    failedCleanupJobsTotal: cleanupTotals.rows[0]?.failed_total ?? 0,
    pendingCleanupJobsTotal: cleanupTotals.rows[0]?.pending_total ?? 0,
  };
}

export async function findPlatformKnowledgeBaseDetail(params: {
  businessId: string;
  documentStatus?: PlatformKnowledgeDocumentStatus | undefined;
  visibility?: PlatformKnowledgeDocumentVisibility | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{
  knowledgeBase: PlatformKnowledgeBaseDetail;
  documents: PlatformKnowledgeBaseDocument[];
  total: number;
} | null> {
  const summaryRes = await postgresPool.query<
    KnowledgeBaseSummaryRow & {
      public_documents: number;
      staff_only_documents: number;
      last_invalidated_at: Date | null;
      last_invalidated_reason: string | null;
    }
  >(
    `WITH ${KNOWLEDGE_BASE_SUMMARY_CTE}
     SELECT
       kb.business_id,
       kb.business_name,
       kb.business_status,
       kb.total_documents,
       kb.ready_documents,
       kb.processing_documents,
       kb.failed_documents,
       kb.public_documents,
       kb.staff_only_documents,
       kb.total_chunks,
       kb.active_bytes,
       kb.total_version_bytes,
       kb.failed_ingestion_jobs,
       kb.pending_ingestion_jobs,
       kb.failed_cleanup_jobs,
       kb.pending_cleanup_jobs,
       kb.qdrant_collections,
       kb.knowledge_epoch,
       kb.last_invalidated_at,
       kb.last_invalidated_reason,
       kb.last_indexed_at,
       kb.last_document_updated_at
     FROM kb_stats kb
     WHERE kb.business_id = $1
     LIMIT 1`,
    [params.businessId],
  );

  const summaryRow = summaryRes.rows[0];
  if (!summaryRow) {
    return null;
  }

  const failuresRes = await postgresPool.query<{
    id: string;
    job_kind: 'ingestion' | 'vector_cleanup';
    document_id: string;
    document_title: string;
    document_version_id: string | null;
    status: string;
    attempt_count: number;
    max_attempts: number;
    last_error: string | null;
    updated_at: Date;
  }>(
    `SELECT * FROM (
       SELECT
         j.id,
         'ingestion'::text AS job_kind,
         j.document_id,
         d.title AS document_title,
         j.document_version_id,
         j.status,
         j.attempt_count,
         j.max_attempts,
         j.last_error,
         j.updated_at
       FROM document_ingestion_jobs j
       INNER JOIN documents d ON d.business_id = j.business_id AND d.id = j.document_id
       WHERE j.business_id = $1 AND j.status = 'failed' AND d.deleted_at IS NULL
       UNION ALL
       SELECT
         vc.id,
         'vector_cleanup'::text AS job_kind,
         vc.document_id,
         d.title AS document_title,
         vc.document_version_id,
         vc.status,
         vc.attempt_count,
         vc.max_attempts,
         vc.last_error,
         vc.updated_at
       FROM vector_cleanup_jobs vc
       INNER JOIN documents d ON d.business_id = vc.business_id AND d.id = vc.document_id
       WHERE vc.business_id = $1 AND vc.status = 'failed'
     ) failures
     ORDER BY updated_at DESC
     LIMIT 20`,
    [params.businessId],
  );

  const recentFailures: PlatformKnowledgeBaseFailure[] = failuresRes.rows.map((row) => ({
    id: row.id,
    jobKind: row.job_kind,
    documentId: row.document_id,
    documentTitle: row.document_title,
    documentVersionId: row.document_version_id,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
    updatedAt: row.updated_at.toISOString(),
  }));

  const docConditions: string[] = [`d.business_id = $1`, `d.deleted_at IS NULL`];
  const docValues: unknown[] = [params.businessId];

  if (params.documentStatus) {
    docValues.push(params.documentStatus);
    docConditions.push(`d.status = $${docValues.length}`);
  }

  if (params.visibility) {
    docValues.push(params.visibility);
    docConditions.push(`d.visibility = $${docValues.length}`);
  }

  if (params.search) {
    docValues.push(`%${params.search}%`);
    docConditions.push(
      `(d.title ILIKE $${docValues.length} OR COALESCE(lv.source_filename, '') ILIKE $${docValues.length})`,
    );
  }

  const docWhere = `WHERE ${docConditions.join(' AND ')}`;

  // Explicitly select only document metadata and indexing metrics; never select
  // document_versions.content_text, content_sha256, or document_chunks.chunk_text.
  const docCountRes = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM documents d
     LEFT JOIN LATERAL (
       SELECT dv.source_filename
       FROM document_versions dv
       WHERE dv.business_id = d.business_id AND dv.document_id = d.id
       ORDER BY dv.version_number DESC
       LIMIT 1
     ) lv ON TRUE
     ${docWhere}`,
    docValues,
  );

  const docListValues = [...docValues, params.limit, params.offset];
  const limitParam = `$${docValues.length + 1}`;
  const offsetParam = `$${docValues.length + 2}`;

  const docsRes = await postgresPool.query<{
    id: string;
    business_id: string;
    title: string;
    visibility: PlatformKnowledgeDocumentVisibility;
    status: PlatformKnowledgeDocumentStatus;
    location_id: string | null;
    location_name: string | null;
    current_version_number: number;
    active_version_id: string | null;
    latest_version_id: string | null;
    latest_version_status: string | null;
    source_filename: string | null;
    mime_type: string | null;
    byte_size: number;
    char_count: number;
    chunk_count: number;
    qdrant_collection: string | null;
    embedding_model: string | null;
    embedding_dimensions: number | null;
    indexed_at: Date | null;
    failure_reason: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       d.id,
       d.business_id,
       d.title,
       d.visibility,
       d.status,
       d.location_id,
       bl.name AS location_name,
       d.current_version_number,
       d.active_version_id,
       lv.id AS latest_version_id,
       lv.status AS latest_version_status,
       lv.source_filename,
       lv.mime_type,
       COALESCE(lv.byte_size, 0)::int AS byte_size,
       COALESCE(lv.char_count, 0)::int AS char_count,
       COALESCE(lv.chunk_count, 0)::int AS chunk_count,
       lv.qdrant_collection,
       lv.embedding_model,
       lv.embedding_dimensions,
       lv.indexed_at,
       lv.failure_reason,
       d.created_at,
       d.updated_at
     FROM documents d
     LEFT JOIN business_locations bl ON bl.id = d.location_id
     LEFT JOIN LATERAL (
       SELECT
         dv.id,
         dv.status,
         dv.source_filename,
         dv.mime_type,
         dv.byte_size,
         dv.char_count,
         dv.chunk_count,
         dv.qdrant_collection,
         dv.embedding_model,
         dv.embedding_dimensions,
         dv.indexed_at,
         dv.failure_reason
       FROM document_versions dv
       WHERE dv.business_id = d.business_id AND dv.document_id = d.id
       ORDER BY dv.version_number DESC
       LIMIT 1
     ) lv ON TRUE
     ${docWhere}
     ORDER BY d.updated_at DESC, d.id ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    docListValues,
  );

  const documents: PlatformKnowledgeBaseDocument[] = docsRes.rows.map((row) => ({
    id: row.id,
    businessId: row.business_id,
    title: row.title,
    visibility: row.visibility,
    status: row.status,
    locationId: row.location_id,
    locationName: row.location_name,
    currentVersionNumber: row.current_version_number,
    activeVersionId: row.active_version_id,
    latestVersionId: row.latest_version_id,
    latestVersionStatus: row.latest_version_status,
    sourceFilename: row.source_filename,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    charCount: row.char_count,
    chunkCount: row.chunk_count,
    qdrantCollection: row.qdrant_collection,
    embeddingModel: row.embedding_model,
    embeddingDimensions: row.embedding_dimensions,
    indexedAt: row.indexed_at ? row.indexed_at.toISOString() : null,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }));

  return {
    knowledgeBase: {
      ...mapKnowledgeBaseSummary(summaryRow),
      publicDocuments: summaryRow.public_documents,
      staffOnlyDocuments: summaryRow.staff_only_documents,
      lastInvalidatedAt: summaryRow.last_invalidated_at
        ? summaryRow.last_invalidated_at.toISOString()
        : null,
      lastInvalidatedReason: summaryRow.last_invalidated_reason,
      recentFailures,
    },
    documents,
    total: docCountRes.rows[0]?.total ?? 0,
  };
}

export async function retryPlatformDocumentVersionWithAudit(params: {
  documentId: string;
  versionId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{
  businessId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentStatus: string;
  versionStatus: string;
  auditLogId: string;
}> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const docRes = await client.query<{
      id: string;
      business_id: string;
      status: string;
      active_version_id: string | null;
      deleted_at: Date | null;
    }>(
      `SELECT id, business_id, status, active_version_id, deleted_at
       FROM documents
       WHERE id = $1
       FOR UPDATE`,
      [params.documentId],
    );

    const doc = docRes.rows[0];
    if (!doc || doc.deleted_at !== null || doc.status === 'deleted') {
      throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
    }

    const verRes = await client.query<{
      id: string;
      version_number: number;
      status: string;
    }>(
      `SELECT id, version_number, status
       FROM document_versions
       WHERE business_id = $1 AND document_id = $2 AND id = $3
       FOR UPDATE`,
      [doc.business_id, doc.id, params.versionId],
    );

    const version = verRes.rows[0];
    if (!version) {
      throw new HttpError(404, 'DOCUMENT_VERSION_NOT_FOUND', 'Document version not found.');
    }

    if (version.status !== 'failed') {
      throw new HttpError(
        409,
        'INVALID_DOCUMENT_STATE',
        'Only failed document versions can be retried.',
      );
    }

    const pendingCheck = await client.query<{ id: string }>(
      `SELECT id
       FROM document_versions
       WHERE business_id = $1
         AND document_id = $2
         AND id <> $3
         AND status IN ('uploaded', 'processing')
       LIMIT 1`,
      [doc.business_id, doc.id, version.id],
    );

    if (pendingCheck.rows.length > 0) {
      throw new HttpError(
        409,
        'INVALID_DOCUMENT_STATE',
        'Another document version is already pending or processing.',
      );
    }

    await client.query(
      `UPDATE document_versions
       SET status = 'uploaded',
           failure_reason = NULL,
           indexed_at = NULL
       WHERE business_id = $1 AND document_id = $2 AND id = $3`,
      [doc.business_id, doc.id, version.id],
    );

    const nextDocStatus = doc.active_version_id ? 'ready' : 'uploaded';
    await client.query(
      `UPDATE documents
       SET status = $3
       WHERE business_id = $1 AND id = $2`,
      [doc.business_id, doc.id, nextDocStatus],
    );

    const job = await enqueueIngestionJob(client, doc.business_id, doc.id, version.id);

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'knowledge_base.document_retry_queued',
      targetType: 'document',
      targetId: doc.id,
      reason: params.reason,
      metadata: {
        businessId: doc.business_id,
        versionId: version.id,
        versionNumber: version.version_number,
        ingestionJobId: job.id,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    return {
      businessId: doc.business_id,
      documentId: doc.id,
      versionId: version.id,
      versionNumber: version.version_number,
      documentStatus: nextDocStatus,
      versionStatus: 'uploaded',
      auditLogId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function invalidatePlatformKnowledgeCacheWithAudit(params: {
  businessId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{
  businessId: string;
  knowledgeEpoch: number;
  lastInvalidatedAt: string | null;
  auditLogId: string;
}> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const bizCheck = await client.query<{ id: string }>(
      `SELECT id FROM businesses WHERE id = $1 FOR UPDATE`,
      [params.businessId],
    );
    if (!bizCheck.rows[0]) {
      throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
    }

    const epochRecord = await bumpKnowledgeEpoch(
      client,
      params.businessId,
      'platform_admin_invalidation',
    );

    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action: 'knowledge_base.cache_invalidated',
      targetType: 'business',
      targetId: params.businessId,
      reason: params.reason,
      metadata: {
        knowledgeEpoch: epochRecord.knowledgeEpoch,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    return {
      businessId: params.businessId,
      knowledgeEpoch: epochRecord.knowledgeEpoch,
      lastInvalidatedAt: epochRecord.lastInvalidatedAt
        ? epochRecord.lastInvalidatedAt.toISOString()
        : null,
      auditLogId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface WidgetSummaryRow {
  id: string;
  business_id: string;
  business_name: string;
  business_status: TenantStatus;
  assistant_id: string;
  assistant_display_name: string;
  assistant_published: boolean;
  assistant_allows_public_scope: boolean;
  name: string;
  template: string;
  status: PlatformWidgetStatus;
  allowed_origins: string[];
  active_sessions_count: number;
  total_sessions_count: number;
  total_conversations_count: number;
  total_turns_count: number;
  last_session_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function deriveWidgetHealthStatus(row: {
  business_status: TenantStatus;
  status: PlatformWidgetStatus;
  assistant_published: boolean;
  assistant_allows_public_scope: boolean;
  allowed_origins: string[];
}): PlatformWidgetHealthStatus {
  if (row.business_status === 'suspended') {
    return 'suspended';
  }
  if (row.status === 'disabled') {
    return 'disabled';
  }
  if (
    !row.assistant_published ||
    !row.assistant_allows_public_scope ||
    (row.allowed_origins?.length ?? 0) === 0
  ) {
    return 'misconfigured';
  }
  return 'healthy';
}

function mapWidgetSummary(row: WidgetSummaryRow): PlatformWidgetSummary {
  return {
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name,
    businessStatus: row.business_status,
    assistantId: row.assistant_id,
    assistantDisplayName: row.assistant_display_name,
    assistantPublished: row.assistant_published,
    assistantAllowsPublicScope: row.assistant_allows_public_scope,
    name: row.name,
    template: row.template,
    status: row.status,
    healthStatus: deriveWidgetHealthStatus(row),
    allowedOriginsCount: row.allowed_origins?.length ?? 0,
    activeSessionsCount: row.active_sessions_count,
    totalSessionsCount: row.total_sessions_count,
    totalConversationsCount: row.total_conversations_count,
    totalTurnsCount: row.total_turns_count,
    lastSessionAt: row.last_session_at ? row.last_session_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const WIDGET_SUMMARY_CTE = `
  widget_stats AS (
    SELECT
      wi.id,
      wi.business_id,
      b.name AS business_name,
      b.status AS business_status,
      wi.assistant_id,
      COALESCE(latest_av.display_name, 'Unnamed Assistant') AS assistant_display_name,
      (pub_av.id IS NOT NULL) AS assistant_published,
      COALESCE('public' = ANY(pub_av.allowed_knowledge_scopes), false) AS assistant_allows_public_scope,
      wi.name,
      COALESCE(to_jsonb(wi)->>'template', 'system') AS template,
      wi.status,
      wi.allowed_origins,
      COALESCE(sess.active_sessions_count, 0)::int AS active_sessions_count,
      COALESCE(sess.total_sessions_count, 0)::int AS total_sessions_count,
      COALESCE(sess.total_conversations_count, 0)::int AS total_conversations_count,
      COALESCE(sess.total_turns_count, 0)::int AS total_turns_count,
      sess.last_session_at,
      wi.created_at,
      wi.updated_at
    FROM widget_installations wi
    INNER JOIN businesses b ON b.id = wi.business_id
    LEFT JOIN assistant_versions pub_av
      ON pub_av.business_id = wi.business_id
     AND pub_av.assistant_id = wi.assistant_id
     AND pub_av.status = 'published'
    LEFT JOIN LATERAL (
      SELECT av.display_name
      FROM assistant_versions av
      WHERE av.business_id = wi.business_id AND av.assistant_id = wi.assistant_id
      ORDER BY
        CASE av.status
          WHEN 'published' THEN 0
          WHEN 'draft' THEN 1
          ELSE 2
        END,
        av.version_number DESC
      LIMIT 1
    ) latest_av ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) FILTER (
          WHERE vs.revoked_at IS NULL AND vs.expires_at > CURRENT_TIMESTAMP
        )::int AS active_sessions_count,
        COUNT(*)::int AS total_sessions_count,
        COALESCE(SUM(vs.conversation_count), 0)::int AS total_conversations_count,
        COALESCE(SUM(vs.turn_count), 0)::int AS total_turns_count,
        MAX(vs.created_at) AS last_session_at
      FROM visitor_sessions vs
      WHERE vs.business_id = wi.business_id AND vs.installation_id = wi.id
    ) sess ON TRUE
  )
`;

export async function listPlatformWidgets(params: {
  businessId?: string | undefined;
  status?: PlatformWidgetStatus | undefined;
  healthStatus?: PlatformWidgetHealthStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}): Promise<{ widgets: PlatformWidgetSummary[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.businessId) {
    values.push(params.businessId);
    conditions.push(`ws.business_id = $${values.length}`);
  }

  if (params.status) {
    values.push(params.status);
    conditions.push(`ws.status = $${values.length}`);
  }

  if (params.healthStatus === 'suspended') {
    conditions.push(`ws.business_status = 'suspended'`);
  } else if (params.healthStatus === 'disabled') {
    conditions.push(`ws.business_status <> 'suspended' AND ws.status = 'disabled'`);
  } else if (params.healthStatus === 'misconfigured') {
    conditions.push(
      `ws.business_status <> 'suspended' AND ws.status = 'active' AND (NOT ws.assistant_published OR NOT ws.assistant_allows_public_scope OR COALESCE(cardinality(ws.allowed_origins), 0) = 0)`,
    );
  } else if (params.healthStatus === 'healthy') {
    conditions.push(
      `ws.business_status <> 'suspended' AND ws.status = 'active' AND ws.assistant_published AND ws.assistant_allows_public_scope AND COALESCE(cardinality(ws.allowed_origins), 0) > 0`,
    );
  }

  if (params.search) {
    values.push(`%${params.search}%`);
    conditions.push(
      `(ws.name ILIKE $${values.length} OR ws.business_name ILIKE $${values.length} OR ws.assistant_display_name ILIKE $${values.length})`,
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await postgresPool.query<{ total: number }>(
    `WITH ${WIDGET_SUMMARY_CTE}
     SELECT COUNT(*)::int AS total
     FROM widget_stats ws
     ${whereClause}`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<WidgetSummaryRow>(
    `WITH ${WIDGET_SUMMARY_CTE}
     SELECT
       ws.id,
       ws.business_id,
       ws.business_name,
       ws.business_status,
       ws.assistant_id,
       ws.assistant_display_name,
       ws.assistant_published,
       ws.assistant_allows_public_scope,
       ws.name,
       ws.template,
       ws.status,
       ws.allowed_origins,
       ws.active_sessions_count,
       ws.total_sessions_count,
       ws.total_conversations_count,
       ws.total_turns_count,
       ws.last_session_at,
       ws.created_at,
       ws.updated_at
     FROM widget_stats ws
     ${whereClause}
     ORDER BY ws.created_at DESC, ws.id ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    widgets: result.rows.map(mapWidgetSummary),
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function findPlatformWidgetById(
  installationId: string,
): Promise<PlatformWidgetDetail | null> {
  const summaryRes = await postgresPool.query<WidgetSummaryRow>(
    `WITH ${WIDGET_SUMMARY_CTE}
     SELECT
       ws.id,
       ws.business_id,
       ws.business_name,
       ws.business_status,
       ws.assistant_id,
       ws.assistant_display_name,
       ws.assistant_published,
       ws.assistant_allows_public_scope,
       ws.name,
       ws.template,
       ws.status,
       ws.allowed_origins,
       ws.active_sessions_count,
       ws.total_sessions_count,
       ws.total_conversations_count,
       ws.total_turns_count,
       ws.last_session_at,
       ws.created_at,
       ws.updated_at
     FROM widget_stats ws
     WHERE ws.id = $1
     LIMIT 1`,
    [installationId],
  );

  const row = summaryRes.rows[0];
  if (!row) {
    return null;
  }

  // Aggregate visitor session metrics without selecting token_hash or visitor PII.
  const sessionStatsRes = await postgresPool.query<{
    total_sessions: number;
    active_sessions: number;
    revoked_sessions: number;
    expired_sessions: number;
    sessions_last_hour: number;
    last_session_at: Date | null;
  }>(
    `SELECT
       COUNT(*)::int AS total_sessions,
       COUNT(*) FILTER (
         WHERE revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
       )::int AS active_sessions,
       COUNT(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked_sessions,
       COUNT(*) FILTER (
         WHERE revoked_at IS NULL AND expires_at <= CURRENT_TIMESTAMP
       )::int AS expired_sessions,
       COUNT(*) FILTER (
         WHERE created_at > CURRENT_TIMESTAMP - interval '1 hour'
       )::int AS sessions_last_hour,
       MAX(created_at) AS last_session_at
     FROM visitor_sessions
     WHERE business_id = $1 AND installation_id = $2`,
    [row.business_id, row.id],
  );

  const originRes = await postgresPool.query<{
    origin: string;
    total_sessions: number;
    active_sessions: number;
    total_conversations: number;
    last_session_at: Date | null;
  }>(
    `SELECT
       origin,
       COUNT(*)::int AS total_sessions,
       COUNT(*) FILTER (
         WHERE revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
       )::int AS active_sessions,
       COALESCE(SUM(conversation_count), 0)::int AS total_conversations,
       MAX(created_at) AS last_session_at
     FROM visitor_sessions
     WHERE business_id = $1 AND installation_id = $2
     GROUP BY origin
     ORDER BY total_sessions DESC, origin ASC`,
    [row.business_id, row.id],
  );

  const sRow = sessionStatsRes.rows[0];
  const originBreakdown: PlatformWidgetOriginUsage[] = originRes.rows.map((o) => ({
    origin: o.origin,
    totalSessions: o.total_sessions,
    activeSessions: o.active_sessions,
    totalConversations: o.total_conversations,
    lastSessionAt: o.last_session_at ? o.last_session_at.toISOString() : null,
  }));

  const issues: string[] = [];
  if (row.business_status !== 'active') {
    issues.push('Parent tenant business is suspended.');
  }
  if (row.status !== 'active') {
    issues.push('Widget installation is disabled.');
  }
  if (!row.assistant_published) {
    issues.push('Bound assistant has no published version.');
  }
  if (!row.assistant_allows_public_scope) {
    issues.push('Published assistant version does not allow the public knowledge scope.');
  }
  if ((row.allowed_origins?.length ?? 0) === 0) {
    issues.push('No allowed origins are configured.');
  }

  const diagnostics: PlatformWidgetDiagnostics = {
    tenantActive: row.business_status === 'active',
    installationActive: row.status === 'active',
    assistantPublished: row.assistant_published,
    assistantAllowsPublicScope: row.assistant_allows_public_scope,
    hasAllowedOrigins: (row.allowed_origins?.length ?? 0) > 0,
    issues,
  };

  return {
    ...mapWidgetSummary(row),
    allowedOrigins: row.allowed_origins ?? [],
    sessionStats: {
      totalSessions: sRow?.total_sessions ?? 0,
      activeSessions: sRow?.active_sessions ?? 0,
      revokedSessions: sRow?.revoked_sessions ?? 0,
      expiredSessions: sRow?.expired_sessions ?? 0,
      sessionsLastHour: sRow?.sessions_last_hour ?? 0,
      hourlySessionQuota: env.widgetSessionsPerInstallationPerHour,
      lastSessionAt: sRow?.last_session_at ? sRow.last_session_at.toISOString() : null,
    },
    usageStats: {
      totalConversations: row.total_conversations_count,
      totalTurns: row.total_turns_count,
    },
    originBreakdown,
    diagnostics,
  };
}

export async function transitionWidgetStatusWithAudit(params: {
  installationId: string;
  targetStatus: PlatformWidgetStatus;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}): Promise<{
  widget: PlatformWidgetDetail;
  revokedVisitorSessionCount: number;
  auditLogId: string;
}> {
  const client = await postgresPool.connect();

  try {
    await client.query('BEGIN');

    const existingRes = await client.query<{
      id: string;
      business_id: string;
      assistant_id: string;
      status: PlatformWidgetStatus;
    }>(
      `SELECT id, business_id, assistant_id, status
       FROM widget_installations
       WHERE id = $1
       FOR UPDATE`,
      [params.installationId],
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'WIDGET_INSTALLATION_NOT_FOUND', 'Widget installation not found.');
    }

    if (existing.status === params.targetStatus) {
      if (params.targetStatus === 'disabled') {
        throw new HttpError(409, 'WIDGET_ALREADY_DISABLED', 'Widget installation is already disabled.');
      }
      throw new HttpError(409, 'WIDGET_ALREADY_ACTIVE', 'Widget installation is already active.');
    }

    await client.query(
      `UPDATE widget_installations
       SET status = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [existing.id, params.targetStatus],
    );

    let revokedVisitorSessionCount = 0;
    if (params.targetStatus === 'disabled') {
      const revoked = await client.query<{ id: string }>(
        `UPDATE visitor_sessions
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE business_id = $1
           AND installation_id = $2
           AND revoked_at IS NULL
           AND expires_at > CURRENT_TIMESTAMP
         RETURNING id`,
        [existing.business_id, existing.id],
      );
      revokedVisitorSessionCount = revoked.rowCount ?? revoked.rows.length;
    }

    const action = params.targetStatus === 'disabled' ? 'widget.disabled' : 'widget.enabled';
    const auditLogId = await insertPlatformAuditLog(client, {
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      action,
      targetType: 'widget_installation',
      targetId: existing.id,
      reason: params.reason,
      metadata: {
        businessId: existing.business_id,
        assistantId: existing.assistant_id,
        previousStatus: existing.status,
        newStatus: params.targetStatus,
        revokedVisitorSessionCount,
      },
      requestId: params.requestId,
    });

    await client.query('COMMIT');

    const updated = await findPlatformWidgetById(existing.id);
    if (!updated) {
      throw new HttpError(404, 'WIDGET_INSTALLATION_NOT_FOUND', 'Widget installation not found.');
    }

    return {
      widget: updated,
      revokedVisitorSessionCount,
      auditLogId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export const AI_COST_UNAVAILABLE_REASON =
  'No verified model pricing source is configured; token totals are reported instead.';

export const AI_FAILED_REQUESTS_UNAVAILABLE_REASON =
  'Failed AI requests (timeouts/5xx) are not persisted to conversation_messages; only completed, abstained, and tool-execution failures are recorded.';

interface AiUsageScopeFilter {
  from: Date;
  to: Date;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
}

function buildAiUsageWhereClause(scope: AiUsageScopeFilter): {
  whereClause: string;
  values: unknown[];
} {
  const conditions: string[] = [
    `cm.role = 'assistant'`,
    `c.deleted_at IS NULL`,
    `cm.created_at >= $1`,
    `cm.created_at <= $2`,
  ];
  const values: unknown[] = [scope.from, scope.to];

  if (scope.businessId) {
    values.push(scope.businessId);
    conditions.push(`cm.business_id = $${values.length}`);
  }

  if (scope.provider === 'gemini' || scope.provider === 'mock') {
    values.push(scope.provider);
    conditions.push(`cm.metadata->>'mode' = $${values.length}`);
  } else if (scope.provider === 'unrecorded') {
    conditions.push(`(cm.metadata->>'mode' IS NULL OR cm.metadata->>'mode' NOT IN ('gemini', 'mock'))`);
  }

  if (scope.model) {
    values.push(scope.model);
    conditions.push(`COALESCE(NULLIF(cm.metadata->>'model', ''), 'unrecorded') = $${values.length}`);
  }

  return {
    whereClause: `WHERE ${conditions.join(' AND ')}`,
    values,
  };
}

const SCOPED_AI_USAGE_PROJECTION = `
  cm.business_id,
  cm.created_at,
  COALESCE(NULLIF(cm.metadata->>'mode', ''), 'unrecorded') AS provider,
  COALESCE(NULLIF(cm.metadata->>'model', ''), 'unrecorded') AS model,
  cm.metadata->>'aiStatus' AS ai_status,
  cm.metadata->'grounded' = 'true'::jsonb AS grounded,
  cm.metadata->>'cacheLayer' AS cache_layer,
  CASE WHEN jsonb_typeof(cm.metadata->'inputTokens') = 'number'
       THEN (cm.metadata->>'inputTokens')::numeric END AS input_tokens,
  CASE WHEN jsonb_typeof(cm.metadata->'outputTokens') = 'number'
       THEN (cm.metadata->>'outputTokens')::numeric END AS output_tokens,
  CASE WHEN jsonb_typeof(cm.metadata->'totalTokens') = 'number'
       THEN (cm.metadata->>'totalTokens')::numeric END AS total_tokens,
  CASE WHEN jsonb_typeof(cm.metadata->'latencyMs') = 'number'
        AND cm.metadata->>'mode' = 'gemini'
        AND cm.metadata->>'cacheLayer' IS NULL
       THEN (cm.metadata->>'latencyMs')::numeric END AS model_latency_ms,
  (
    SELECT COUNT(*)::int
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(cm.metadata->'toolExecutionsJson') = 'string'
            AND pg_input_is_valid(cm.metadata->>'toolExecutionsJson', 'jsonb')
            AND jsonb_typeof((cm.metadata->>'toolExecutionsJson')::jsonb) = 'array'
           THEN (cm.metadata->>'toolExecutionsJson')::jsonb
           ELSE '[]'::jsonb END
    ) AS exec_item
    WHERE exec_item->>'status' IN ('rejected', 'failed')
  ) AS tool_failures
`;

export async function queryPlatformAiUsageOverview(
  scope: AiUsageScopeFilter,
): Promise<PlatformAiUsageOverview> {
  const { whereClause, values } = buildAiUsageWhereClause(scope);

  const result = await postgresPool.query<{
    total_responses: number;
    completed_responses: number;
    abstained_responses: number;
    grounded_responses: number;
    exact_cache_hits: number;
    semantic_cache_hits: number;
    tool_failures: number;
    responses_with_usage: number;
    input_tokens: string | number | null;
    output_tokens: string | number | null;
    total_tokens: string | number | null;
    latency_sample_size: number;
    latency_avg_ms: string | number | null;
    latency_p50_ms: string | number | null;
    latency_p95_ms: string | number | null;
    latency_max_ms: string | number | null;
  }>(
    `WITH scoped AS (
       SELECT ${SCOPED_AI_USAGE_PROJECTION}
       FROM conversation_messages cm
       INNER JOIN conversations c
         ON c.business_id = cm.business_id AND c.id = cm.conversation_id
       ${whereClause}
     )
     SELECT
       COUNT(*)::int AS total_responses,
       COUNT(*) FILTER (WHERE ai_status = 'completed')::int AS completed_responses,
       COUNT(*) FILTER (WHERE ai_status = 'abstained')::int AS abstained_responses,
       COUNT(*) FILTER (WHERE grounded)::int AS grounded_responses,
       COUNT(*) FILTER (WHERE cache_layer = 'exact')::int AS exact_cache_hits,
       COUNT(*) FILTER (WHERE cache_layer = 'semantic')::int AS semantic_cache_hits,
       COALESCE(SUM(tool_failures), 0)::int AS tool_failures,
       COUNT(total_tokens)::int AS responses_with_usage,
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COUNT(model_latency_ms)::int AS latency_sample_size,
       AVG(model_latency_ms) AS latency_avg_ms,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY model_latency_ms) AS latency_p50_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY model_latency_ms) AS latency_p95_ms,
       MAX(model_latency_ms) AS latency_max_ms
     FROM scoped`,
    values,
  );

  const row = result.rows[0];
  const totalResponses = row?.total_responses ?? 0;
  const responsesWithUsage = row?.responses_with_usage ?? 0;

  return {
    range: {
      from: scope.from.toISOString(),
      to: scope.to.toISOString(),
      timezone: 'UTC',
    },
    filters: {
      businessId: scope.businessId ?? null,
      provider: scope.provider ?? null,
      model: scope.model ?? null,
    },
    metrics: {
      totalResponses,
      completedResponses: row?.completed_responses ?? 0,
      abstainedResponses: row?.abstained_responses ?? 0,
      groundedResponses: row?.grounded_responses ?? 0,
      exactCacheHits: row?.exact_cache_hits ?? 0,
      semanticCacheHits: row?.semantic_cache_hits ?? 0,
      toolFailures: row?.tool_failures ?? 0,
      failedRequestsAvailable: false,
      failedRequestsUnavailableReason: AI_FAILED_REQUESTS_UNAVAILABLE_REASON,
      tokens: {
        input: toNumberOrNull(row?.input_tokens) ?? 0,
        output: toNumberOrNull(row?.output_tokens) ?? 0,
        total: toNumberOrNull(row?.total_tokens) ?? 0,
        responsesWithUsage,
        responsesWithoutUsage: Math.max(0, totalResponses - responsesWithUsage),
      },
      latencyMs: {
        sampleSize: row?.latency_sample_size ?? 0,
        avg: roundOrNull(row?.latency_avg_ms),
        p50: roundOrNull(row?.latency_p50_ms),
        p95: roundOrNull(row?.latency_p95_ms),
        max: roundOrNull(row?.latency_max_ms),
      },
      cost: {
        costAvailable: false,
        estimatedCostUsd: null,
        currency: null,
        pricingSource: null,
        reason: AI_COST_UNAVAILABLE_REASON,
      },
    },
  };
}

export async function queryPlatformAiUsageTrends(
  scope: AiUsageScopeFilter,
): Promise<PlatformAiUsageTrendPoint[]> {
  const { whereClause, values } = buildAiUsageWhereClause(scope);

  const result = await postgresPool.query<{
    day: string;
    total_responses: number;
    completed_responses: number;
    abstained_responses: number;
    tool_failures: number;
    input_tokens: string | number | null;
    output_tokens: string | number | null;
    total_tokens: string | number | null;
    responses_with_usage: number;
    latency_avg_ms: string | number | null;
  }>(
    `WITH scoped AS (
       SELECT ${SCOPED_AI_USAGE_PROJECTION}
       FROM conversation_messages cm
       INNER JOIN conversations c
         ON c.business_id = cm.business_id AND c.id = cm.conversation_id
       ${whereClause}
     )
     SELECT
       to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
       COUNT(*)::int AS total_responses,
       COUNT(*) FILTER (WHERE ai_status = 'completed')::int AS completed_responses,
       COUNT(*) FILTER (WHERE ai_status = 'abstained')::int AS abstained_responses,
       COALESCE(SUM(tool_failures), 0)::int AS tool_failures,
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COUNT(total_tokens)::int AS responses_with_usage,
       AVG(model_latency_ms) AS latency_avg_ms
     FROM scoped
     GROUP BY 1
     ORDER BY 1 ASC`,
    values,
  );

  return result.rows.map((row) => ({
    date: row.day,
    totalResponses: row.total_responses,
    completedResponses: row.completed_responses,
    abstainedResponses: row.abstained_responses,
    toolFailures: row.tool_failures,
    inputTokens: toNumberOrNull(row.input_tokens) ?? 0,
    outputTokens: toNumberOrNull(row.output_tokens) ?? 0,
    totalTokens: toNumberOrNull(row.total_tokens) ?? 0,
    responsesWithUsage: row.responses_with_usage,
    latencyAvgMs: roundOrNull(row.latency_avg_ms),
    estimatedCostUsd: null,
  }));
}

const AI_USAGE_TENANT_SORT_MAP = {
  totalTokens: 'total_tokens',
  totalResponses: 'total_responses',
  toolFailures: 'tool_failures',
  businessName: 'b.name',
} as const;

export async function listPlatformAiUsageTenants(
  params: AiUsageScopeFilter & {
    search?: string | undefined;
    sortBy: keyof typeof AI_USAGE_TENANT_SORT_MAP;
    sortOrder: 'asc' | 'desc';
    limit: number;
    offset: number;
  },
): Promise<{ tenants: PlatformAiUsageTenantSummary[]; total: number }> {
  const { whereClause, values } = buildAiUsageWhereClause(params);
  const bizConditions: string[] = [];

  if (params.search) {
    values.push(`%${params.search}%`);
    bizConditions.push(`b.name ILIKE $${values.length}`);
  }
  if (params.businessId) {
    values.push(params.businessId);
    bizConditions.push(`b.id = $${values.length}`);
  }

  const bizWhere = bizConditions.length > 0 ? `WHERE ${bizConditions.join(' AND ')}` : '';
  const sortColumn = AI_USAGE_TENANT_SORT_MAP[params.sortBy];
  const sortDir = params.sortOrder === 'asc' ? 'ASC' : 'DESC';

  const bizCountValues: unknown[] = [];
  const bizCountConds: string[] = [];
  if (params.search) {
    bizCountValues.push(`%${params.search}%`);
    bizCountConds.push(`b.name ILIKE $${bizCountValues.length}`);
  }
  if (params.businessId) {
    bizCountValues.push(params.businessId);
    bizCountConds.push(`b.id = $${bizCountValues.length}`);
  }
  const bizCountWhere = bizCountConds.length > 0 ? `WHERE ${bizCountConds.join(' AND ')}` : '';
  const exactCountRes = await postgresPool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM businesses b ${bizCountWhere}`,
    bizCountValues,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<{
    business_id: string;
    business_name: string;
    business_status: TenantStatus;
    total_responses: number;
    completed_responses: number;
    abstained_responses: number;
    tool_failures: number;
    input_tokens: string | number | null;
    output_tokens: string | number | null;
    total_tokens: string | number | null;
    responses_with_usage: number;
    latency_avg_ms: string | number | null;
  }>(
    `WITH scoped AS (
       SELECT ${SCOPED_AI_USAGE_PROJECTION}
       FROM conversation_messages cm
       INNER JOIN conversations c
         ON c.business_id = cm.business_id AND c.id = cm.conversation_id
       ${whereClause}
     ),
     agg AS (
       SELECT
         business_id,
         COUNT(*)::int AS total_responses,
         COUNT(*) FILTER (WHERE ai_status = 'completed')::int AS completed_responses,
         COUNT(*) FILTER (WHERE ai_status = 'abstained')::int AS abstained_responses,
         COALESCE(SUM(tool_failures), 0)::int AS tool_failures,
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COUNT(total_tokens)::int AS responses_with_usage,
         AVG(model_latency_ms) AS latency_avg_ms
       FROM scoped
       GROUP BY business_id
     )
     SELECT
       b.id AS business_id,
       b.name AS business_name,
       b.status AS business_status,
       COALESCE(agg.total_responses, 0)::int AS total_responses,
       COALESCE(agg.completed_responses, 0)::int AS completed_responses,
       COALESCE(agg.abstained_responses, 0)::int AS abstained_responses,
       COALESCE(agg.tool_failures, 0)::int AS tool_failures,
       COALESCE(agg.input_tokens, 0) AS input_tokens,
       COALESCE(agg.output_tokens, 0) AS output_tokens,
       COALESCE(agg.total_tokens, 0) AS total_tokens,
       COALESCE(agg.responses_with_usage, 0)::int AS responses_with_usage,
       agg.latency_avg_ms
     FROM businesses b
     LEFT JOIN agg ON agg.business_id = b.id
     ${bizWhere}
     ORDER BY ${sortColumn} ${sortDir}, b.name ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    tenants: result.rows.map((row) => ({
      businessId: row.business_id,
      businessName: row.business_name,
      businessStatus: row.business_status,
      totalResponses: row.total_responses,
      completedResponses: row.completed_responses,
      abstainedResponses: row.abstained_responses,
      toolFailures: row.tool_failures,
      inputTokens: toNumberOrNull(row.input_tokens) ?? 0,
      outputTokens: toNumberOrNull(row.output_tokens) ?? 0,
      totalTokens: toNumberOrNull(row.total_tokens) ?? 0,
      responsesWithUsage: row.responses_with_usage,
      responsesWithoutUsage: Math.max(0, row.total_responses - row.responses_with_usage),
      latencyAvgMs: roundOrNull(row.latency_avg_ms),
      estimatedCostUsd: null,
    })),
    total: exactCountRes.rows[0]?.total ?? 0,
  };
}

export async function listPlatformAiUsageProviders(
  scope: AiUsageScopeFilter,
): Promise<PlatformAiUsageProviderSummary[]> {
  const { whereClause, values } = buildAiUsageWhereClause(scope);

  const result = await postgresPool.query<{
    provider: string;
    total_responses: number;
    completed_responses: number;
    abstained_responses: number;
    tool_failures: number;
    input_tokens: string | number | null;
    output_tokens: string | number | null;
    total_tokens: string | number | null;
    responses_with_usage: number;
    latency_avg_ms: string | number | null;
  }>(
    `WITH scoped AS (
       SELECT ${SCOPED_AI_USAGE_PROJECTION}
       FROM conversation_messages cm
       INNER JOIN conversations c
         ON c.business_id = cm.business_id AND c.id = cm.conversation_id
       ${whereClause}
     )
     SELECT
       provider,
       COUNT(*)::int AS total_responses,
       COUNT(*) FILTER (WHERE ai_status = 'completed')::int AS completed_responses,
       COUNT(*) FILTER (WHERE ai_status = 'abstained')::int AS abstained_responses,
       COALESCE(SUM(tool_failures), 0)::int AS tool_failures,
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COUNT(total_tokens)::int AS responses_with_usage,
       AVG(model_latency_ms) AS latency_avg_ms
     FROM scoped
     GROUP BY provider
     ORDER BY total_tokens DESC, total_responses DESC, provider ASC`,
    values,
  );

  return result.rows.map((row) => ({
    provider: row.provider,
    totalResponses: row.total_responses,
    completedResponses: row.completed_responses,
    abstainedResponses: row.abstained_responses,
    toolFailures: row.tool_failures,
    inputTokens: toNumberOrNull(row.input_tokens) ?? 0,
    outputTokens: toNumberOrNull(row.output_tokens) ?? 0,
    totalTokens: toNumberOrNull(row.total_tokens) ?? 0,
    responsesWithUsage: row.responses_with_usage,
    responsesWithoutUsage: Math.max(0, row.total_responses - row.responses_with_usage),
    latencyAvgMs: roundOrNull(row.latency_avg_ms),
    estimatedCostUsd: null,
  }));
}

export async function listPlatformAiUsageModels(
  params: AiUsageScopeFilter & { limit: number; offset: number },
): Promise<{ models: PlatformAiUsageModelSummary[]; total: number }> {
  const { whereClause, values } = buildAiUsageWhereClause(params);

  const countRes = await postgresPool.query<{ total: number }>(
    `WITH scoped AS (
       SELECT ${SCOPED_AI_USAGE_PROJECTION}
       FROM conversation_messages cm
       INNER JOIN conversations c
         ON c.business_id = cm.business_id AND c.id = cm.conversation_id
       ${whereClause}
     )
     SELECT COUNT(*)::int AS total
     FROM (SELECT DISTINCT provider, model FROM scoped) AS distinct_models`,
    values,
  );

  const listValues = [...values, params.limit, params.offset];
  const limitParam = `$${values.length + 1}`;
  const offsetParam = `$${values.length + 2}`;

  const result = await postgresPool.query<{
    provider: string;
    model: string;
    total_responses: number;
    completed_responses: number;
    abstained_responses: number;
    tool_failures: number;
    input_tokens: string | number | null;
    output_tokens: string | number | null;
    total_tokens: string | number | null;
    responses_with_usage: number;
    latency_avg_ms: string | number | null;
  }>(
    `WITH scoped AS (
       SELECT ${SCOPED_AI_USAGE_PROJECTION}
       FROM conversation_messages cm
       INNER JOIN conversations c
         ON c.business_id = cm.business_id AND c.id = cm.conversation_id
       ${whereClause}
     )
     SELECT
       provider,
       model,
       COUNT(*)::int AS total_responses,
       COUNT(*) FILTER (WHERE ai_status = 'completed')::int AS completed_responses,
       COUNT(*) FILTER (WHERE ai_status = 'abstained')::int AS abstained_responses,
       COALESCE(SUM(tool_failures), 0)::int AS tool_failures,
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COUNT(total_tokens)::int AS responses_with_usage,
       AVG(model_latency_ms) AS latency_avg_ms
     FROM scoped
     GROUP BY provider, model
     ORDER BY total_tokens DESC, total_responses DESC, provider ASC, model ASC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listValues,
  );

  return {
    models: result.rows.map((row) => ({
      provider: row.provider,
      model: row.model,
      totalResponses: row.total_responses,
      completedResponses: row.completed_responses,
      abstainedResponses: row.abstained_responses,
      toolFailures: row.tool_failures,
      inputTokens: toNumberOrNull(row.input_tokens) ?? 0,
      outputTokens: toNumberOrNull(row.output_tokens) ?? 0,
      totalTokens: toNumberOrNull(row.total_tokens) ?? 0,
      responsesWithUsage: row.responses_with_usage,
      responsesWithoutUsage: Math.max(0, row.total_responses - row.responses_with_usage),
      latencyAvgMs: roundOrNull(row.latency_avg_ms),
      estimatedCostUsd: null,
    })),
    total: countRes.rows[0]?.total ?? 0,
  };
}

export async function findPlatformAiUsageTenantDetail(
  scope: AiUsageScopeFilter & { businessId: string },
): Promise<PlatformAiUsageTenantDetail | null> {
  const { tenants } = await listPlatformAiUsageTenants({
    ...scope,
    sortBy: 'businessName',
    sortOrder: 'asc',
    limit: 1,
    offset: 0,
  });

  const tenant = tenants[0];
  if (!tenant) {
    return null;
  }

  const [byProvider, { models: byModel }] = await Promise.all([
    listPlatformAiUsageProviders(scope),
    listPlatformAiUsageModels({ ...scope, limit: 100, offset: 0 }),
  ]);

  return {
    ...tenant,
    byProvider,
    byModel,
  };
}

export async function listPlatformMobileApps() {
  const result = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    public_app_id: string;
    name: string;
    android_package_name: string;
    status: string;
    config: unknown;
    updated_at: Date;
  }>(
    `SELECT a.id, a.business_id, b.name AS business_name, a.public_app_id, a.name,
            a.android_package_name, a.status, a.config, a.updated_at
       FROM mobile_apps a
       JOIN businesses b ON b.id = a.business_id
      ORDER BY a.updated_at DESC, a.id DESC
      LIMIT 200`,
  );

  return result.rows.map((row) => ({
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name,
    publicAppId: row.public_app_id,
    name: row.name,
    androidPackageName: row.android_package_name,
    status: row.status,
    config: row.config,
    updatedAt: row.updated_at.toISOString(),
  }));
}

export async function listPlatformWebApps() {
  const result = await postgresPool.query<{
    id: string;
    business_id: string;
    business_name: string;
    assistant_id: string;
    assistant_name: string;
    public_app_id: string;
    name: string;
    allowed_origins: string[];
    status: string;
    config: unknown;
    updated_at: Date;
  }>(
    `SELECT w.id, w.business_id, b.name AS business_name, w.assistant_id,
            a.display_name AS assistant_name, w.public_app_id, w.name,
            w.allowed_origins, w.status, w.config, w.updated_at
       FROM web_apps w
       JOIN businesses b ON b.id = w.business_id
       JOIN assistants a ON a.business_id = w.business_id AND a.id = w.assistant_id
      ORDER BY w.updated_at DESC, w.id DESC
      LIMIT 200`,
  );

  return result.rows.map((row) => ({
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name,
    assistantId: row.assistant_id,
    assistantName: row.assistant_name,
    publicAppId: row.public_app_id,
    name: row.name,
    allowedOrigins: row.allowed_origins,
    status: row.status,
    config: row.config,
    updatedAt: row.updated_at.toISOString(),
  }));
}
