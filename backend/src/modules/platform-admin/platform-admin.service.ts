import { getAiHealth } from '../../integrations/ai/ai-client.js';
import { checkDatabaseReadiness } from '../../integrations/database/postgres.js';
import { checkRedisReadiness } from '../../integrations/redis/redis.js';
import type { AuthContext, BusinessRole, PlatformAdminContext, TenantStatus } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import { safeTokenMatchesHash } from '../../utils/tokens.js';
import { revokeStaffSession } from '../auth/auth.repository.js';
import { loginStaff } from '../auth/auth.service.js';
import {
  addUserMembershipWithAudit,
  AI_COST_UNAVAILABLE_REASON,
  findActivePlatformAdminByUserId,
  findPlatformAiUsageTenantDetail,
  findPlatformAssistantById,
  findPlatformKnowledgeBaseDetail,
  findPlatformTenantById,
  findPlatformUserById,
  findPlatformWidgetById,
  grantPlatformAdminWithAudit,
  invalidatePlatformKnowledgeCacheWithAudit,
  listPlatformAiUsageModels,
  listPlatformAiUsageProviders,
  listPlatformAiUsageTenants,
  listPlatformAssistants,
  listPlatformAuditLogs,
  listPlatformKnowledgeBases,
  listPlatformTenants,
  listPlatformTenantMembers,
  listPlatformUsers,
  listPlatformWidgets,
  queryPlatformAiUsageOverview,
  queryPlatformAiUsageTrends,
  queryPlatformQdrantCollectionHealth,
  queryPlatformUsageCounts,
  removeUserMembershipWithAudit,
  retryPlatformDocumentVersionWithAudit,
  revokePlatformAdminWithAudit,
  revokeUserSessionsWithAudit,
  transitionAssistantPublicAccessWithAudit,
  transitionTenantStatusWithAudit,
  transitionWidgetStatusWithAudit,
  updateUserMembershipRoleWithAudit,
} from './platform-admin.repository.js';
import type {
  PlatformAdminRecord,
  PlatformAiProvider,
  PlatformAssistantDetail,
  PlatformAssistantPublicAccessStatus,
  PlatformAssistantPublishState,
  PlatformKnowledgeBaseHealthStatus,
  PlatformKnowledgeDocumentStatus,
  PlatformKnowledgeDocumentVisibility,
  PlatformOverview,
  PlatformQdrantHealthSummary,
  PlatformTenantDetail,
  PlatformTenantMember,
  PlatformUserAdminStatus,
  PlatformUserDetail,
  PlatformWidgetDetail,
  PlatformWidgetHealthStatus,
  PlatformWidgetStatus,
} from './platform-admin.types.js';

export interface PlatformLoginResult {
  user: AuthContext['user'];
  platformAdmin: PlatformAdminRecord;
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
}

export async function loginPlatformAdmin(params: {
  email: string;
  password: string;
  clientIp: string;
  requestId?: string | undefined;
}): Promise<PlatformLoginResult> {
  const result = await loginStaff(params);
  const platformAdmin = await findActivePlatformAdminByUserId(result.user.id);

  if (!platformAdmin || platformAdmin.status !== 'active') {
    logSecurityEvent({
      eventType: 'security.permission_denied',
      severity: 'critical',
      actorUserId: result.user.id,
      requestId: params.requestId,
      metadata: { errorCode: 'PLATFORM_ACCESS_DENIED' },
    });
    // Revoke the newly created session so non-platform-admins never receive a platform session.
    const { findActiveSessionByTokenHash } = await import('../auth/auth.repository.js');
    const { hashToken } = await import('../../utils/tokens.js');
    const sessionContext = await findActiveSessionByTokenHash(hashToken(result.sessionToken));
    if (sessionContext) {
      await revokeStaffSession(sessionContext.session.id);
    }

    throw new HttpError(403, 'PLATFORM_ACCESS_DENIED', 'Platform administrator access is required.');
  }

  return {
    user: result.user,
    platformAdmin,
    sessionToken: result.sessionToken,
    csrfToken: result.csrfToken,
    expiresAt: result.expiresAt,
  };
}

export async function getPlatformAuthContext(
  auth: AuthContext,
  platformAdmin: PlatformAdminContext,
  csrfCookieValue: string | undefined,
) {
  const record = await findActivePlatformAdminByUserId(platformAdmin.userId);
  if (!record) {
    throw new HttpError(403, 'PLATFORM_ACCESS_DENIED', 'Platform administrator access is required.');
  }

  const csrfToken =
    csrfCookieValue && safeTokenMatchesHash(csrfCookieValue, auth.session.csrfTokenHash)
      ? csrfCookieValue
      : null;

  return {
    user: auth.user,
    platformAdmin: record,
    session: {
      expiresAt: auth.session.expiresAt.toISOString(),
      csrfToken,
    },
  };
}

