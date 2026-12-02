import express, { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware, type RateLimitEvaluator } from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { hashToken } from '../../utils/tokens.js';
import {
  handleCreateWebConversation,
  handleCreateWebSession,
  handleGetWebConfig,
  handleGetWebConversation,
  handleListWebConversations,
  handleListWebMessages,
  handleLogoutWebSession,
  handleRefreshWebSession,
  handleRequestWebHandoff,
  handleReturnWebToAi,
  handleSendWebMessage,
} from './web.controller.js';
import { requireWebSession, webCors } from './web.middleware.js';
import { WEB_PUBLIC_APP_ID_PATTERN } from './web.validation.js';

export interface WebLimiters {
  ip: RequestHandler;
  app: RequestHandler;
  api: RequestHandler;
  message: RequestHandler;
}

export function createWebLimiters(
  overrides: { evaluator?: RateLimitEvaluator; isEnabled?: () => boolean } = {},
): WebLimiters {
  const shared = {
    windowSeconds: env.mobileRateLimitWindowSeconds,
    failClosed: env.redisRateLimitFailClosed,
    ...(overrides.evaluator ? { evaluator: overrides.evaluator } : {}),
    ...(overrides.isEnabled ? { isEnabled: overrides.isEnabled } : {}),
  };

  return {
    ip: createRateLimitMiddleware({
      ...shared,
      policyName: 'web_ip',
      maxRequests: env.mobileRateLimitIpMax * 4,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
    app: createRateLimitMiddleware({
      ...shared,
      policyName: 'web_app',
      maxRequests: env.mobileRateLimitAppMax,
      keyExtractor: (req) => {
        const bodyId = (req.body as { publicAppId?: unknown } | undefined)?.publicAppId;
        const queryId = req.query.publicAppId;
        const id = typeof bodyId === 'string' ? bodyId : typeof queryId === 'string' ? queryId : '';
        return WEB_PUBLIC_APP_ID_PATTERN.test(id) ? `app:${id}` : 'app:invalid';
      },
    }),
    api: createRateLimitMiddleware({
      ...shared,
      policyName: 'web_api',
      maxRequests: env.mobileApiRateLimitMax,
      keyExtractor: (req) => `u:${req.webSession?.webEndUserId ?? 'unknown'}`,
    }),
    message: createRateLimitMiddleware({
      ...shared,
      policyName: 'web_message',
      maxRequests: env.mobileMessageRateLimitMax,
      keyExtractor: (req) => `u:${req.webSession?.webEndUserId ?? 'unknown'}`,
    }),
  };
}

/**
 * Public Web SDK API mounted at /api/v1/web before the dashboard CORS middleware.
 * Uses webCors (credentials: false, Vary: Origin), 16kb JSON limit, and origin-bound
 * rotating bearer tokens (owa_ / owr_).
 */
export function createWebPublicRouter(limiters: WebLimiters = createWebLimiters()): Router {
  const router = Router();

  router.use(webCors);
  router.use(express.json({ limit: '16kb' }));

  router.get('/config', limiters.ip, limiters.app, handleGetWebConfig);
  router.post('/sessions', limiters.ip, limiters.app, handleCreateWebSession);
  router.post('/sessions/refresh', limiters.ip, limiters.app, handleRefreshWebSession);
  router.post('/logout', limiters.ip, requireWebSession, limiters.api, handleLogoutWebSession);

  router.post('/conversations', limiters.ip, requireWebSession, limiters.api, limiters.message, handleCreateWebConversation);
  router.get('/conversations', limiters.ip, requireWebSession, limiters.api, handleListWebConversations);
  router.get('/conversations/:conversationId', limiters.ip, requireWebSession, limiters.api, handleGetWebConversation);
  router.get('/conversations/:conversationId/messages', limiters.ip, requireWebSession, limiters.api, handleListWebMessages);
  router.post('/conversations/:conversationId/messages', limiters.ip, requireWebSession, limiters.api, limiters.message, handleSendWebMessage);
  router.post('/conversations/:conversationId/handoff', limiters.ip, requireWebSession, limiters.api, handleRequestWebHandoff);
  router.post('/conversations/:conversationId/handoff/return-to-ai', limiters.ip, requireWebSession, limiters.api, handleReturnWebToAi);

  router.use(notFound);
  return router;
}

export const webPublicRouter = createWebPublicRouter();
