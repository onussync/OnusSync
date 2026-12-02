import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware, type RateLimitEvaluator } from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { hashToken } from '../../utils/tokens.js';
import { requireMobileSession } from '../mobile-auth/mobile-auth.middleware.js';
import { handleGetToken, handleRegisterToken, handleUnregisterToken, handleUpdatePreferences } from './mobile-push.controller.js';

export interface MobilePushLimiters {
  /** Before authentication, per client IP: bounds token-lookup load from unauthenticated callers. */
  ip: RequestHandler;
  /** Authenticated requests, per verified device (never a client-supplied value). */
  device: RequestHandler;
}

export function createMobilePushLimiters(overrides: { evaluator?: RateLimitEvaluator; isEnabled?: () => boolean } = {}): MobilePushLimiters {
  const shared = {
    windowSeconds: env.mobileRateLimitWindowSeconds,
    failClosed: env.redisRateLimitFailClosed,
    ...(overrides.evaluator ? { evaluator: overrides.evaluator } : {}),
    ...(overrides.isEnabled ? { isEnabled: overrides.isEnabled } : {}),
  };

  return {
    ip: createRateLimitMiddleware({
      ...shared, policyName: 'mobile_push_ip', maxRequests: env.mobilePushRateLimitMax * 4,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
    device: createRateLimitMiddleware({
      ...shared, policyName: 'mobile_push_device', maxRequests: env.mobilePushRateLimitMax,
      keyExtractor: (req) => `d:${req.mobileSession?.mobileDeviceId ?? 'unknown'}`,
    }),
  };
}

/** Push token API, mounted at /api/v1/mobile/push behind device-session auth. */
export function createMobilePushRouter(limiters: MobilePushLimiters = createMobilePushLimiters()): Router {
  const router = Router();

  router.use(limiters.ip, requireMobileSession, limiters.device);
  router.put('/token', handleRegisterToken);
  router.get('/token', handleGetToken);
  router.delete('/token', handleUnregisterToken);
  router.patch('/preferences', handleUpdatePreferences);
  router.use(notFound);

  return router;
}

export const mobilePushRouter = createMobilePushRouter();