export async function getPlatformTenants(params: {
  status?: TenantStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { tenants, total } = await listPlatformTenants(params);

  return {
    tenants,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformTenantDetail(businessId: string): Promise<PlatformTenantDetail> {
  const tenant = await findPlatformTenantById(businessId);
  if (!tenant) {
    throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
  }
  return tenant;
}

export async function getPlatformTenantMembers(
  businessId: string,
): Promise<{ businessId: string; members: PlatformTenantMember[] }> {
  const members = await listPlatformTenantMembers(businessId);
  if (!members) {
    throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
  }
  return { businessId, members };
}

export async function suspendPlatformTenant(params: {
  businessId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionTenantStatusWithAudit({
    businessId: params.businessId,
    targetStatus: 'suspended',
    reason: params.reason,
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
}

export async function activatePlatformTenant(params: {
  businessId: string;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionTenantStatusWithAudit({
    businessId: params.businessId,
    targetStatus: 'active',
    reason: params.reason,
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
}

export async function getPlatformAuditLogs(params: {
  targetId?: string | undefined;
  action?: string | undefined;
  actor?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}) {
  const { auditLogs, total } = await listPlatformAuditLogs(params);

  return {
    auditLogs,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformOverview(): Promise<PlatformOverview> {
  const dbStart = Date.now();
  let dbStatus: 'ready' | 'unavailable' = 'ready';
  let dbLatencyMs: number | null = null;

  try {
    await checkDatabaseReadiness();
    dbLatencyMs = Date.now() - dbStart;
  } catch {
    dbStatus = 'unavailable';
  }

  let redisStatus: string;
  try {
    redisStatus = await checkRedisReadiness();
  } catch {
    redisStatus = 'unavailable';
  }

  const usage =
    dbStatus === 'ready'
      ? await queryPlatformUsageCounts()
      : {
          tenants: { total: 0, active: 0, suspended: 0 },
          users: { total: 0, platformAdminsActive: 0 },
          resources: {
            locations: 0,
            assistants: 0,
            documents: 0,
            conversations: 0,
            leads: 0,
            bookings: 0,
          },
        };

  const overallStatus =
    dbStatus === 'ready' && (redisStatus === 'ready' || redisStatus === 'disabled')
      ? 'ok'
      : 'degraded';

  return {
    status: overallStatus,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    dependencies: {
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
      },
      redis: {
        status: redisStatus,
      },
    },
    usage,
  };
}

export async function getPlatformUsers(params: {
  platformAdminStatus?: PlatformUserAdminStatus | undefined;
  businessId?: string | undefined;
  businessRole?: 'owner' | 'operator' | 'staff' | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { users, total } = await listPlatformUsers(params);

  return {
    users,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformUserDetail(userId: string): Promise<PlatformUserDetail> {
  const user = await findPlatformUserById(userId);
  if (!user) {
    throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
  }
  return user;
}

export async function grantPlatformAdminAccess(params: {
  targetUserId: string;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return grantPlatformAdminWithAudit(params);
}

export async function revokePlatformAdminAccess(params: {
  targetUserId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return revokePlatformAdminWithAudit(params);
}

export async function revokePlatformUserSessions(params: {
  targetUserId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return revokeUserSessionsWithAudit(params);
}

export async function addPlatformUserMembership(params: {
  targetUserId: string;
  businessId: string;
  role: BusinessRole;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return addUserMembershipWithAudit(params);
}

export async function updatePlatformUserMembershipRole(params: {
  targetUserId: string;
  membershipId: string;
  role: BusinessRole;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return updateUserMembershipRoleWithAudit(params);
}

export async function removePlatformUserMembership(params: {
  targetUserId: string;
  membershipId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return removeUserMembershipWithAudit(params);
}

export async function getPlatformAssistants(params: {
  businessId?: string | undefined;
  publishState?: PlatformAssistantPublishState | undefined;
  publicAccessStatus?: PlatformAssistantPublicAccessStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { assistants, total } = await listPlatformAssistants(params);

  return {
    assistants,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformAssistantDetail(
  assistantId: string,
): Promise<PlatformAssistantDetail> {
  const assistant = await findPlatformAssistantById(assistantId);
  if (!assistant) {
    throw new HttpError(404, 'ASSISTANT_NOT_FOUND', 'Assistant not found.');
  }
  return assistant;
}

export async function disablePlatformAssistantPublicAccess(params: {
  assistantId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionAssistantPublicAccessWithAudit({
    assistantId: params.assistantId,
    targetStatus: 'disabled',
    reason: params.reason,
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
}

export async function enablePlatformAssistantPublicAccess(params: {
  assistantId: string;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionAssistantPublicAccessWithAudit({
    assistantId: params.assistantId,
    targetStatus: 'active',
    reason: params.reason,
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
}

export async function getPlatformKnowledgeBases(params: {
  status?: TenantStatus | undefined;
  healthStatus?: PlatformKnowledgeBaseHealthStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
  requestId?: string | undefined;
}) {
  const [{ knowledgeBases, total }, qdrantData, aiServiceStatus] = await Promise.all([
    listPlatformKnowledgeBases(params),
    queryPlatformQdrantCollectionHealth(),
    getAiHealth(params.requestId)
      .then(() => 'ready' as const)
      .catch(() => 'unavailable' as const),
  ]);

  const qdrantHealth: PlatformQdrantHealthSummary = {
    aiServiceStatus,
    collectionsCount: qdrantData.collections.length,
    collections: qdrantData.collections,
    failedCleanupJobsTotal: qdrantData.failedCleanupJobsTotal,
    pendingCleanupJobsTotal: qdrantData.pendingCleanupJobsTotal,
  };

  return {
    knowledgeBases,
    qdrantHealth,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformKnowledgeBaseDetail(params: {
  businessId: string;
  documentStatus?: PlatformKnowledgeDocumentStatus | undefined;
  visibility?: PlatformKnowledgeDocumentVisibility | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const result = await findPlatformKnowledgeBaseDetail(params);
  if (!result) {
    throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
  }

  return {
    knowledgeBase: result.knowledgeBase,
    documents: result.documents,
    pagination: {
      total: result.total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function retryPlatformKnowledgeDocumentVersion(params: {
  documentId: string;
  versionId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return retryPlatformDocumentVersionWithAudit(params);
}

export async function invalidatePlatformKnowledgeCache(params: {
  businessId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return invalidatePlatformKnowledgeCacheWithAudit(params);
}

export async function getPlatformWidgets(params: {
  businessId?: string | undefined;
  status?: PlatformWidgetStatus | undefined;
  healthStatus?: PlatformWidgetHealthStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { widgets, total } = await listPlatformWidgets(params);

  return {
    widgets,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformWidgetDetail(
  installationId: string,
): Promise<PlatformWidgetDetail> {
  const widget = await findPlatformWidgetById(installationId);
  if (!widget) {
    throw new HttpError(404, 'WIDGET_INSTALLATION_NOT_FOUND', 'Widget installation not found.');
  }
  return widget;
}

export async function disablePlatformWidget(params: {
  installationId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionWidgetStatusWithAudit({
    installationId: params.installationId,
    targetStatus: 'disabled',
    reason: params.reason,
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
}

export async function enablePlatformWidget(params: {
  installationId: string;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionWidgetStatusWithAudit({
    installationId: params.installationId,
    targetStatus: 'active',
    reason: params.reason,
    platformAdminId: params.platformAdminId,
    actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
}

function formatAiRange(from: Date, to: Date) {
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    timezone: 'UTC' as const,
  };
}

export async function getPlatformAiUsageOverview(scope: {
  from: Date;
  to: Date;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
}) {
  return queryPlatformAiUsageOverview(scope);
}

export async function getPlatformAiUsageTrends(scope: {
  from: Date;
  to: Date;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
}) {
  const points = await queryPlatformAiUsageTrends(scope);
  return {
    range: formatAiRange(scope.from, scope.to),
    filters: {
      businessId: scope.businessId ?? null,
      provider: scope.provider ?? null,
      model: scope.model ?? null,
    },
    costAvailable: false as const,
    costUnavailableReason: AI_COST_UNAVAILABLE_REASON,
    points,
  };
}

export async function getPlatformAiUsageTenants(params: {
  from: Date;
  to: Date;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
  search?: string | undefined;
  sortBy: 'totalTokens' | 'totalResponses' | 'toolFailures' | 'businessName';
  sortOrder: 'asc' | 'desc';
  limit: number;
  offset: number;
}) {
  const { tenants, total } = await listPlatformAiUsageTenants(params);
  return {
    range: formatAiRange(params.from, params.to),
    costAvailable: false as const,
    costUnavailableReason: AI_COST_UNAVAILABLE_REASON,
    tenants,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformAiUsageTenantDetail(params: {
  from: Date;
  to: Date;
  businessId: string;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
}) {
  const tenant = await findPlatformAiUsageTenantDetail(params);
  if (!tenant) {
    throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
  }

  return {
    range: formatAiRange(params.from, params.to),
    costAvailable: false as const,
    costUnavailableReason: AI_COST_UNAVAILABLE_REASON,
    tenant,
  };
}

export async function getPlatformAiUsageModels(params: {
  from: Date;
  to: Date;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { models, total } = await listPlatformAiUsageModels(params);
  return {
    range: formatAiRange(params.from, params.to),
    costAvailable: false as const,
    costUnavailableReason: AI_COST_UNAVAILABLE_REASON,
    models,
    pagination: {
      total,
      limit: params.limit,
      offset: params.offset,
    },
  };
}

export async function getPlatformAiUsageProviders(scope: {
  from: Date;
  to: Date;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
}) {
  const providers = await listPlatformAiUsageProviders(scope);
  return {
    range: formatAiRange(scope.from, scope.to),
    costAvailable: false as const,
    costUnavailableReason: AI_COST_UNAVAILABLE_REASON,
    providers,
  };
}
