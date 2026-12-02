import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { hashToken } from '../../utils/tokens.js';
import { tenantSuspendedError } from '../entitlements/entitlements.policy.js';
import { normalizeOrigin } from '../widget/widget.validation.js';
import { parseWebBearerToken } from './web.crypto.js';
import { findWebSessionByAccessTokenHash } from './web.repository.js';

const EXPOSED_HEADERS = 'Retry-After, X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset';

/**
 * CORS for the public Web SDK API (`/api/v1/web/*`). Mounted before the dashboard CORS allowlist.
 * Never allows credentials (no cookies); every request is authorized server-side against
 * `web_apps.allowed_origins` and origin-bound bearer tokens.
 */
export function webCors(req: Request, res: Response, next: NextFunction): void {
  const origin = normalizeOrigin(req.header('origin'));
  res.vary('Origin');
  res.set('Cache-Control', 'no-store');

  if (origin !== null) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Expose-Headers', EXPOSED_HEADERS);
  }

  if (req.method === 'OPTIONS') {
    if (origin !== null) {
      res.set('Access-Control-Allow-Methods', 'GET, POST');
      res.set(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Idempotency-Key, X-Refresh-Operation-Id, X-Request-Id',
      );
      res.set('Access-Control-Max-Age', '600');
    }

    res.status(204).end();
    return;
  }

  next();
}

export function requireWebOrigin(req: Request): string {
  const origin = normalizeOrigin(req.header('origin'));
  if (origin === null) {
    throw new HttpError(403, 'WEB_ORIGIN_DENIED', 'This website is not allowed to use the Web SDK.');
  }
  return origin;
}

export async function requireWebSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.set('Cache-Control', 'no-store');

  const token = parseWebBearerToken(req.header('authorization'));
  if (token === null) {
    next(new HttpError(401, 'WEB_SESSION_REQUIRED', 'A Web SDK session token is required.', { 'WWW-Authenticate': 'Bearer' }));
    return;
  }

  const session = await findWebSessionByAccessTokenHash(hashToken(token));

  if (session && !session.businessActive) {
    next(tenantSuspendedError());
    return;
  }

  if (!session || session.revoked) {
    next(new HttpError(401, 'WEB_SESSION_INVALID', 'The Web SDK session is not valid.', { 'WWW-Authenticate': 'Bearer' }));
    return;
  }

  if (session.webAppStatus !== 'active') {
    next(new HttpError(403, 'WEB_APP_DISABLED', 'This Web SDK application is disabled.'));
    return;
  }

  if (session.expired) {
    next(new HttpError(401, 'WEB_SESSION_EXPIRED', 'The Web SDK session has expired.', { 'WWW-Authenticate': 'Bearer' }));
    return;
  }

  const origin = normalizeOrigin(req.header('origin'));
  if (origin === null || origin !== session.origin || !session.allowedOrigins.includes(origin)) {
    next(new HttpError(403, 'WEB_ORIGIN_DENIED', 'This website is not allowed to use the Web SDK.'));
    return;
  }

  req.webSession = {
    sessionId: session.sessionId,
    businessId: session.businessId,
    webAppId: session.webAppId,
    webEndUserId: session.webEndUserId,
    origin: session.origin,
  };
  next();
}
