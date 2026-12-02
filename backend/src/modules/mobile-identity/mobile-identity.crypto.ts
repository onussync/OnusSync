import { createHash, createPublicKey, verify } from 'node:crypto';
import { parseP256PublicKey } from '../mobile-installations/mobile-installations.crypto.js';

// Verification of the identity assertion a tenant's business backend signs (Mobile 08).
// The assertion is a compact JWS (JWT). Only two algorithms exist, ES256 and EdDSA (Ed25519), and
// the algorithm is taken from the registered key, never trusted from the token header: a header
// that disagrees with the key is rejected, which closes "alg: none" and algorithm-confusion attacks.

export type IdentityAlgorithm = 'ES256' | 'EdDSA';
export const IDENTITY_ALGORITHMS: readonly IdentityAlgorithm[] = ['ES256', 'EdDSA'];

export const MAX_ASSERTION_LENGTH = 4096;
/** An assertion may be valid for at most this long, so a leaked one dies quickly. */
export const MAX_ASSERTION_LIFETIME_SECONDS = 300;
/** Tolerated clock difference for iat (an assertion issued "in the future"). exp is never extended. */
export const CLOCK_SKEW_SECONDS = 30;

const BASE64URL = /^[A-Za-z0-9_-]+$/;
export const EXTERNAL_CUSTOMER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface ParsedIdentityKey {
  publicKey: string;
  fingerprint: string;
}

/** Parse and validate a business-supplied public key for the declared algorithm (SPKI DER, base64). */
export function parseIdentityPublicKey(algorithm: IdentityAlgorithm, base64Spki: string): ParsedIdentityKey | null {
  if (algorithm === 'ES256') {
    const parsed = parseP256PublicKey(base64Spki);
    return parsed ? { publicKey: parsed.publicKey, fingerprint: parsed.fingerprint } : null;
  }

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64Spki) || base64Spki.length > 1024) {
    return null;
  }

  try {
    const der = Buffer.from(base64Spki, 'base64');
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });

    if (key.asymmetricKeyType !== 'ed25519' || !key.export({ format: 'der', type: 'spki' }).equals(der)) {
      return null;
    }

    return { publicKey: der.toString('base64'), fingerprint: createHash('sha256').update(der).digest('hex') };
  } catch {
    return null;
  }
}

export interface UnverifiedHeader {
  keyId: string;
  algorithm: string;
  segments: [string, string, string];
}

/** Read only the header, to find the key. Nothing in it is trusted until the signature verifies. */
export function readAssertionHeader(assertion: string): UnverifiedHeader | null {
  if (assertion.length > MAX_ASSERTION_LENGTH) return null;

  const segments = assertion.split('.');

  if (segments.length !== 3 || segments.some((part) => part.length === 0 || !BASE64URL.test(part))) {
    return null;
  }

  const header = decodeJson(segments[0]!);

  if (!header || typeof header.kid !== 'string' || typeof header.alg !== 'string') {
    return null;
  }

  // Headers that change how a verifier must behave are refused, not ignored.
  if ('crit' in header || 'jku' in header || 'jwk' in header || 'x5u' in header || 'x5c' in header) {
    return null;
  }

  return { keyId: header.kid, algorithm: header.alg, segments: segments as [string, string, string] };
}

function decodeJson(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Verify the signature with the registered key and algorithm. Never throws. */
export function verifyAssertionSignature(
  header: UnverifiedHeader,
  key: { algorithm: IdentityAlgorithm; publicKey: string },
): boolean {
  if (header.algorithm !== key.algorithm) {
    return false;
  }

  try {
    const publicKey = createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
    const data = Buffer.from(`${header.segments[0]}.${header.segments[1]}`, 'ascii');
    const signature = Buffer.from(header.segments[2], 'base64url');

    return key.algorithm === 'ES256'
      ? signature.length === 64 && verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)
      : signature.length === 64 && verify(null, data, publicKey, signature);
  } catch {
    return false;
  }
}

export interface AssertionClaims {
  externalCustomerId: string;
  nonce: string;
}

export type ClaimsResult = { ok: true; claims: AssertionClaims } | { ok: false; reason: 'malformed' | 'expired' | 'not_yet_valid' | 'wrong_audience' };

/**
 * Validate claims of an assertion whose signature has already verified:
 *   aud = the app's public ID (an assertion for one app is useless for another),
 *   sub = the tenant's opaque customer ID, nonce = the value OnusSync issued to this device,
 *   iat/exp present, exp - iat <= 5 minutes, and "now" inside the window (small skew allowed).
 */
export function validateAssertionClaims(segment: string, publicAppId: string, now: Date): ClaimsResult {
  const claims = decodeJson(segment);

  if (!claims) return { ok: false, reason: 'malformed' };

  const { aud, sub, nonce, iat, exp } = claims;

  if (
    typeof sub !== 'string' || !EXTERNAL_CUSTOMER_ID_PATTERN.test(sub) ||
    typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce) ||
    !Number.isInteger(iat) || !Number.isInteger(exp)
  ) {
    return { ok: false, reason: 'malformed' };
  }

  if (aud !== publicAppId) return { ok: false, reason: 'wrong_audience' };

  const issuedAt = iat as number;
  const expiresAt = exp as number;

  if (expiresAt <= issuedAt || expiresAt - issuedAt > MAX_ASSERTION_LIFETIME_SECONDS) {
    return { ok: false, reason: 'malformed' };
  }

  const nowSeconds = Math.floor(now.getTime() / 1000);

  if (expiresAt <= nowSeconds) return { ok: false, reason: 'expired' };
  if (issuedAt > nowSeconds + CLOCK_SKEW_SECONDS) return { ok: false, reason: 'not_yet_valid' };

  return { ok: true, claims: { externalCustomerId: sub, nonce } };
}
