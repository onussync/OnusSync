import type { Request, Response } from 'express';
import { env } from '../../config/env.js';
import { parseCookies } from '../../utils/cookies.js';
import {
  buildCsrfCookieOptions,
  buildSessionCookieOptions,
  clearAuthCookies,
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from '../auth/auth.constants.js';
import { logoutStaff } from '../auth/auth.service.js';
import { validateLoginInput, validateUuid } from '../auth/auth.validation.js';
import {
  listPlatformMobileApps,
  listPlatformWebApps,
} from './platform-admin.repository.js';
import {
  activatePlatformTenant,
  addPlatformUserMembership,
  disablePlatformAssistantPublicAccess,
  disablePlatformWidget,
  enablePlatformAssistantPublicAccess,
  enablePlatformWidget,
  getPlatformAiUsageModels,
  getPlatformAiUsageOverview,
  getPlatformAiUsageProviders,
  getPlatformAiUsageTenantDetail,
  getPlatformAiUsageTenants,
  getPlatformAiUsageTrends,
  getPlatformAssistantDetail,
  getPlatformAssistants,
  getPlatformAuditLogs,
  getPlatformAuthContext,
  getPlatformKnowledgeBaseDetail,
  getPlatformKnowledgeBases,
  getPlatformOverview,
  getPlatformTenantDetail,
  getPlatformTenantMembers,
  getPlatformTenants,
  getPlatformUserDetail,
  getPlatformUsers,
  getPlatformWidgetDetail,
  getPlatformWidgets,
  grantPlatformAdminAccess,
  invalidatePlatformKnowledgeCache,
  loginPlatformAdmin,
  removePlatformUserMembership,
  retryPlatformKnowledgeDocumentVersion,
  revokePlatformAdminAccess,
  revokePlatformUserSessions,
  suspendPlatformTenant,
  updatePlatformUserMembershipRole,
} from './platform-admin.service.js';
import {
  validateActivateTenantBody,
  validateAddUserMembershipBody,
  validateAiUsageModelsQuery,
  validateAiUsageScopeQuery,
  validateAiUsageTenantsQuery,
  validateGrantPlatformAdminBody,
  validateListAssistantsQuery,
  validateListAuditLogsQuery,
  validateListKnowledgeBaseDocumentsQuery,
  validateListKnowledgeBasesQuery,
  validateListTenantsQuery,
  validateListUsersQuery,
  validateListWidgetsQuery,
  validateOptionalReasonBody,
  validateRequiredReasonBody,
  validateSuspendTenantBody,
  validateUpdateUserMembershipBody,
} from './platform-admin.validation.js';

export async function loginPlatformAdminHandler(req: Request, res: Response): Promise<void> {
  const credentials = validateLoginInput(req.body);
  const result = await loginPlatformAdmin({
    ...credentials,
    clientIp: req.ip ?? 'unknown',
    requestId: req.requestId,
  });

  const maxAgeMs = Math.max(0, result.expiresAt.getTime() - Date.now());
  res.cookie(SESSION_COOKIE_NAME, result.sessionToken, buildSessionCookieOptions(maxAgeMs));
  res.cookie(CSRF_COOKIE_NAME, result.csrfToken, buildCsrfCookieOptions(maxAgeMs));
  res.set('Cache-Control', 'no-store');

  res.status(200).json({
    user: result.user,
    platformAdmin: result.platformAdmin,
    session: {
      expiresAt: result.expiresAt.toISOString(),
      csrfToken: result.csrfToken,
    },
  });
}

export async function logoutPlatformAdminHandler(req: Request, res: Response): Promise<void> {
  await logoutStaff(req.auth!.session.id);
  clearAuthCookies(res);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ status: 'ok' });
}

export async function mePlatformAdminHandler(req: Request, res: Response): Promise<void> {
  const cookies = parseCookies(req.headers.cookie);
  const result = await getPlatformAuthContext(
    req.auth!,
    req.platformAdmin!,
    cookies[CSRF_COOKIE_NAME],
  );
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listTenantsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListTenantsQuery(req.query);
  const result = await getPlatformTenants(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getTenantDetailHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const tenant = await getPlatformTenantDetail(businessId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ tenant });
}

