import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { validatePublicAppId } from '../mobile-installations/mobile-installations.validation.js';
import { ACCESS_TOKEN_PATTERN, REFRESH_TOKEN_PATTERN } from './mobile-auth.crypto.js';

// Strict boundary validation for the public mobile authentication API. No request may carry a
// tenant or business identifier: the tenant is resolved server-side from the public app ID or
// from a verified session.

const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_SIGNATURE_LENGTH = 200;

export interface AuthChallengeRequestInput {
  publicAppId: string;
  deviceId: string;
}

export interface CreateSessionInput {
  publicAppId: string;
  deviceId: string;
  challengeId: string;
  challenge: string;
  signature: string;
}

export interface RefreshSessionInput {
  publicAppId: string;
  refreshToken: string;
}

const bad = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message);

function strictObject(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw bad('Request body must be a JSON object.');
  }

  const record = body as Record<string, unknown>;

  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    throw bad('Request body contains unsupported fields.');
  }

  return record;
}

export function validateAuthChallengeRequest(body: unknown): AuthChallengeRequestInput {
  const record = strictObject(body, ['publicAppId', 'deviceId']);

  return {
    publicAppId: validatePublicAppId(record.publicAppId),
    deviceId: validateUuid(record.deviceId, 'deviceId'),
  };
}

export function validateCreateSession(body: unknown): CreateSessionInput {
  const record = strictObject(body, ['publicAppId', 'deviceId', 'challengeId', 'challenge', 'signature']);

  if (typeof record.challenge !== 'string' || !CHALLENGE_PATTERN.test(record.challenge)) {
    throw bad('challenge is not valid.');
  }

  if (typeof record.signature !== 'string' || record.signature.length < 8 || record.signature.length > MAX_SIGNATURE_LENGTH) {
    throw bad('signature is not valid.');
  }

  return {
    publicAppId: validatePublicAppId(record.publicAppId),
    deviceId: validateUuid(record.deviceId, 'deviceId'),
    challengeId: validateUuid(record.challengeId, 'challengeId'),
    challenge: record.challenge,
    signature: record.signature,
  };
}

export function validateRefreshSession(body: unknown): RefreshSessionInput {
  const record = strictObject(body, ['publicAppId', 'refreshToken']);

  if (typeof record.refreshToken !== 'string' || !REFRESH_TOKEN_PATTERN.test(record.refreshToken)) {
    throw bad('refreshToken is not valid.');
  }

  return { publicAppId: validatePublicAppId(record.publicAppId), refreshToken: record.refreshToken };
}

/** Extract a well-formed access token from the Authorization header, or null (never throws). */
export function parseBearerToken(header: string | undefined): string | null {
  const match = header ? /^Bearer ([^\s]+)$/.exec(header) : null;

  return match && ACCESS_TOKEN_PATTERN.test(match[1]!) ? match[1]! : null;
}

export function validateSessionIdParam(value: unknown): string {
  return validateUuid(value, 'sessionId');
}

export function validateRefreshOperationId(value: unknown): string | null {
  if (value === undefined) return null;
  return validateUuid(value, 'X-Refresh-Operation-Id');
}
