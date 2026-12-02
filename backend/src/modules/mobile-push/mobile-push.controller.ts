import type { Request, Response } from 'express';
import { requireSessionContext } from '../mobile-auth/mobile-auth.middleware.js';
import {
  getPushStatus, registerPushToken, setPushPreferences, unregisterPushToken,
} from './mobile-push.service.js';
import { validateEmptyBody, validatePreferencesBody, validateRegisterTokenBody } from './mobile-push.validation.js';

const requestIdOf = (req: Request): string | null => req.requestId ?? null;

export async function handleRegisterToken(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const result = await registerPushToken(session, validateRegisterTokenBody(req.body), requestIdOf(req));

  res.status(result.outcome === 'registered' ? 201 : 200).json({ status: result.outcome, preferences: result.preferences });
}

export async function handleGetToken(req: Request, res: Response): Promise<void> {
  const registration = await getPushStatus(requireSessionContext(req));

  res.status(200).json({
    registered: registration.registered,
    preferences: registration.preferences,
    lastRegisteredAt: registration.lastRegisteredAt ? registration.lastRegisteredAt.toISOString() : null,
  });
}

export async function handleUpdatePreferences(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const preferences = await setPushPreferences(session, validatePreferencesBody(req.body), requestIdOf(req));

  res.status(200).json({ preferences });
}

export async function handleUnregisterToken(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  validateEmptyBody(req.body);
  await unregisterPushToken(session, requestIdOf(req));

  res.status(204).end();
}
