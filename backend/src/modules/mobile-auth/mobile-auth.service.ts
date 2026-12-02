import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import { HttpError } from '../../utils/http-error.js';
import { tenantSuspendedError } from '../entitlements/entitlements.policy.js';
import {
  generateChallenge,
  hashChallenge,
  parseP256PublicKey,
  verifyProofOfPossession,
} from '../mobile-installations/mobile-installations.crypto.js';
import {
  findMobileAppByPublicId,
  type ResolvedMobileApp,
} from '../mobile-installations/mobile-installations.repository.js';
import { buildAuthSigningMessage, deriveRefreshReplayKey, generateTokenPair, hashToken } from './mobile-auth.crypto.js';
import {
  checkAccessToken,
  consumeAuthChallenge,
  createAuthChallenge,
  createSession,
  findDeviceForApp,
  listLiveDeviceSessions,
  recordAuthRejection,
  revokeAllDeviceSessions,
  revokeDeviceSession,
  rotateRefreshToken,
  type DeviceSessionSummary,
} from './mobile-auth.repository.js';
import type { AuthChallengeRequestInput, CreateSessionInput, RefreshSessionInput } from './mobile-auth.validation.js';

const SIGNING_ALGORITHM = 'SHA256withECDSA';

// Every authentication failure uses one of these fixed errors, so a response never reveals whether
// a device exists, which check failed, or anything about another tenant.
const deviceNotAuthorized = () => new HttpError(403, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'This device is not allowed to authenticate.');
const appDisabled = () => new HttpError(403, 'MOBILE_APP_DISABLED', 'This mobile app is disabled.');
export const sessionInvalid = () =>
  new HttpError(401, 'MOBILE_SESSION_INVALID', 'The session is not valid.', { 'WWW-Authenticate': 'Bearer' });
const refreshTokenInvalid = () => new HttpError(401, 'MOBILE_REFRESH_TOKEN_INVALID', 'The refresh token is not valid.');

