import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { isValidAndroidPackageName } from '../mobile-apps/mobile-apps.validation.js';
import { SUPPORTED_KEY_ALGORITHM } from './mobile-installations.crypto.js';

// Strict boundary validation for the public (unauthenticated) mobile installation API.
// Neither request may carry a tenant or business identifier: the tenant comes from the app.

export const PUBLIC_APP_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_INTEGRITY_TOKEN_LENGTH = 20_000;
const MAX_SIGNATURE_LENGTH = 200;
const SAFE_TEXT = /^[A-Za-z0-9 ._:+()/-]{1,64}$/;

export interface ChallengeRequestInput {
  publicAppId: string;
  packageName: string;
  publicKey: string;
  publicKeyAlgorithm: typeof SUPPORTED_KEY_ALGORITHM;
}

export interface InstallationMetadata {
  appVersionName?: string;
  appVersionCode?: number;
  androidSdkInt?: number;
  manufacturer?: string;
  model?: string;
  sdkVersion?: string;
}

export interface RegisterInstallationInput {
  publicAppId: string;
  challengeId: string;
  challenge: string;
  signature: string;
  integrityToken: string | null;
  metadata: InstallationMetadata;
}

const bad = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message);

function plainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bad(`${label} must be a JSON object.`);
  }

  return value as Record<string, unknown>;
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));

  if (unknown.length > 0) {
    throw bad(`${label} contains unsupported fields.`);
  }
}

export function validatePublicAppId(value: unknown): string {
  if (typeof value !== 'string' || !PUBLIC_APP_ID_PATTERN.test(value)) {
    throw bad('publicAppId is not valid.');
  }

  return value;
}

export function validateChallengeRequest(body: unknown): ChallengeRequestInput {
  const record = plainObject(body, 'Request body');
  onlyKeys(record, ['publicAppId', 'packageName', 'publicKey', 'publicKeyAlgorithm'], 'Request body');

  if (!isValidAndroidPackageName(record.packageName)) {
    throw bad('packageName must be an Android application ID.');
  }

  if (typeof record.publicKey !== 'string' || record.publicKey.length < 40 || record.publicKey.length > 1024) {
    throw bad('publicKey must be a base64 SubjectPublicKeyInfo P-256 key.');
  }

  if (record.publicKeyAlgorithm !== undefined && record.publicKeyAlgorithm !== SUPPORTED_KEY_ALGORITHM) {
    throw bad(`publicKeyAlgorithm must be ${SUPPORTED_KEY_ALGORITHM}.`);
  }

  return {
    publicAppId: validatePublicAppId(record.publicAppId),
    packageName: record.packageName,
    publicKey: record.publicKey,
    publicKeyAlgorithm: SUPPORTED_KEY_ALGORITHM,
  };
}

function validateMetadata(value: unknown): InstallationMetadata {
  if (value === undefined) {
    return {};
  }

  const record = plainObject(value, 'installation');
  onlyKeys(record, ['appVersionName', 'appVersionCode', 'androidSdkInt', 'manufacturer', 'model', 'sdkVersion'], 'installation');
  const metadata: InstallationMetadata = {};

  for (const key of ['appVersionName', 'manufacturer', 'model', 'sdkVersion'] as const) {
    const field = record[key];

    if (field !== undefined) {
      if (typeof field !== 'string' || !SAFE_TEXT.test(field)) {
        throw bad(`installation.${key} must be short plain text.`);
      }

      metadata[key] = field;
    }
  }

  for (const [key, max] of [['appVersionCode', 2_147_483_647], ['androidSdkInt', 100]] as const) {
    const field = record[key];

    if (field !== undefined) {
      if (typeof field !== 'number' || !Number.isInteger(field) || field < 1 || field > max) {
        throw bad(`installation.${key} must be a positive integer.`);
      }

      metadata[key] = field;
    }
  }

  return metadata;
}

export function validateRegisterInstallation(body: unknown): RegisterInstallationInput {
  const record = plainObject(body, 'Request body');
  onlyKeys(record, ['publicAppId', 'challengeId', 'challenge', 'signature', 'integrityToken', 'installation'], 'Request body');

  if (typeof record.challenge !== 'string' || !CHALLENGE_PATTERN.test(record.challenge)) {
    throw bad('challenge is not valid.');
  }

  if (typeof record.signature !== 'string' || record.signature.length < 8 || record.signature.length > MAX_SIGNATURE_LENGTH) {
    throw bad('signature is not valid.');
  }

  let integrityToken: string | null = null;

  if (record.integrityToken !== undefined && record.integrityToken !== null) {
    if (typeof record.integrityToken !== 'string' || record.integrityToken.length < 1 || record.integrityToken.length > MAX_INTEGRITY_TOKEN_LENGTH) {
      throw bad('integrityToken is not valid.');
    }

    integrityToken = record.integrityToken;
  }

  return {
    publicAppId: validatePublicAppId(record.publicAppId),
    challengeId: validateUuid(record.challengeId, 'challengeId'),
    challenge: record.challenge,
    signature: record.signature,
    integrityToken,
    metadata: validateMetadata(record.installation),
  };
}
