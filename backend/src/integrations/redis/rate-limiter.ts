import type { NextFunction, Request, Response } from 'express';
import { env } from '../../config/env.js';
import { HttpError } from '../../utils/http-error.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import { getRedisClient, isRedisEnabled, withRedisTimeout } from './redis.js';

// Atomic fixed-window rate limiter: increments counter and sets millisecond TTL only on creation.
const FIXED_WINDOW_RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttlMs = redis.call('PTTL', KEYS[1])
if ttlMs < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttlMs = tonumber(ARGV[1])
end
return { current, ttlMs }
`;

const SAFE_SCOPE_SEGMENT = /^[A-Za-z0-9._:-]{1,128}$/;

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimitEvaluator {
  consume(key: string, maxRequests: number, windowSeconds: number): Promise<RateLimitDecision>;
}

export function buildRateLimitKey(options: {
  policyName: string;
  scopeKey: string;
  prefix?: string;
}): string {
  const prefix = options.prefix ?? env.redisKeyPrefix;
  if (!SAFE_SCOPE_SEGMENT.test(options.policyName) || !SAFE_SCOPE_SEGMENT.test(options.scopeKey)) {
    throw new Error('Invalid rate-limit key segment.');
  }
  return `${prefix}:node:v1:rl:${options.policyName}:${options.scopeKey}`;
}

export const redisRateLimitEvaluator: RateLimitEvaluator = {
  async consume(key: string, maxRequests: number, windowSeconds: number): Promise<RateLimitDecision> {
    const client = await getRedisClient();
    if (!client) {
      throw new Error('Redis client unavailable.');
    }

    const windowMs = windowSeconds * 1000;
    const rawResult = await withRedisTimeout(
      client.eval(FIXED_WINDOW_RATE_LIMIT_LUA, {
        keys: [key],
        arguments: [String(windowMs)],
      }),
    );

    if (!Array.isArray(rawResult) || rawResult.length < 2) {
      throw new Error('Unexpected rate-limit script response.');
    }

    const current = Number(rawResult[0]);
    const ttlMs = Math.max(1, Number(rawResult[1]));
    const retryAfterSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    const remaining = Math.max(0, maxRequests - current);

    return {
      allowed: current <= maxRequests,
      limit: maxRequests,
      remaining,
      retryAfterSeconds,
    };
  },
};

export interface RateLimitMiddlewareOptions {
  policyName: string;
  maxRequests: number;
  windowSeconds: number;
  failClosed: boolean;
  keyExtractor: (req: Request) => string;
  isEnabled?: () => boolean;
  evaluator?: RateLimitEvaluator;
}

export function createRateLimitMiddleware(options: RateLimitMiddlewareOptions) {
  const evaluator = options.evaluator ?? redisRateLimitEvaluator;
  const checkEnabled =
    options.isEnabled ?? (() => isRedisEnabled() && env.redisRateLimitEnabled);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!checkEnabled()) {
      next();
      return;
    }

    let key: string;
    try {
      key = buildRateLimitKey({
        policyName: options.policyName,
        scopeKey: options.keyExtractor(req),
      });
    } catch {
      next(new HttpError(400, 'INVALID_RATE_LIMIT_SCOPE', 'Invalid request scope.'));
      return;
    }

    try {
      const decision = await evaluator.consume(
        key,
        options.maxRequests,
        options.windowSeconds,
      );

      res.set('X-RateLimit-Limit', String(decision.limit));
      res.set('X-RateLimit-Remaining', String(decision.remaining));
      res.set('X-RateLimit-Reset', String(decision.retryAfterSeconds));

      if (!decision.allowed) {
        logSecurityEvent({
          eventType: 'security.rate_limited',
          severity: 'warning',
          businessId: req.tenant?.businessId,
          actorUserId: req.auth?.user.id,
          requestId: req.requestId,
          metadata: { policy: options.policyName, limit: decision.limit },
        });
        res.set('Retry-After', String(decision.retryAfterSeconds));
        next(
          new HttpError(
            429,
            'RATE_LIMIT_EXCEEDED',
            'Too many requests. Please retry after the indicated interval.',
          ),
        );
        return;
      }

      next();
    } catch {
      if (options.failClosed) {
        res.set('Retry-After', '5');
        next(
          new HttpError(
            503,
            'RATE_LIMIT_UNAVAILABLE',
            'Rate limiting service is temporarily unavailable.',
          ),
        );
        return;
      }

      console.warn(`Rate limiter degraded open for policy ${options.policyName}.`);
      next();
    }
  };
}