export async function getTenantMembersHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const result = await getPlatformTenantMembers(businessId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function suspendTenantHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const body = validateSuspendTenantBody(req.body);
  const result = await suspendPlatformTenant({
    businessId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });

  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function activateTenantHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const body = validateActivateTenantBody(req.body);
  const result = await activatePlatformTenant({
    businessId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });

  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listAuditLogsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListAuditLogsQuery(req.query);
  const result = await getPlatformAuditLogs(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function platformOverviewHandler(_req: Request, res: Response): Promise<void> {
  const overview = await getPlatformOverview();
  res.set('Cache-Control', 'no-store');
  res.status(200).json(overview);
}

export async function listUsersHandler(req: Request, res: Response): Promise<void> {
  const query = validateListUsersQuery(req.query);
  const result = await getPlatformUsers(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getUserDetailHandler(req: Request, res: Response): Promise<void> {
  const userId = validateUuid(req.params.userId, 'userId');
  const user = await getPlatformUserDetail(userId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ user });
}

export async function grantPlatformAdminHandler(req: Request, res: Response): Promise<void> {
  const targetUserId = validateUuid(req.params.userId, 'userId');
  const body = validateGrantPlatformAdminBody(req.body);
  const result = await grantPlatformAdminAccess({
    targetUserId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function revokePlatformAdminHandler(req: Request, res: Response): Promise<void> {
  const targetUserId = validateUuid(req.params.userId, 'userId');
  const body = validateRequiredReasonBody(req.body);
  const result = await revokePlatformAdminAccess({
    targetUserId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function revokeUserSessionsHandler(req: Request, res: Response): Promise<void> {
  const targetUserId = validateUuid(req.params.userId, 'userId');
  const body = validateRequiredReasonBody(req.body);
  const result = await revokePlatformUserSessions({
    targetUserId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function addUserMembershipHandler(req: Request, res: Response): Promise<void> {
  const targetUserId = validateUuid(req.params.userId, 'userId');
  const body = validateAddUserMembershipBody(req.body);
  const result = await addPlatformUserMembership({
    targetUserId,
    businessId: body.businessId,
    role: body.role,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(201).json(result);
}

export async function updateUserMembershipRoleHandler(req: Request, res: Response): Promise<void> {
  const targetUserId = validateUuid(req.params.userId, 'userId');
  const membershipId = validateUuid(req.params.membershipId, 'membershipId');
  const body = validateUpdateUserMembershipBody(req.body);
  const result = await updatePlatformUserMembershipRole({
    targetUserId,
    membershipId,
    role: body.role,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function removeUserMembershipHandler(req: Request, res: Response): Promise<void> {
  const targetUserId = validateUuid(req.params.userId, 'userId');
  const membershipId = validateUuid(req.params.membershipId, 'membershipId');
  const body = validateRequiredReasonBody(req.body);
  const result = await removePlatformUserMembership({
    targetUserId,
    membershipId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listAssistantsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListAssistantsQuery(req.query);
  const result = await getPlatformAssistants(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getAssistantDetailHandler(req: Request, res: Response): Promise<void> {
  const assistantId = validateUuid(req.params.assistantId, 'assistantId');
  const assistant = await getPlatformAssistantDetail(assistantId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ assistant });
}

export async function disableAssistantPublicAccessHandler(req: Request, res: Response): Promise<void> {
  const assistantId = validateUuid(req.params.assistantId, 'assistantId');
  const body = validateRequiredReasonBody(req.body);
  const result = await disablePlatformAssistantPublicAccess({
    assistantId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function enableAssistantPublicAccessHandler(req: Request, res: Response): Promise<void> {
  const assistantId = validateUuid(req.params.assistantId, 'assistantId');
  const body = validateOptionalReasonBody(req.body);
  const result = await enablePlatformAssistantPublicAccess({
    assistantId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listKnowledgeBasesHandler(req: Request, res: Response): Promise<void> {
  const query = validateListKnowledgeBasesQuery(req.query);
  const result = await getPlatformKnowledgeBases({
    ...query,
    ...(req.requestId ? { requestId: req.requestId } : {}),
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getKnowledgeBaseDetailHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const query = validateListKnowledgeBaseDocumentsQuery(req.query);
  const result = await getPlatformKnowledgeBaseDetail({
    businessId,
    ...query,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function retryKnowledgeDocumentVersionHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const documentId = validateUuid(req.params.documentId, 'documentId');
  const versionId = validateUuid(req.params.versionId, 'versionId');
  const body = validateRequiredReasonBody(req.body);
  const result = await retryPlatformKnowledgeDocumentVersion({
    documentId,
    versionId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function invalidateKnowledgeCacheHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const body = validateRequiredReasonBody(req.body);
  const result = await invalidatePlatformKnowledgeCache({
    businessId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listWidgetsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListWidgetsQuery(req.query);
  const result = await getPlatformWidgets(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getWidgetDetailHandler(req: Request, res: Response): Promise<void> {
  const installationId = validateUuid(req.params.installationId, 'installationId');
  const widget = await getPlatformWidgetDetail(installationId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ widget });
}

export async function disableWidgetHandler(req: Request, res: Response): Promise<void> {
  const installationId = validateUuid(req.params.installationId, 'installationId');
  const body = validateRequiredReasonBody(req.body);
  const result = await disablePlatformWidget({
    installationId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function enableWidgetHandler(req: Request, res: Response): Promise<void> {
  const installationId = validateUuid(req.params.installationId, 'installationId');
  const body = validateOptionalReasonBody(req.body);
  const result = await enablePlatformWidget({
    installationId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function aiUsageOverviewHandler(req: Request, res: Response): Promise<void> {
  const scope = validateAiUsageScopeQuery(req.query);
  const result = await getPlatformAiUsageOverview(scope);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function aiUsageTrendsHandler(req: Request, res: Response): Promise<void> {
  const scope = validateAiUsageScopeQuery(req.query);
  const result = await getPlatformAiUsageTrends(scope);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function aiUsageTenantsHandler(req: Request, res: Response): Promise<void> {
  const query = validateAiUsageTenantsQuery(req.query);
  const result = await getPlatformAiUsageTenants(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function aiUsageTenantDetailHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const scope = validateAiUsageScopeQuery(req.query);
  const result = await getPlatformAiUsageTenantDetail({
    ...scope,
    businessId,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function aiUsageModelsHandler(req: Request, res: Response): Promise<void> {
  const query = validateAiUsageModelsQuery(req.query);
  const result = await getPlatformAiUsageModels(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function aiUsageProvidersHandler(req: Request, res: Response): Promise<void> {
  const scope = validateAiUsageScopeQuery(req.query);
  const result = await getPlatformAiUsageProviders(scope);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listPlatformMobileAppsHandler(_req: Request, res: Response): Promise<void> {
  const mobileApps = await listPlatformMobileApps();
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ mobileApps });
}

export async function listPlatformWebAppsHandler(_req: Request, res: Response): Promise<void> {
  const webApps = await listPlatformWebApps();
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ webApps });
}

export { env };

