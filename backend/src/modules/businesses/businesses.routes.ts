import { Router } from 'express';
import { requireAuth, requireCsrf } from '../../middlewares/auth.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import { requireBusinessRegistrationEnabled, requirePlatformMaintenanceOff } from '../../middlewares/platform-settings.js';
import { analyticsRouter } from '../analytics/analytics.routes.js';
import { approvalsRouter } from '../approvals/approvals.routes.js';
import { assistantsRouter } from '../assistants/assistants.routes.js';
import { appointmentsRouter } from '../appointments/appointments.routes.js';
import { conversationsRouter } from '../conversations/conversations.routes.js';
import { documentsRouter } from '../documents/documents.routes.js';
import { leadsRouter } from '../leads/leads.routes.js';
import { mobileAppsRouter } from '../mobile-apps/mobile-apps.routes.js';
import { mobileDevicesRouter } from '../mobile-auth/mobile-devices.routes.js';
import { webhooksRouter } from '../webhooks/webhooks.routes.js';
import { widgetInstallationsRouter } from '../widget/widget.routes.js';
import { knowledgeSearchRouter } from '../retrieval/retrieval.routes.js';
import {
  handleArchiveBusinessLocation,
  handleCreateBusiness,
  handleCreateBusinessLocation,
  handleGetBusiness,
  handleGetBusinessLocation,
  handleGetLaunchChecklist,
  handleListBusinessLocations,
  handleListBusinessMembers,
  handleListUserBusinesses,
  handleUpdateBusiness,
  handleUpdateBusinessLocation,
} from './businesses.controller.js';

export const businessesRouter = Router();

businessesRouter.use(requirePlatformMaintenanceOff);
businessesRouter.use(requireAuth);
businessesRouter.use(requireCsrf);

businessesRouter.get('/', handleListUserBusinesses);
businessesRouter.post('/', requireBusinessRegistrationEnabled, handleCreateBusiness);

businessesRouter.get('/:businessId', requireTenantMembership(['owner', 'operator']), handleGetBusiness);
businessesRouter.patch('/:businessId', requireTenantMembership(['owner']), handleUpdateBusiness);

businessesRouter.get(
  '/:businessId/locations',
  requireTenantMembership(['owner', 'operator']),
  handleListBusinessLocations,
);
businessesRouter.post(
  '/:businessId/locations',
  requireTenantMembership(['owner']),
  handleCreateBusinessLocation,
);
businessesRouter.get(
  '/:businessId/locations/:locationId',
  requireTenantMembership(['owner', 'operator']),
  handleGetBusinessLocation,
);
businessesRouter.patch(
  '/:businessId/locations/:locationId',
  requireTenantMembership(['owner']),
  handleUpdateBusinessLocation,
);
businessesRouter.delete(
  '/:businessId/locations/:locationId',
  requireTenantMembership(['owner']),
  handleArchiveBusinessLocation,
);

businessesRouter.get(
  '/:businessId/members',
  requireTenantMembership(['owner']),
  handleListBusinessMembers,
);
businessesRouter.get(
  '/:businessId/launch-checklist',
  requireTenantMembership(['owner', 'operator']),
  handleGetLaunchChecklist,
);

businessesRouter.use('/:businessId/analytics', analyticsRouter);
businessesRouter.use('/:businessId/assistants', assistantsRouter);
businessesRouter.use('/:businessId/appointments', appointmentsRouter);
businessesRouter.use('/:businessId/approvals', approvalsRouter);
businessesRouter.use('/:businessId/conversations', conversationsRouter);
businessesRouter.use('/:businessId/documents', documentsRouter);
businessesRouter.use('/:businessId/knowledge', knowledgeSearchRouter);
businessesRouter.use('/:businessId/leads', leadsRouter);
businessesRouter.use('/:businessId/mobile-apps', mobileAppsRouter);
businessesRouter.use('/:businessId/mobile-apps/:mobileAppId/devices', mobileDevicesRouter);
businessesRouter.use('/:businessId/webhooks', webhooksRouter);
businessesRouter.use('/:businessId/widget-installations', widgetInstallationsRouter);
