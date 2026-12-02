import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { generateOpaqueToken, hashToken } from '../../utils/tokens.js';

// Prefixes make leaked browser tokens distinguishable and let the server reject malformed
// tokens before querying PostgreSQL. The random part is 256 bits (43 base64url chars).
export const WEB_ACCESS_TOKEN_PATTERN = /^owa_[A-Za-z0-9_-]{43}$/;
export const WEB_REFRESH_TOKEN_PATTERN = /^owr_[A-Za-z0-9_-]{43}$/;

export interface WebTokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenHash: string;
  refreshTokenHash: string;
}

export interface WebRefreshReplayPayload {
  sessionId: string;
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  refreshOperationId: string;
}

export function generateWebTokenPair(): WebTokenPair {
  const accessToken = `owa_${generateOpaqueToken()}`;
  const refreshToken = `owr_${generateOpaqueToken()}`;
  return {
    accessToken,
    refreshToken,
    accessTokenHash: hashToken(accessToken),
    refreshTokenHash: hashToken(refreshToken),
  };
}

/** Extract a well-formed web access token from Authorization: Bearer <token>, or null. */
export function parseWebBearerToken(header: string | undefined): string | null {
  const match = header ? /^Bearer ([^\s]+)$/.exec(header) : null;
  return match && WEB_ACCESS_TOKEN_PATTERN.test(match[1]!) ? match[1]! : null;
}

/** Domain-separated key for short-lived encrypted refresh replay responses. */
export function deriveWebRefreshReplayKey(masterSecret: string): Buffer {
  return createHash('sha256')
    .update('onussync.web.refresh-replay.v1\0', 'utf8')
    .update(masterSecret, 'utf8')
    .digest();
}

export function encryptWebRefreshReplay(payload: WebRefreshReplayPayload, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptWebRefreshReplay(value: string, key: Buffer): WebRefreshReplayPayload {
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
  const parsed = JSON.parse(plaintext) as Partial<WebRefreshReplayPayload>;

  if (
    typeof parsed.sessionId !== 'string' || parsed.tokenType !== 'Bearer' ||
    typeof parsed.accessToken !== 'string' || typeof parsed.accessTokenExpiresAt !== 'string' ||
    typeof parsed.refreshToken !== 'string' || typeof parsed.refreshTokenExpiresAt !== 'string' ||
    typeof parsed.refreshOperationId !== 'string'
  ) {
    throw new Error('Invalid refresh replay payload.');
  }

  return parsed as WebRefreshReplayPayload;
}
