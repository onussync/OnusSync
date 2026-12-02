import { Router } from 'express';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import { mobileIdentityKeysRouter } from '../mobile-identity/mobile-identity.routes.js';
import {
  handleCreateMobileApp,
  handleGetMobileApp,
  handleListMobileApps,
  handleSetMobileAppStatus,
  handleUpdateMobileApp,
} from './mobile-apps.controller.js';

/**
 * Staff mobile app configuration, mounted under /businesses/:businessId, so platform
 * maintenance, staff authentication, and CSRF checks already apply. Owners and operators may
 * view; only owners may register, edit, enable, or disable apps.
 */
export const mobileAppsRouter = Router({ mergeParams: true });

const viewers = requireTenantMembership(['owner', 'operator']);
const owners = requireTenantMembership(['owner']);

mobileAppsRouter.get('/', viewers, handleListMobileApps);
mobileAppsRouter.post('/', owners, handleCreateMobileApp);
mobileAppsRouter.get('/:mobileAppId', viewers, handleGetMobileApp);
mobileAppsRouter.patch('/:mobileAppId', owners, handleUpdateMobileApp);
mobileAppsRouter.put('/:mobileAppId/status', owners, handleSetMobileAppStatus);
mobileAppsRouter.use('/:mobileAppId/identity-keys', mobileIdentityKeysRouter);
