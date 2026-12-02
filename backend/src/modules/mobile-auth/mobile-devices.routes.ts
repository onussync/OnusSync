import type { Request, Response } from 'express';
import { Router } from 'express';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  listDevicesForApp,
  revokeAllDeviceSessions,
  revokeDeviceSession,
  type RevokeReason,
} from './mobile-auth.repository.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import { validateSessionIdParam } from './mobile-auth.validation.js';

/**
 * Staff device and session revocation, mounted under /businesses/:businessId/mobile-apps/:mobileAppId/devices
 * (staff authentication, CSRF, and platform maintenance already apply). Owners and operators may
 * view devices; only owners may revoke. The tenant comes only from verified membership.
 */
export const mobileDevicesRouter = Router({ mergeParams: true });

const viewers = requireTenantMembership(['owner', 'operator']);
const owners = requireTenantMembership(['owner']);

function scope(req: Request) {
  if (!req.tenant || !req.auth) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  return {
    businessId: req.tenant.businessId,
    mobileAppId: validateUuid(req.params.mobileAppId, 'mobileAppId'),
    actor: { userId: req.auth.user.id, requestId: req.requestId ?? null },
  };
}

const deviceNotFound = () => new HttpError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found.');

async function revokeAll(req: Request, res: Response, revokeDevice: boolean): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const { businessId, mobileAppId, actor } = scope(req);
  const deviceId = validateUuid(req.params.deviceId, 'deviceId');
  const reason: RevokeReason = revokeDevice ? 'device_revoked' : 'admin';
  const result = await revokeAllDeviceSessions({ businessId, mobileAppId, deviceId, reason, revokeDevice, actor });

  if (!result) throw deviceNotFound();

  logSecurityEvent({
    eventType: 'mobile.session_revoked', severity: 'info', businessId, actorUserId: actor.userId,
    requestId: actor.requestId, metadata: {},
  });
  res.status(200).json({ deviceId, deviceRevoked: result.deviceRevoked, revokedSessions: result.revokedSessions });
}

mobileDevicesRouter.get('/', viewers, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { businessId, mobileAppId } = scope(req);
  const devices = await listDevicesForApp(businessId, mobileAppId);

  if (!devices) throw new HttpError(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');

  res.status(200).json({
    devices: devices.map((device) => ({
      id: device.id,
      status: device.status,
      integrityStatus: device.integrityStatus,
      appVersionName: device.appVersionName,
      lastSeenAt: device.lastSeenAt ? device.lastSeenAt.toISOString() : null,
      revokedAt: device.revokedAt ? device.revokedAt.toISOString() : null,
      createdAt: device.createdAt.toISOString(),
      liveSessionCount: device.liveSessionCount,
    })),
  });
});

// Revoke the device permanently and every session it holds.
mobileDevicesRouter.post('/:deviceId/revoke', owners, (req, res) => revokeAll(req, res, true));
// Sign the device out everywhere but leave it able to authenticate again.
mobileDevicesRouter.post('/:deviceId/sessions/revoke', owners, (req, res) => revokeAll(req, res, false));

mobileDevicesRouter.delete('/:deviceId/sessions/:sessionId', owners, async (req, res) => {
  const { businessId, mobileAppId, actor } = scope(req);
  const revoked = await revokeDeviceSession({
    businessId,
    mobileAppId,
    deviceId: validateUuid(req.params.deviceId, 'deviceId'),
    sessionId: validateSessionIdParam(req.params.sessionId),
    reason: 'admin',
    actor,
  });

  if (!revoked) throw new HttpError(404, 'MOBILE_SESSION_NOT_FOUND', 'Session not found.');

  res.status(204).end();
});
