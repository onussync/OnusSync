import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { requireSessionContext } from './mobile-auth.middleware.js';
import {
  authenticateDevice,
  issueAuthChallenge,
  listOwnSessions,
  logoutAllOwnSessions,
  refreshSession,
  revokeOwnDeviceSession,
  type IssuedSession,
  type SessionActor,
} from './mobile-auth.service.js';
import {
  validateAuthChallengeRequest,
  validateCreateSession,
  validateRefreshSession,
  validateRefreshOperationId,
  validateSessionIdParam,
} from './mobile-auth.validation.js';

function actorOf(req: Request): SessionActor {
  const session = requireSessionContext(req);

  return {
    businessId: session.businessId,
    mobileAppId: session.mobileAppId,
    mobileDeviceId: session.mobileDeviceId,
    requestId: req.requestId ?? null,
  };
}

function serializeSession(session: IssuedSession) {
  return {
    sessionId: session.sessionId,
    tokenType: session.tokenType,
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
    refreshToken: session.refreshToken,
    refreshTokenExpiresAt: session.refreshTokenExpiresAt.toISOString(),
    refreshOperationId: session.refreshOperationId,
  };
}

export async function handleCreateAuthChallenge(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const result = await issueAuthChallenge(validateAuthChallengeRequest(req.body), req.requestId ?? null);

  res.status(201).json({
    challengeId: result.challengeId,
    challenge: result.challenge,
    expiresAt: result.expiresAt.toISOString(),
    signing: result.signing,
  });
}

export async function handleCreateSession(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const session = await authenticateDevice(validateCreateSession(req.body), req.requestId ?? null);

  res.status(201).json({ session: serializeSession(session) });
}

export async function handleRefreshSession(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const operationId = validateRefreshOperationId(req.header('x-refresh-operation-id'));
  const session = await refreshSession(validateRefreshSession(req.body), operationId, req.requestId ?? null);

  res.status(200).json({ session: serializeSession(session) });
}

export async function handleLogout(req: Request, res: Response): Promise<void> {
  await revokeOwnDeviceSession(actorOf(req), requireSessionContext(req).sessionId);

  res.status(204).end();
}

export async function handleLogoutAll(req: Request, res: Response): Promise<void> {
  const revoked = await logoutAllOwnSessions(actorOf(req));

  res.status(200).json({ revokedSessions: revoked });
}

export async function handleListSessions(req: Request, res: Response): Promise<void> {
  const current = requireSessionContext(req).sessionId;
  const sessions = await listOwnSessions(actorOf(req));

  res.status(200).json({
    sessions: sessions.map((session) => ({
      sessionId: session.sessionId,
      current: session.sessionId === current,
      createdAt: session.createdAt.toISOString(),
      lastUsedAt: session.lastUsedAt ? session.lastUsedAt.toISOString() : null,
      expiresAt: session.refreshExpiresAt.toISOString(),
    })),
  });
}

export async function handleRevokeSession(req: Request, res: Response): Promise<void> {
  const revoked = await revokeOwnDeviceSession(actorOf(req), validateSessionIdParam(req.params.sessionId));

  if (!revoked) {
    throw new HttpError(404, 'MOBILE_SESSION_NOT_FOUND', 'Session not found.');
  }

  res.status(204).end();
}
