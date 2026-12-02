import { HttpError } from '../../utils/http-error.js';
import {
  IDENTITY_ALGORITHMS,
  MAX_ASSERTION_LENGTH,
  parseIdentityPublicKey,
  type IdentityAlgorithm,
} from './mobile-identity.crypto.js';

// Strict boundary validation. Neither the mobile nor the staff API accepts a tenant or business
// identifier in the body, and the mobile API never accepts an external customer ID: the only way
// a customer ID reaches the server is inside a signed assertion.

const bad = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message);
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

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

/** Bodies that carry no data (nonce, unlink): tolerate none or {}, reject anything else. */
export function validateEmptyBody(body: unknown): void {
  if (body === undefined || body === null) return;
  strictObject(body, []);
}

export function validateLinkRequest(body: unknown): { assertion: string } {
  const record = strictObject(body, ['assertion']);

  if (typeof record.assertion !== 'string' || record.assertion.length < 20 || record.assertion.length > MAX_ASSERTION_LENGTH) {
    throw bad('assertion is not valid.');
  }

  return { assertion: record.assertion };
}

export interface CreateIdentityKeyInput {
  keyId: string;
  algorithm: IdentityAlgorithm;
  publicKey: string;
  publicKeyFingerprint: string;
}

export function validateCreateIdentityKey(body: unknown): CreateIdentityKeyInput {
  const record = strictObject(body, ['keyId', 'algorithm', 'publicKey']);

  if (typeof record.keyId !== 'string' || !KEY_ID_PATTERN.test(record.keyId)) {
    throw bad('keyId must be 1-64 characters from A-Z, a-z, 0-9, ".", "_" and "-".');
  }

  if (typeof record.algorithm !== 'string' || !IDENTITY_ALGORITHMS.includes(record.algorithm as IdentityAlgorithm)) {
    throw bad('algorithm must be ES256 or EdDSA.');
  }

  const algorithm = record.algorithm as IdentityAlgorithm;
  const parsed = typeof record.publicKey === 'string' ? parseIdentityPublicKey(algorithm, record.publicKey) : null;

  if (!parsed) {
    throw bad(`publicKey must be a base64 SubjectPublicKeyInfo (DER) ${algorithm === 'ES256' ? 'P-256' : 'Ed25519'} public key.`);
  }

  return { keyId: record.keyId, algorithm, publicKey: parsed.publicKey, publicKeyFingerprint: parsed.fingerprint };
}

export function validateKeyIdParam(value: unknown): string {
  if (typeof value !== 'string' || !KEY_ID_PATTERN.test(value)) {
    throw bad('Invalid keyId.');
  }

  return value;
}
