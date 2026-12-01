import type { NextFunction, Request, Response } from 'express';
import { findActivePlatformAdminByUserId } from '../modules/platform-admin/platform-admin.repository.js';
import { HttpError } from '../utils/http-error.js';

/**
 * Enforces that the authenticated user holds an active record in `platform_admins`.
 * Tenant membership (`business_members`) never grants platform-admin access.
 */
export async function requirePlatformAdmin(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.auth) {
    next(new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
    return;
  }

  const platformAdmin = await findActivePlatformAdminByUserId(req.auth.user.id);

  if (!platformAdmin || platformAdmin.status !== 'active') {
    next(new HttpError(403, 'PLATFORM_ACCESS_DENIED', 'Platform administrator access is required.'));
    return;
  }

  req.platformAdmin = {
    id: platformAdmin.id,
    userId: platformAdmin.userId,
    status: 'active',
  };

  next();
}

