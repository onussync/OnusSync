import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  createMobileAppForTenant,
  findMobileAppForTenant,
  listMobileAppsForTenant,
  setMobileAppStatusForTenant,
  updateMobileAppForTenant,
} from './mobile-apps.repository.js';
import type { MobileApp, MobileAppActor } from './mobile-apps.types.js';
import {
  validateCreateMobileAppInput,
  validateMobileAppStatusInput,
  validateUpdateMobileAppInput,
} from './mobile-apps.validation.js';

// Staff API: /api/v1/businesses/:businessId/mobile-apps. The business always comes from the URL
// after requireTenantMembership verified it; a businessId in the body is rejected by validation.

const notFound = () => new HttpError(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');

function requireTenant(req: Request) {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  return req.tenant;
}

function actorOf(req: Request): MobileAppActor {
  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }

  return { userId: req.auth.user.id, requestId: req.requestId ?? null };
}

function serialize(app: MobileApp) {
  return {
    id: app.id,
    businessId: app.businessId,
    assistantId: app.assistantId,
    publicAppId: app.publicAppId,
    name: app.name,
    platform: 'android' as const,
    androidPackageName: app.androidPackageName,
    status: app.status,
    config: app.config,
    activeDeviceCount: app.activeDeviceCount,
    createdByUserId: app.createdByUserId,
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
  };
}

export async function handleListMobileApps(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const apps = await listMobileAppsForTenant(tenant.businessId);

  res.status(200).json({ businessId: tenant.businessId, mobileApps: apps.map(serialize) });
}

export async function handleGetMobileApp(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const appId = validateUuid(req.params.mobileAppId, 'mobileAppId');
  const app = await findMobileAppForTenant(tenant.businessId, appId);

  if (!app) throw notFound();

  res.status(200).json({ businessId: tenant.businessId, mobileApp: serialize(app) });
}

export async function handleCreateMobileApp(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const actor = actorOf(req);
  const input = validateCreateMobileAppInput(req.body);
  const app = await createMobileAppForTenant(tenant.businessId, actor, input);

  res.status(201).json({ businessId: tenant.businessId, mobileApp: serialize(app) });
}

export async function handleUpdateMobileApp(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const actor = actorOf(req);
  const appId = validateUuid(req.params.mobileAppId, 'mobileAppId');
  const input = validateUpdateMobileAppInput(req.body);
  const app = await updateMobileAppForTenant(tenant.businessId, appId, actor, input);

  if (!app) throw notFound();

  res.status(200).json({ businessId: tenant.businessId, mobileApp: serialize(app) });
}

export async function handleSetMobileAppStatus(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const actor = actorOf(req);
  const appId = validateUuid(req.params.mobileAppId, 'mobileAppId');
  const status = validateMobileAppStatusInput(req.body);
  const app = await setMobileAppStatusForTenant(tenant.businessId, appId, actor, status);

  if (!app) throw notFound();

  res.status(200).json({ businessId: tenant.businessId, mobileApp: serialize(app) });
}
