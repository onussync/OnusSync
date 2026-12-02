import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { generateOpaqueToken, hashToken } from '../../utils/tokens.js';

// Token and signing primitives for mobile device authentication (Mobile 06). Proof of possession
// itself (P-256 key parsing, ECDSA verification, challenge generation/hashing) is shared with
// installation registration in mobile-installations.crypto.ts.

// Distinct from the registration context ('onussync.mobile.installation.v1'), so a signature made
// for one purpose can never be replayed for the other.
const AUTH_SIGNING_CONTEXT = 'onussync.mobile.authentication.v1';

// Prefixes make a leaked token recognizable to secret scanners and let the server reject a token
// of the wrong kind before touching the database. The random part is 256 bits.
export const ACCESS_TOKEN_PATTERN = /^oma_[A-Za-z0-9_-]{43}$/;
export const REFRESH_TOKEN_PATTERN = /^omr_[A-Za-z0-9_-]{43}$/;

export interface AuthSigningMessageInput {
  challengeId: string;
  publicAppId: string;
  packageName: string;
  deviceId: string;
  fingerprint: string;
  challenge: string;
}

/** The exact bytes the device signs to authenticate: binds the challenge to app, package, device, and key. */
export function buildAuthSigningMessage(input: AuthSigningMessageInput): Buffer {
  return Buffer.from(
    [
      AUTH_SIGNING_CONTEXT,
      input.challengeId,
      input.publicAppId,
      input.packageName,
      input.deviceId,
      input.fingerprint,
      input.challenge,
    ].join('\n'),
    'utf8',
  );
}

export interface IssuedTokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenHash: string;
  refreshTokenHash: string;
}

export interface RefreshReplayPayload {
  sessionId: string;
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  refreshOperationId: string;
}

/** Domain-separated key for short-lived encrypted refresh replay responses. */
export function deriveRefreshReplayKey(masterSecret: string): Buffer {
  return createHash('sha256')
    .update('onussync.mobile.refresh-replay.v1\0', 'utf8')
    .update(masterSecret, 'utf8')
    .digest();
}

/** Encrypt the exact successful refresh response so a retry can receive the same token pair. */
export function encryptRefreshReplay(payload: RefreshReplayPayload, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

/** Decrypt and validate the bounded replay value stored on a rotated session row. */
export function decryptRefreshReplay(value: string, key: Buffer): RefreshReplayPayload {
  const [version, encodedIv, encodedTag, encodedCiphertext, extra] = value.split('.');
  if (version !== 'v1' || !encodedIv || !encodedTag || !encodedCiphertext || extra !== undefined) {
    throw new Error('Invalid refresh replay envelope.');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encodedIv, 'base64url'));
  decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
  const parsed = JSON.parse(plaintext) as Partial<RefreshReplayPayload>;

  if (
    typeof parsed.sessionId !== 'string' || parsed.tokenType !== 'Bearer' ||
    typeof parsed.accessToken !== 'string' || typeof parsed.accessTokenExpiresAt !== 'string' ||
    typeof parsed.refreshToken !== 'string' || typeof parsed.refreshTokenExpiresAt !== 'string' ||
    typeof parsed.refreshOperationId !== 'string'
  ) {
    throw new Error('Invalid refresh replay payload.');
  }

  return parsed as RefreshReplayPayload;
}

/** Fresh opaque access/refresh tokens. Only the SHA-256 hashes are ever persisted. */
export function generateTokenPair(): IssuedTokenPair {
  const accessToken = `oma_${generateOpaqueToken()}`;
  const refreshToken = `omr_${generateOpaqueToken()}`;

  return {
    accessToken,
    refreshToken,
    accessTokenHash: hashToken(accessToken),
    refreshTokenHash: hashToken(refreshToken),
  };
}

export { hashToken };
