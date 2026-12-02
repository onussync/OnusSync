import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.js';
import {
  createRateLimitMiddleware,
  type RateLimitEvaluator,
} from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import { hashToken } from '../../utils/tokens.js';
import { requireMobileSession } from '../mobile-auth/mobile-auth.middleware.js';
import {
  handleCreateIdentityKey,
  handleCreateNonce,
  handleGetIdentity,
  handleLink,
  handleListIdentityKeys,
  handleRevokeIdentityKey,
  handleUnlink,
} from './mobile-identity.controller.js';

export interface MobileIdentityLimiters {
  ip: RequestHandler;
  api: RequestHandler;
  /** Nonce, link and unlink: strict, per verified end user. */
  change: RequestHandler;
}

export function createMobileIdentityLimiters(
  overrides: { evaluator?: RateLimitEvaluator; isEnabled?: () => boolean } = {},
): MobileIdentityLimiters {
  const shared = {
    windowSeconds: env.mobileRateLimitWindowSeconds,
    failClosed: env.redisRateLimitFailClosed,
    keyExtractor: (req: { mobileSession?: { mobileEndUserId: string } }) => `u:${req.mobileSession?.mobileEndUserId ?? 'unknown'}`,
    ...(overrides.evaluator ? { evaluator: overrides.evaluator } : {}),
    ...(overrides.isEnabled ? { isEnabled: overrides.isEnabled } : {}),
  };

  return {
    ip: createRateLimitMiddleware({
      ...shared,
      policyName: 'mobile_identity_ip',
      maxRequests: env.mobileApiRateLimitMax * 4,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
    api: createRateLimitMiddleware({ ...shared, policyName: 'mobile_identity_api', maxRequests: env.mobileApiRateLimitMax }),
    change: createRateLimitMiddleware({ ...shared, policyName: 'mobile_identity_change', maxRequests: env.mobileMessageRateLimitMax }),
  };
}

/** Mobile identity API, mounted at /api/v1/mobile/identity behind device-session auth. */
export function createMobileIdentityRouter(limiters: MobileIdentityLimiters = createMobileIdentityLimiters()): Router {
  const router = Router();

  router.use(limiters.ip, requireMobileSession, limiters.api);
  router.get('/', handleGetIdentity);
  router.post('/nonces', limiters.change, handleCreateNonce);
  router.post('/link', limiters.change, handleLink);
  router.post('/unlink', limiters.change, handleUnlink);
  router.use(notFound);

  return router;
}

export const mobileIdentityRouter = createMobileIdentityRouter();

/**
 * Staff management of identity verification keys, mounted under
 * /businesses/:businessId/mobile-apps/:mobileAppId/identity-keys, so staff authentication, CSRF and
 * tenant membership checks already apply. Owners and operators may view; only owners may change.
 */
export const mobileIdentityKeysRouter = Router({ mergeParams: true });

const viewers = requireTenantMembership(['owner', 'operator']);
const owners = requireTenantMembership(['owner']);

mobileIdentityKeysRouter.get('/', viewers, handleListIdentityKeys);
mobileIdentityKeysRouter.post('/', owners, handleCreateIdentityKey);
mobileIdentityKeysRouter.delete('/:keyId', owners, handleRevokeIdentityKey);
