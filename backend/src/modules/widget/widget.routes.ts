import express, { Router } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware } from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { requireGlobalWidgetAvailability } from '../../middlewares/platform-settings.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  handleCreateVisitorConversation,
  handleCreateVisitorSession,
  handleCreateVisitorTurn,
  handleCreateWidgetInstallation,
  handleGetVisitorConversation,
  handleGetWidgetInstallation,
  handleListVisitorMessages,
  handleListWidgetInstallations,
  handlePostVisitorMessage,
  handleRequestVisitorHandoff,
  handleUpdateWidgetInstallation,
  handleVisitorReturnToAi,
} from './widget.controller.js';
import { requireVisitorSession, widgetCors } from './widget.middleware.js';

/** Staff installation configuration, mounted under /businesses/:businessId (auth + CSRF apply). */
export const widgetInstallationsRouter = Router({ mergeParams: true });

widgetInstallationsRouter.get('/', requireTenantMembership(['owner', 'operator']), handleListWidgetInstallations);
widgetInstallationsRouter.post('/', requireTenantMembership(['owner']), handleCreateWidgetInstallation);
widgetInstallationsRouter.get(
  '/:installationId',
  requireTenantMembership(['owner', 'operator']),
  handleGetWidgetInstallation,
);
widgetInstallationsRouter.patch(
  '/:installationId',
  requireTenantMembership(['owner']),
  handleUpdateWidgetInstallation,
);

// Short-burst limiter per visitor session when Redis rate limiting is enabled; the durable
// per-session turn quota in PostgreSQL applies regardless.
const visitorTurnRateLimiter = createRateLimitMiddleware({
  policyName: 'widget_turn',
  maxRequests: env.redisRateLimitAiMax,
  windowSeconds: env.redisRateLimitAiWindowSeconds,
  failClosed: env.redisRateLimitFailClosed,
  keyExtractor: (req) => `i:${req.visitor?.installationId ?? 'unknown'}:s:${req.visitor?.sessionId ?? 'unknown'}`,
});

/**
 * Public visitor API mounted at /api/v1/widget before the dashboard CORS middleware. It has its
 * own CORS policy, a small JSON body limit, and no cookie or staff authentication.
 */
export const widgetPublicRouter = Router();

widgetPublicRouter.use(widgetCors);
widgetPublicRouter.use(express.json({ limit: '16kb' }));
widgetPublicRouter.use(requireGlobalWidgetAvailability);

widgetPublicRouter.post('/sessions', handleCreateVisitorSession);
widgetPublicRouter.post('/conversations', requireVisitorSession, handleCreateVisitorConversation);
widgetPublicRouter.get('/conversations/:conversationId', requireVisitorSession, handleGetVisitorConversation);
widgetPublicRouter.get(
  '/conversations/:conversationId/messages',
  requireVisitorSession,
  handleListVisitorMessages,
);
widgetPublicRouter.post(
  '/conversations/:conversationId/messages',
  requireVisitorSession,
  visitorTurnRateLimiter,
  handlePostVisitorMessage,
);
widgetPublicRouter.post(
  '/conversations/:conversationId/handoff',
  requireVisitorSession,
  handleRequestVisitorHandoff,
);
widgetPublicRouter.post(
  '/conversations/:conversationId/handoff/return-to-ai',
  requireVisitorSession,
  handleVisitorReturnToAi,
);
widgetPublicRouter.post(
  '/conversations/:conversationId/turns',
  requireVisitorSession,
  visitorTurnRateLimiter,
  handleCreateVisitorTurn,
);
// Terminate here so unknown widget paths never fall through to the dashboard CORS policy.
widgetPublicRouter.use(notFound);
