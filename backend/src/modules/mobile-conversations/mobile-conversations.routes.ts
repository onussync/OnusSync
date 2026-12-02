import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.js';
import {
  createRateLimitMiddleware,
  type RateLimitEvaluator,
} from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { hashToken } from '../../utils/tokens.js';
import { requireMobileSession } from '../mobile-auth/mobile-auth.middleware.js';
import {
  handleCreateConversation,
  handleGetConversation,
  handleListConversations,
  handleListMessages,
  handleRequestHandoff,
  handleReturnToAi,
  handleSendMessage,
} from './mobile-conversations.controller.js';

export interface MobileConversationLimiters {
  /** Before authentication, per client IP: bounds token-lookup load from unauthenticated callers. */
  ip: RequestHandler;
  /** Every authenticated request, per end user. */
  api: RequestHandler;
  /** AI-backed message sends and conversation creation, per end user (stricter). */
  message: RequestHandler;
}

/**
 * Limiters are keyed on the verified end user ID from the session (never a client value), so
 * one user cannot exhaust another's allowance and garbage identifiers cannot mint buckets. They
 * run after requireMobileSession and use Redis when rate limiting is enabled; the plan's AI
 * limits, the per-user conversation cap and the per-conversation message cap are enforced in
 * PostgreSQL regardless.
 */
export function createMobileConversationLimiters(
  overrides: { evaluator?: RateLimitEvaluator; isEnabled?: () => boolean } = {},
): MobileConversationLimiters {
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
      policyName: 'mobile_conv_ip',
      // Generous: many real users can share one carrier-grade NAT address.
      maxRequests: env.mobileApiRateLimitMax * 4,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
    api: createRateLimitMiddleware({ ...shared, policyName: 'mobile_conv_api', maxRequests: env.mobileApiRateLimitMax }),
    message: createRateLimitMiddleware({ ...shared, policyName: 'mobile_conv_message', maxRequests: env.mobileMessageRateLimitMax }),
  };
}

/** Mobile conversation API, mounted at /api/v1/mobile/conversations behind device-session auth. */
export function createMobileConversationsRouter(
  limiters: MobileConversationLimiters = createMobileConversationLimiters(),
): Router {
  const router = Router();

  router.use(limiters.ip, requireMobileSession, limiters.api);

  router.post('/', limiters.message, handleCreateConversation);
  router.get('/', handleListConversations);
  router.get('/:conversationId', handleGetConversation);
  router.get('/:conversationId/messages', handleListMessages);
  router.post('/:conversationId/messages', limiters.message, handleSendMessage);
  router.post('/:conversationId/handoff', handleRequestHandoff);
  router.post('/:conversationId/handoff/return-to-ai', handleReturnToAi);
  router.use(notFound);

  return router;
}

export const mobileConversationsRouter = createMobileConversationsRouter();
