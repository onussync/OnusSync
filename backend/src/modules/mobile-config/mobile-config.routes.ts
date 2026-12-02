import { Router, type Request, type RequestHandler, type Response } from 'express';
import { env } from '../../config/env.js';
import { createRateLimitMiddleware, type RateLimitEvaluator } from '../../integrations/redis/rate-limiter.js';
import { notFound } from '../../middlewares/not-found.js';
import { HttpError } from '../../utils/http-error.js';
import { hashToken } from '../../utils/tokens.js';
import { tenantSuspendedError } from '../entitlements/entitlements.policy.js';
import { normalizeStoredConfig, resolveMobileUiConfig } from '../mobile-apps/mobile-apps.validation.js';
import { findMobileAppByPublicId } from '../mobile-installations/mobile-installations.repository.js';
import { PUBLIC_APP_ID_PATTERN } from '../mobile-installations/mobile-installations.validation.js';
import { getMobileUiPlatformDefaults } from '../platform-admin/settings.service.js';

export function createMobileConfigRateLimiters(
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
      policyName: 'mobile_config_ip',
      maxRequests: env.mobileRateLimitIpMax,
      keyExtractor: (req) => `ip:${hashToken(req.ip ?? 'unknown').slice(0, 32)}`,
    }),
  ];
}

export async function handleGetMobileConfig(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const publicAppId = req.query.publicAppId;

  if (typeof publicAppId !== 'string' || !PUBLIC_APP_ID_PATTERN.test(publicAppId)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'publicAppId query parameter is required and must be a valid public app ID.');
  }

  const app = await findMobileAppByPublicId(publicAppId);

  if (!app) {
    throw new HttpError(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');
  }

  if (!app.businessActive) {
    throw tenantSuspendedError();
  }

  if (app.status !== 'active') {
    throw new HttpError(403, 'MOBILE_APP_DISABLED', 'This mobile app is disabled.');
  }

  const platformDefaults = await getMobileUiPlatformDefaults();
  const storedConfig = normalizeStoredConfig(app.config);
  const ui = resolveMobileUiConfig(platformDefaults, storedConfig.ui);

  // Never expose businessId, assistantId, androidPackageName, or internal secrets.
  res.status(200).json({
    publicAppId: app.publicAppId,
    ui,
  });
}

export function createMobileConfigRouter(limiters: RequestHandler[] = createMobileConfigRateLimiters()): Router {
  const router = Router();
  router.get('/', ...limiters, handleGetMobileConfig);
  router.use(notFound);
  return router;
}

export const mobileConfigRouter = createMobileConfigRouter();

