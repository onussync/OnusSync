import { Router } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware } from '../../integrations/redis/rate-limiter.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  handleAcceptConversationHandoff,
  handleCreateConversation,
  handleCreateConversationTurn,
  handleDeleteConversation,
  handleGetConversation,
  handleListConversationMessages,
  handleListConversations,
  handlePostConversationMessage,
  handlePostOperatorMessage,
  handlePurgeConversation,
  handleReturnConversationToAi,
  handleUpdateConversationStatus,
} from './conversations.controller.js';

export const conversationsRouter = Router({ mergeParams: true });

conversationsRouter.get(
  '/',
  requireTenantMembership(['owner', 'operator']),
  handleListConversations,
);
conversationsRouter.post(
  '/',
  requireTenantMembership(['owner', 'operator']),
  handleCreateConversation,
);
conversationsRouter.get(
  '/:conversationId',
  requireTenantMembership(['owner', 'operator']),
  handleGetConversation,
);
conversationsRouter.patch(
  '/:conversationId',
  requireTenantMembership(['owner', 'operator']),
  handleUpdateConversationStatus,
);
conversationsRouter.delete(
  '/:conversationId',
  requireTenantMembership(['owner']),
  handleDeleteConversation,
);
conversationsRouter.post(
  '/:conversationId/purge',
  requireTenantMembership(['owner']),
  handlePurgeConversation,
);
conversationsRouter.get(
  '/:conversationId/messages',
  requireTenantMembership(['owner', 'operator']),
  handleListConversationMessages,
);
conversationsRouter.post(
  '/:conversationId/messages',
  requireTenantMembership(['owner', 'operator']),
  handlePostConversationMessage,
);
const aiTurnRateLimiter = createRateLimitMiddleware({
  policyName: 'ai_turn',
  maxRequests: env.redisRateLimitAiMax,
  windowSeconds: env.redisRateLimitAiWindowSeconds,
  failClosed: env.redisRateLimitFailClosed,
  keyExtractor: (req) => {
    const businessId = req.tenant?.businessId ?? 'unknown';
    const userId = req.auth?.user.id ?? 'unknown';
    return `t:${businessId}:u:${userId}`;
  },
});

conversationsRouter.post(
  '/:conversationId/turns',
  requireTenantMembership(['owner', 'operator']),
  aiTurnRateLimiter,
  handleCreateConversationTurn,
);
conversationsRouter.post(
  '/:conversationId/handoff/accept',
  requireTenantMembership(['owner', 'operator']),
  handleAcceptConversationHandoff,
);
conversationsRouter.post(
  '/:conversationId/operator-messages',
  requireTenantMembership(['owner', 'operator']),
  handlePostOperatorMessage,
);
conversationsRouter.post(
  '/:conversationId/handoff/return-to-ai',
  requireTenantMembership(['owner', 'operator']),
  handleReturnConversationToAi,
);

