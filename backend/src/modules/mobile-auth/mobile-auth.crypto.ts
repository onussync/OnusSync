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