/** Resolve the app from the public ID and refuse unknown, disabled, or suspended-tenant apps. */
async function requireUsableApp(publicAppId: string): Promise<ResolvedMobileApp> {
  const app = await findMobileAppByPublicId(publicAppId);

  if (!app) {
    throw new HttpError(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');
  }

  if (!app.businessActive) {
    throw tenantSuspendedError();
  }

  if (app.status !== 'active') {
    throw appDisabled();
  }

  return app;
}

function reject(app: ResolvedMobileApp, deviceId: string | null, requestId: string | null, error: HttpError): never {
  logSecurityEvent({
    eventType: 'mobile.session_rejected',
    severity: 'warning',
    businessId: app.businessId,
    requestId,
    metadata: { errorCode: error.code },
  });
  void recordAuthRejection(app, error.code, deviceId, requestId);
  throw error;
}

export interface AuthChallengeResponse {
  challengeId: string;
  challenge: string;
  expiresAt: Date;
  signing: { algorithm: string; message: string };
}

export async function issueAuthChallenge(input: AuthChallengeRequestInput, requestId: string | null): Promise<AuthChallengeResponse> {
  const app = await requireUsableApp(input.publicAppId);
  const device = await findDeviceForApp(app, input.deviceId);

  // Unknown, other-tenant, and revoked devices are indistinguishable to the caller.
  if (!device || device.status !== 'active') {
    return reject(app, device ? device.id : null, requestId, deviceNotAuthorized());
  }

  const challenge = generateChallenge();
  const created = await createAuthChallenge({
    app,
    device,
    challengeHash: hashChallenge(challenge),
    ttlSeconds: env.mobileChallengeTtlSeconds,
    perDeviceCap: env.mobileAuthChallengesPerDevicePerHour,
    perAppCap: env.mobileAuthChallengesPerAppPerHour,
  });

  if (!created) {
    throw new HttpError(429, 'RATE_LIMIT_EXCEEDED', 'Too many requests. Please retry later.', { 'Retry-After': '300' });
  }

  const message = buildAuthSigningMessage({
    challengeId: created.id,
    publicAppId: app.publicAppId,
    packageName: app.androidPackageName,
    deviceId: device.id,
    fingerprint: device.publicKeyFingerprint,
    challenge,
  });

  return {
    challengeId: created.id,
    challenge,
    expiresAt: created.expiresAt,
    signing: { algorithm: SIGNING_ALGORITHM, message: message.toString('utf8') },
  };
}

export interface IssuedSession {
  sessionId: string;
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  refreshOperationId: string;
}

export async function authenticateDevice(input: CreateSessionInput, requestId: string | null): Promise<IssuedSession> {
  const app = await requireUsableApp(input.publicAppId);

  // Spend the challenge first: whatever happens next, it can never be used again.
  const consumed = await consumeAuthChallenge({
    app,
    deviceId: input.deviceId,
    challengeId: input.challengeId,
    challengeHash: hashChallenge(input.challenge),
  });

  if (!consumed.ok) {
    const failure = {
      invalid: new HttpError(400, 'MOBILE_CHALLENGE_INVALID', 'The challenge is not valid.'),
      expired: new HttpError(400, 'MOBILE_CHALLENGE_EXPIRED', 'The challenge has expired. Request a new one.'),
      replayed: new HttpError(400, 'MOBILE_CHALLENGE_REPLAYED', 'The challenge has already been used.'),
    }[consumed.reason];
    return reject(app, input.deviceId, requestId, failure);
  }

  const { challenge } = consumed;
  const key = parseP256PublicKey(challenge.publicKey);

  // The app may have been re-pointed at another package since the challenge was issued.
  if (!key || challenge.androidPackageName !== app.androidPackageName) {
    return reject(app, input.deviceId, requestId, new HttpError(403, 'MOBILE_PACKAGE_MISMATCH', 'The package does not match this mobile app.'));
  }

  // Proof of possession against the key stored with the challenge (copied from the registered
  // device), never a key from this request. There is no request field that could supply one.
  const message = buildAuthSigningMessage({
    challengeId: challenge.id,
    publicAppId: app.publicAppId,
    packageName: app.androidPackageName,
    deviceId: challenge.deviceId,
    fingerprint: challenge.publicKeyFingerprint,
    challenge: input.challenge,
  });

  if (!verifyProofOfPossession(key.der, message, input.signature)) {
    return reject(app, input.deviceId, requestId, new HttpError(403, 'MOBILE_PROOF_INVALID', 'Proof of key possession could not be verified.'));
  }

  const tokens = generateTokenPair();
  const session = await createSession({
    app,
    deviceId: challenge.deviceId,
    accessTokenHash: tokens.accessTokenHash,
    refreshTokenHash: tokens.refreshTokenHash,
    accessTtlSeconds: env.mobileAccessTokenTtlSeconds,
    refreshTtlSeconds: env.mobileRefreshTokenTtlSeconds,
    requestId,
  });

  // The device was revoked (or removed) after the challenge was issued.
  if (!session) {
    return reject(app, input.deviceId, requestId, deviceNotAuthorized());
  }

  logSecurityEvent({ eventType: 'mobile.session_created', severity: 'info', businessId: app.businessId, requestId, metadata: {} });

  return {
    sessionId: session.sessionId,
    tokenType: 'Bearer',
    accessToken: tokens.accessToken,
    accessTokenExpiresAt: session.accessExpiresAt,
    refreshToken: tokens.refreshToken,
    refreshTokenExpiresAt: session.refreshExpiresAt,
    refreshOperationId: session.refreshOperationId,
  };
}

export async function refreshSession(
  input: RefreshSessionInput,
  refreshOperationId: string | null,
  requestId: string | null,
): Promise<IssuedSession> {
  const tokens = generateTokenPair();
  const nextOperationId = randomUUID();
  const result = await rotateRefreshToken({
    publicAppId: input.publicAppId,
    refreshTokenHash: hashToken(input.refreshToken),
    refreshOperationId,
    newAccessTokenHash: tokens.accessTokenHash,
    newRefreshTokenHash: tokens.refreshTokenHash,
    newRefreshOperationId: nextOperationId,
    newAccessToken: tokens.accessToken,
    newRefreshToken: tokens.refreshToken,
    accessTtlSeconds: env.mobileAccessTokenTtlSeconds,
    replayEncryptionKey: deriveRefreshReplayKey(env.aiInternalAuthSecret),
    requestId,
  });

  switch (result.kind) {
    case 'rotated':
      logSecurityEvent({ eventType: 'mobile.session_refreshed', severity: 'info', requestId, metadata: {} });
      return {
        sessionId: result.sessionId,
        tokenType: 'Bearer',
        accessToken: tokens.accessToken,
        accessTokenExpiresAt: result.accessExpiresAt,
        refreshToken: tokens.refreshToken,
        refreshTokenExpiresAt: result.refreshExpiresAt,
        refreshOperationId: result.refreshOperationId,
      };
    case 'replayed':
      logSecurityEvent({ eventType: 'mobile.session_refreshed', severity: 'info', requestId, metadata: {} });
      return {
        sessionId: result.session.sessionId,
        tokenType: result.session.tokenType,
        accessToken: result.session.accessToken,
        accessTokenExpiresAt: new Date(result.session.accessTokenExpiresAt),
        refreshToken: result.session.refreshToken,
        refreshTokenExpiresAt: new Date(result.session.refreshTokenExpiresAt),
        refreshOperationId: result.session.refreshOperationId,
      };
    case 'reuse':
      logSecurityEvent({ eventType: 'mobile.refresh_reuse_detected', severity: 'critical', businessId: result.businessId, requestId, metadata: {} });
      throw refreshTokenInvalid();
    case 'tenant_suspended':
      throw tenantSuspendedError();
    case 'app_disabled':
      throw appDisabled();
    default:
      throw refreshTokenInvalid();
  }
}

/** Validate a bearer access token. Used by requireMobileSession; throws the fixed session errors. */
export async function authenticateAccessToken(accessToken: string) {
  const check = await checkAccessToken(hashToken(accessToken));

  switch (check.kind) {
    case 'valid':
      return check.session;
    case 'tenant_suspended':
      throw tenantSuspendedError();
    case 'app_disabled':
      throw appDisabled();
    default:
      throw sessionInvalid();
  }
}

export interface SessionActor {
  businessId: string;
  mobileAppId: string;
  mobileDeviceId: string;
  requestId: string | null;
}

/** Revoke one of the calling device's own sessions (never another device's, never another tenant's). */
export async function revokeOwnDeviceSession(actor: SessionActor, sessionId: string): Promise<boolean> {
  const revoked = await revokeDeviceSession({
    businessId: actor.businessId,
    mobileAppId: actor.mobileAppId,
    deviceId: actor.mobileDeviceId,
    sessionId,
    reason: 'logout',
    actor: { userId: null, requestId: actor.requestId },
  });

  if (revoked) {
    logSecurityEvent({ eventType: 'mobile.session_revoked', severity: 'info', businessId: actor.businessId, requestId: actor.requestId, metadata: {} });
  }

  return revoked;
}

export async function logoutAllOwnSessions(actor: SessionActor): Promise<number> {
  const result = await revokeAllDeviceSessions({
    businessId: actor.businessId,
    mobileAppId: actor.mobileAppId,
    deviceId: actor.mobileDeviceId,
    reason: 'logout',
    revokeDevice: false,
    actor: { userId: null, requestId: actor.requestId },
  });

  logSecurityEvent({ eventType: 'mobile.session_revoked', severity: 'info', businessId: actor.businessId, requestId: actor.requestId, metadata: {} });

  return result?.revokedSessions ?? 0;
}

export function listOwnSessions(actor: SessionActor): Promise<DeviceSessionSummary[]> {
  return listLiveDeviceSessions(actor.businessId, actor.mobileAppId, actor.mobileDeviceId);
}
