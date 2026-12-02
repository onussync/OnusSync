import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';

// Proof-of-possession primitives for Android installation registration (Mobile 05).
// The device holds a P-256 private key in the Android Keystore and never sends it. The server
// only ever sees the public key (base64 SubjectPublicKeyInfo DER) and signatures made with it.

export const SUPPORTED_KEY_ALGORITHM = 'ecdsa-p256' as const;
const SIGNING_CONTEXT = 'onussync.mobile.installation.v1';
const CHALLENGE_BYTES = 32;

export interface ParsedPublicKey {
  /** Canonical base64 of the SPKI DER bytes, as stored in mobile_devices.public_key. */
  publicKey: string;
  /** Lowercase SHA-256 hex of the DER bytes, as stored in public_key_fingerprint. */
  fingerprint: string;
  der: Buffer;
}

/**
 * Parse and validate a client-supplied P-256 public key. Anything that is not a well-formed
 * SPKI P-256 (prime256v1) key is rejected, including other curves, RSA, Ed25519, PEM text, and
 * trailing bytes (the DER must round-trip exactly to its canonical form).
 */
export function parseP256PublicKey(base64Spki: string): ParsedPublicKey | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64Spki) || base64Spki.length > 1024) {
    return null;
  }

  try {
    const der = Buffer.from(base64Spki, 'base64');
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });

    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      return null;
    }

    const canonical = key.export({ format: 'der', type: 'spki' });

    if (!canonical.equals(der)) {
      return null;
    }

    return {
      publicKey: der.toString('base64'),
      fingerprint: createHash('sha256').update(der).digest('hex'),
      der,
    };
  } catch {
    return null;
  }
}

/** A fresh 256-bit unguessable challenge, URL-safe base64 (43 characters). */
export function generateChallenge(): string {
  return randomBytes(CHALLENGE_BYTES).toString('base64url');
}

/** SHA-256 hex of a challenge. Only this hash is stored. */
export function hashChallenge(challenge: string): string {
  return createHash('sha256').update(challenge, 'utf8').digest('hex');
}

export interface SigningMessageInput {
  challengeId: string;
  publicAppId: string;
  packageName: string;
  fingerprint: string;
  challenge: string;
}

/**
 * The exact bytes the device signs. It binds the challenge to the app, the Android package, and
 * the key being registered, so a signature cannot be reused for another app, package, or key.
 */
export function buildSigningMessage(input: SigningMessageInput): Buffer {
  return Buffer.from(
    [SIGNING_CONTEXT, input.challengeId, input.publicAppId, input.packageName, input.fingerprint, input.challenge].join('\n'),
    'utf8',
  );
}

/**
 * The value the SDK passes as the Play Integrity `requestHash`, so a verdict is bound to this
 * exact challenge and key and cannot be replayed for another registration.
 */
export function buildIntegrityRequestHash(message: Buffer): string {
  return createHash('sha256').update(message).digest('base64url');
}

/**
 * Verify an ECDSA P-256 / SHA-256 signature (ASN.1 DER, what Android's SHA256withECDSA emits).
 * Returns false for any malformed or wrong signature rather than throwing.
 */
export function verifyProofOfPossession(publicKeyDer: Buffer, message: Buffer, signatureBase64: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signatureBase64) || signatureBase64.length > 200) {
    return false;
  }

  try {
    const key = createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
    return verify('sha256', message, { key, dsaEncoding: 'der' }, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}
