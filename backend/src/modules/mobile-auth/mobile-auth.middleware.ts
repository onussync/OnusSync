import type { NextFunction, Request, Response } from 'express';
import { authenticateAccessToken, sessionInvalid } from './mobile-auth.service.js';
import { parseBearerToken } from './mobile-auth.validation.js';

/**
 * Authenticate a mobile request by its opaque bearer access token and attach the verified session
 * to req.mobileSession. The tenant, app, device, and end user all come from the session row, never
 * from the request. Future mobile endpoints (chat, conversations) mount behind this middleware.
 */
export async function requireMobileSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const token = parseBearerToken(req.header('authorization'));

  if (!token) {
    next(sessionInvalid());
    return;
  }

  try {
    const session = await authenticateAccessToken(token);
    req.mobileSession = session;
    next();
  } catch (error) {
    next(error);
  }
}

export function requireSessionContext(req: Request) {
  if (!req.mobileSession) {
    throw sessionInvalid();
  }

  return req.mobileSession;
}
