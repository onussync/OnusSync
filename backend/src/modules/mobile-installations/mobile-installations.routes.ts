import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.js';
import {
  createRateLimitMiddleware,
  type RateLimitEvaluator,
} from '../../integrations/redis/rate-limiter.js';
import { hashToken } from '../../utils/tokens.js';
import { notFound } from '../../middlewares/not-found.js';
import { handleCreateChallenge, handleRegisterInstallation } from './mobile-installations.controller.js';
import { PUBLIC_APP_ID_PATTERN } from './mobile-installations.validation.js';

/**
 * Per-client-IP and per-app limiters. Both apply to the unauthenticated challenge and
 * registration endpoints; the app limiter key only uses a well-formed public app ID so an
 * attacker cannot mint unlimited distinct keys with garbage values.
 */
export function createInstallationRateLimiters(
  overrides: { evaluator?: RateLimitEvaluator; isEnabled?: () => boolean } = {},
): RequestHandler[] {
  const shared = {
    windowSeconds: env.mobileRateLimitWindowSeconds,
    failClosed: env.redisRateLimitFailClosed,
    ...(overrides.evaluator ? { evaluator: overrides.evaluator } : {}),
    ...(overrides.isEnabled ? { isEnabled: overrides.isEnabled } : {}),
  };

  return [
    createRateLimitMiddleware({
      ...shared,
      policyName: 'mobile_install_ip',
      maxRequests: env.mobileRateLimitIpMax,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
    createRateLimitMiddleware({
      ...shared,
      policyName: 'mobile_install_app',
      maxRequests: env.mobileRateLimitAppMax,
      keyExtractor: (req) => {
        const id = (req.body as { publicAppId?: unknown } | undefined)?.publicAppId;
        return typeof id === 'string' && PUBLIC_APP_ID_PATTERN.test(id) ? `app:${id}` : 'app:invalid';
      },
    }),
  ];
}

/** Public Android installation API, mounted at /api/v1/mobile/installations (no staff auth or CSRF). */
export function createMobileInstallationsRouter(limiters: RequestHandler[] = createInstallationRateLimiters()): Router {
  const router = Router();

  router.post('/challenges', ...limiters, handleCreateChallenge);
  router.post('/', ...limiters, handleRegisterInstallation);
  router.use(notFound);

  return router;
}

export const mobileInstallationsRouter = createMobileInstallationsRouter();
