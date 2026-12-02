import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { hashToken } from '../../utils/tokens.js';
import { tenantSuspendedError } from '../entitlements/entitlements.policy.js';
import { findVisitorSessionByTokenHash } from './widget.repository.js';
import { normalizeOrigin, parseVisitorBearerToken } from './widget.validation.js';

const EXPOSED_HEADERS = 'Retry-After, X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset';

/**
 * CORS for the public widget API, which runs on customer websites. The global dashboard CORS
 * allowlist does not apply here. Any well-formed origin may pass the browser preflight because
 * no cookies are used (credentials are never allowed) and every real request is authorized
 * server-side: the bootstrap checks the installation's origin allowlist and later requests
 * check the token and its bound origin. CORS is a browser courtesy, not an identity check.
 */
export function widgetCors(req: Request, res: Response, next: NextFunction): void {
  const origin = normalizeOrigin(req.header('origin'));
  res.vary('Origin');

  if (origin !== null) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Expose-Headers', EXPOSED_HEADERS);
  }

  if (req.method === 'OPTIONS') {
    if (origin !== null) {
      res.set('Access-Control-Allow-Methods', 'GET, POST');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Request-Id');
      res.set('Access-Control-Max-Age', '600');
    }

    res.status(204).end();
    return;
  }

  next();
}

/** The normalized request Origin, required on every widget call. */
export function requireRequestOrigin(req: Request): string {
  const origin = normalizeOrigin(req.header('origin'));

  if (origin === null) {
    throw new HttpError(403, 'WIDGET_ORIGIN_DENIED', 'This website is not allowed to use the widget.');
  }

  return origin;
}

/**
 * Authenticate a visitor bearer token. The session must exist, be unrevoked and unexpired, and
 * belong to an active installation; the request origin must equal the origin the session was
 * issued to and still be on the installation allowlist.
 */
export async function requireVisitorSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.set('Cache-Control', 'no-store');

  const token = parseVisitorBearerToken(req.header('authorization'));

  if (token === null) {
    next(new HttpError(401, 'VISITOR_SESSION_REQUIRED', 'A visitor session token is required.'));
    return;
  }

  const session = await findVisitorSessionByTokenHash(hashToken(token));

  // Mobile 02: a suspended tenant's sessions are refused with the same code staff routes use,
  // checked before revocation so the widget can show "unavailable" instead of re-bootstrapping.
  if (session && !session.businessActive) {
    next(tenantSuspendedError());
    return;
  }

  if (!session || session.revoked || !session.installationActive) {
    next(new HttpError(401, 'VISITOR_SESSION_INVALID', 'The visitor session is not valid.'));
    return;
  }

  if (session.expired) {
    next(new HttpError(401, 'VISITOR_SESSION_EXPIRED', 'The visitor session has expired.'));
    return;
  }

  const origin = normalizeOrigin(req.header('origin'));

  if (origin === null || origin !== session.origin || !session.allowedOrigins.includes(origin)) {
    next(new HttpError(403, 'WIDGET_ORIGIN_DENIED', 'This website is not allowed to use the widget.'));
    return;
  }

  req.visitor = {
    sessionId: session.sessionId,
    businessId: session.businessId,
    installationId: session.installationId,
    assistantId: session.assistantId,
    origin: session.origin,
    expiresAt: session.expiresAt,
  };
  next();
}
