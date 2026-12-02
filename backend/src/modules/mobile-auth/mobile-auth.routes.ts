import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.js';
import {
  createRateLimitMiddleware,
  type RateLimitEvaluator,
} from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { hashToken } from '../../utils/tokens.js';
import { PUBLIC_APP_ID_PATTERN } from '../mobile-installations/mobile-installations.validation.js';
import {
  handleCreateAuthChallenge,
  handleCreateSession,
  handleListSessions,
  handleLogout,
  handleLogoutAll,
  handleRefreshSession,
  handleRevokeSession,
} from './mobile-auth.controller.js';
import { requireMobileSession } from './mobile-auth.middleware.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MobileAuthLimiters {
  ip: RequestHandler;
  app: RequestHandler;
  device: RequestHandler;
}

/**
 * Per-client-IP, per-app, and per-device limiters. Keys only use well-formed values, so an
 * attacker cannot mint unlimited distinct buckets with garbage identifiers.
 */
export function createMobileAuthLimiters(
  overrides: { evaluator?: RateLimitEvaluator; isEnabled?: () => boolean } = {},
): MobileAuthLimiters {
  const shared = {
    windowSeconds: env.mobileRateLimitWindowSeconds,
    failClosed: env.redisRateLimitFailClosed,
    ...(overrides.evaluator ? { evaluator: overrides.evaluator } : {}),
    ...(overrides.isEnabled ? { isEnabled: overrides.isEnabled } : {}),
  };
  const bodyField = (req: { body?: unknown }, field: string): unknown => (req.body as Record<string, unknown> | undefined)?.[field];

  return {
    ip: createRateLimitMiddleware({
      ...shared,
      policyName: 'mobile_auth_ip',
      maxRequests: env.mobileRateLimitIpMax,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
    app: createRateLimitMiddleware({
      ...shared,
      policyName: 'mobile_auth_app',
      maxRequests: env.mobileRateLimitAppMax,
      keyExtractor: (req) => {
        const id = bodyField(req, 'publicAppId');
        return typeof id === 'string' && PUBLIC_APP_ID_PATTERN.test(id) ? `app:${id}` : 'app:invalid';
      },
    }),
    device: createRateLimitMiddleware({
      ...shared,
      policyName: 'mobile_auth_device',
      maxRequests: env.mobileRateLimitIpMax,
      keyExtractor: (req) => {
        const id = bodyField(req, 'deviceId');
        return typeof id === 'string' && UUID_PATTERN.test(id) ? `device:${id.toLowerCase()}` : 'device:invalid';
      },
    }),
  };
}

/** Public Android auth API, mounted at /api/v1/mobile/auth (no staff auth or CSRF). */
export function createMobileAuthRouter(limiters: MobileAuthLimiters = createMobileAuthLimiters()): Router {
  const router = Router();

  // Unauthenticated: authorized by device proof of possession or by the refresh token itself.
  router.post('/challenges', limiters.ip, limiters.app, limiters.device, handleCreateAuthChallenge);
  router.post('/sessions', limiters.ip, limiters.app, limiters.device, handleCreateSession);
  router.post('/sessions/refresh', limiters.ip, limiters.app, handleRefreshSession);

  // Authenticated by a live access token; each acts only on the calling device's own sessions.
  router.get('/sessions', limiters.ip, requireMobileSession, handleListSessions);
  router.delete('/sessions/:sessionId', limiters.ip, requireMobileSession, handleRevokeSession);
  router.post('/logout', limiters.ip, requireMobileSession, handleLogout);
  router.post('/logout-all', limiters.ip, requireMobileSession, handleLogoutAll);
  router.use(notFound);

  return router;
}

export const mobileAuthRouter = createMobileAuthRouter();
