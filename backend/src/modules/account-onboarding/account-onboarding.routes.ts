import { Router } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware, redisRateLimitEvaluator, type RateLimitEvaluator } from '../../integrations/redis/rate-limiter.js';
import { isRedisEnabled } from '../../integrations/redis/redis.js';
import { requireAuth, requireCsrf } from '../../middlewares/auth.js';
import { requirePlatformAdmin } from '../../middlewares/platform-admin.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  acceptInvitationHandler,
  activateStaffHandler,
  createBusinessOwnerInvitationHandler,
  deactivateStaffHandler,
  getPlatformBusinessAccountsHandler,
  getStaffAccountsHandler,
  inviteStaffHandler,
  resendInvitationHandler,
  revokeInvitationHandler,
} from './account-onboarding.controller.js';

const memoryWindows = new Map<string, { count: number; resetAt: number }>();
const memoryRateLimitEvaluator: RateLimitEvaluator = {
  async consume(key, maxRequests, windowSeconds) {
    const now = Date.now();
    if (memoryWindows.size > 10_000) {
      for (const [windowKey, value] of memoryWindows) if (value.resetAt <= now) memoryWindows.delete(windowKey);
    }
    const current = memoryWindows.get(key);
    const window = !current || current.resetAt <= now
      ? { count: 1, resetAt: now + windowSeconds * 1000 }
      : { count: current.count + 1, resetAt: current.resetAt };
    memoryWindows.set(key, window);
    const retryAfterSeconds = Math.max(1, Math.ceil((window.resetAt - now) / 1000));
    return {
      allowed: window.count <= maxRequests,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - window.count),
      retryAfterSeconds,
    };
  },
};
const accountRateLimitEvaluator: RateLimitEvaluator = {
  consume: (...args) => isRedisEnabled()
    ? redisRateLimitEvaluator.consume(...args)
    : memoryRateLimitEvaluator.consume(...args),
};

function rateLimit(policyName: string, maxRequests: number, keyExtractor: (req: import('express').Request) => string) {
  return createRateLimitMiddleware({
    policyName,
    maxRequests,
    windowSeconds: 60,
    failClosed: env.redisRateLimitFailClosed,
    isEnabled: () => true,
    evaluator: accountRateLimitEvaluator,
    keyExtractor,
  });
}

const byIp = (req: import('express').Request) => `ip:${(req.ip || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_')}`;
const byActor = (req: import('express').Request) => `user:${req.auth?.user.id ?? 'anonymous'}`;

export const invitationPublicRouter = Router();
invitationPublicRouter.post('/accept', rateLimit('invitation_accept', 10, byIp), acceptInvitationHandler);

export const accountStaffRouter = Router();
accountStaffRouter.use(requireAuth, requireCsrf);
accountStaffRouter.get('/:businessId/staff', requireTenantMembership(['owner']), getStaffAccountsHandler);
accountStaffRouter.post('/:businessId/staff/invitations', requireTenantMembership(['owner']), rateLimit('staff_invite', 5, byActor), inviteStaffHandler);
accountStaffRouter.post('/:businessId/staff/invitations/:invitationId/resend', requireTenantMembership(['owner']), rateLimit('staff_invite_resend', 5, byActor), resendInvitationHandler);
accountStaffRouter.post('/:businessId/staff/invitations/:invitationId/revoke', requireTenantMembership(['owner']), revokeInvitationHandler);
accountStaffRouter.post('/:businessId/staff/:membershipId/activate', requireTenantMembership(['owner']), activateStaffHandler);
accountStaffRouter.post('/:businessId/staff/:membershipId/deactivate', requireTenantMembership(['owner']), deactivateStaffHandler);

export const platformAccountsRouter = Router();
platformAccountsRouter.use(requireAuth, requireCsrf, requirePlatformAdmin);
platformAccountsRouter.post('/', rateLimit('platform_account_create', 5, byActor), createBusinessOwnerInvitationHandler);
platformAccountsRouter.get('/:businessId', getPlatformBusinessAccountsHandler);
platformAccountsRouter.post('/:businessId/invitations/:invitationId/resend', rateLimit('platform_invite_resend', 5, byActor), resendInvitationHandler);
platformAccountsRouter.post('/:businessId/invitations/:invitationId/revoke', revokeInvitationHandler);
