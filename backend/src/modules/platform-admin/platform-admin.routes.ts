import { Router } from 'express';
import { requireAuth, requireCsrf } from '../../middlewares/auth.js';
import { requirePlatformAdmin } from '../../middlewares/platform-admin.js';
import { handlePlatformChannelUsage } from '../usage-reporting/usage-reporting.controller.js';
import { platformBillingRouter } from './billing.routes.js';
import { platformInfrastructureRouter } from './infrastructure.routes.js';
import { platformSettingsRouter } from './settings.routes.js';
import {
  activateTenantHandler,
  addUserMembershipHandler,
  aiUsageModelsHandler,
  aiUsageOverviewHandler,
  aiUsageProvidersHandler,
  aiUsageTenantDetailHandler,
  aiUsageTenantsHandler,
  aiUsageTrendsHandler,
  disableAssistantPublicAccessHandler,
  disableWidgetHandler,
  enableAssistantPublicAccessHandler,
  enableWidgetHandler,
  getAssistantDetailHandler,
  getKnowledgeBaseDetailHandler,
  getTenantDetailHandler,
  getTenantMembersHandler,
  getUserDetailHandler,
  getWidgetDetailHandler,
  grantPlatformAdminHandler,
  invalidateKnowledgeCacheHandler,
  listAssistantsHandler,
  listAuditLogsHandler,
  listKnowledgeBasesHandler,
  listPlatformMobileAppsHandler,
  listPlatformWebAppsHandler,
  listTenantsHandler,
  listUsersHandler,
  listWidgetsHandler,
  loginPlatformAdminHandler,
  logoutPlatformAdminHandler,
  mePlatformAdminHandler,
  platformOverviewHandler,
  removeUserMembershipHandler,
  retryKnowledgeDocumentVersionHandler,
  revokePlatformAdminHandler,
  revokeUserSessionsHandler,
  suspendTenantHandler,
  updateUserMembershipRoleHandler,
} from './platform-admin.controller.js';

export const platformAdminRouter = Router();

// Platform-admin authentication endpoints
platformAdminRouter.post('/auth/login', loginPlatformAdminHandler);
platformAdminRouter.post('/auth/logout', requireAuth, requireCsrf, requirePlatformAdmin, logoutPlatformAdminHandler);
platformAdminRouter.get('/auth/me', requireAuth, requirePlatformAdmin, mePlatformAdminHandler);

// All operational platform endpoints require authenticated platform-admin identity + CSRF for writes
platformAdminRouter.use(requireAuth, requireCsrf, requirePlatformAdmin);

platformAdminRouter.get('/overview', platformOverviewHandler);
platformAdminRouter.get('/tenants', listTenantsHandler);
platformAdminRouter.get('/tenants/:businessId', getTenantDetailHandler);
platformAdminRouter.get('/tenants/:businessId/members', getTenantMembersHandler);
platformAdminRouter.post('/tenants/:businessId/suspend', suspendTenantHandler);
platformAdminRouter.post('/tenants/:businessId/activate', activateTenantHandler);
platformAdminRouter.get('/users', listUsersHandler);
platformAdminRouter.get('/users/:userId', getUserDetailHandler);
platformAdminRouter.post('/users/:userId/platform-admin/grant', grantPlatformAdminHandler);
platformAdminRouter.post('/users/:userId/platform-admin/revoke', revokePlatformAdminHandler);
platformAdminRouter.post('/users/:userId/sessions/revoke', revokeUserSessionsHandler);
platformAdminRouter.post('/users/:userId/memberships', addUserMembershipHandler);
platformAdminRouter.patch('/users/:userId/memberships/:membershipId', updateUserMembershipRoleHandler);
platformAdminRouter.delete('/users/:userId/memberships/:membershipId', removeUserMembershipHandler);
platformAdminRouter.get('/assistants', listAssistantsHandler);
platformAdminRouter.get('/assistants/:assistantId', getAssistantDetailHandler);
platformAdminRouter.post('/assistants/:assistantId/public-access/disable', disableAssistantPublicAccessHandler);
platformAdminRouter.post('/assistants/:assistantId/public-access/enable', enableAssistantPublicAccessHandler);
platformAdminRouter.get('/knowledge-bases', listKnowledgeBasesHandler);
platformAdminRouter.get('/knowledge-bases/:businessId', getKnowledgeBaseDetailHandler);
platformAdminRouter.post('/knowledge-bases/:businessId/invalidate-cache', invalidateKnowledgeCacheHandler);
platformAdminRouter.post(
  '/knowledge-bases/documents/:documentId/versions/:versionId/retry',
  retryKnowledgeDocumentVersionHandler,
);
platformAdminRouter.get('/widgets', listWidgetsHandler);
platformAdminRouter.get('/mobile-apps', listPlatformMobileAppsHandler);
platformAdminRouter.get('/web-apps', listPlatformWebAppsHandler);
platformAdminRouter.get('/widgets/:installationId', getWidgetDetailHandler);
platformAdminRouter.post('/widgets/:installationId/disable', disableWidgetHandler);
platformAdminRouter.post('/widgets/:installationId/enable', enableWidgetHandler);
platformAdminRouter.get('/ai-usage/overview', aiUsageOverviewHandler);
platformAdminRouter.get('/ai-usage/trends', aiUsageTrendsHandler);
platformAdminRouter.get('/ai-usage/tenants', aiUsageTenantsHandler);
platformAdminRouter.get('/ai-usage/tenants/:businessId', aiUsageTenantDetailHandler);
platformAdminRouter.get('/ai-usage/models', aiUsageModelsHandler);
platformAdminRouter.get('/ai-usage/providers', aiUsageProvidersHandler);
platformAdminRouter.get('/ai-usage/channels', handlePlatformChannelUsage);
platformAdminRouter.use('/billing', platformBillingRouter);
platformAdminRouter.use('/infrastructure', platformInfrastructureRouter);
platformAdminRouter.use('/settings', platformSettingsRouter);
platformAdminRouter.get('/audit-logs', listAuditLogsHandler);

