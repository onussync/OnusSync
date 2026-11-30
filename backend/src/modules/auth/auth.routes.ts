import { Router } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware } from '../../integrations/redis/rate-limiter.js';
import { requireAuth, requireCsrf } from '../../middlewares/auth.js';
import { handleGetMe, handleLogin, handleLogout } from './auth.controller.js';

export const authRouter = Router();

const loginRateLimiter = createRateLimitMiddleware({
  policyName: 'auth_login',
  maxRequests: env.redisRateLimitLoginMax,
  windowSeconds: env.redisRateLimitLoginWindowSeconds,
  failClosed: env.redisRateLimitFailClosed,
  keyExtractor: (req) => `ip:${(req.ip || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_')}`,
});

authRouter.post('/login', loginRateLimiter, handleLogin);
authRouter.post('/logout', requireAuth, requireCsrf, handleLogout);
authRouter.get('/me', requireAuth, handleGetMe);

