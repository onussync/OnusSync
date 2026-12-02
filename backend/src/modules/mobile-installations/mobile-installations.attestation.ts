import { createSign } from 'node:crypto';
import { env } from '../../config/env.js';
import type { MobileAppConfig } from '../mobile-apps/mobile-apps.types.js';

// Attestation policy and Google Play Integrity verification (Mobile 05).
// The client's claim that attestation passed is never trusted: the integrity token is decoded by
// Google using a server-held service account, and the verdict is checked here.

export type AttestationMode = 'enforce' | 'app_config' | 'disabled';

export interface AttestationPolicy {
  /** Registration must be rejected unless a valid Play Integrity verdict is presented. */
  required: boolean;
  /** An integrity token, when sent, is still verified (false only in the disabled dev mode). */
  verifyIfPresent: boolean;
}

/**
 * Resolve whether attestation is mandatory. In production it is always mandatory, regardless of
 * the configured mode or the app's config, so a misconfiguration cannot open a bypass.
 */
export function resolveAttestationPolicy(options: {
  nodeEnv: string;
  mode: AttestationMode;
  appConfig: Pick<MobileAppConfig, 'requireDeviceIntegrity'>;
}): AttestationPolicy {
  if (options.nodeEnv === 'production' || options.mode === 'enforce') {
    return { required: true, verifyIfPresent: true };
  }

  if (options.mode === 'app_config') {
    return { required: options.appConfig.requireDeviceIntegrity, verifyIfPresent: true };
  }

  return { required: false, verifyIfPresent: false };
}

export type IntegrityFailureReason =
  | 'package_mismatch'
  | 'request_hash_mismatch'
  | 'token_stale'
  | 'app_not_recognized'
  | 'device_not_trusted'
  | 'malformed_verdict';

export type IntegrityEvaluation = { passed: true } | { passed: false; reason: IntegrityFailureReason };

/** The subset of Google's tokenPayloadExternal that the checks read. */
export interface IntegrityVerdictPayload {
  requestDetails?: { requestPackageName?: unknown; requestHash?: unknown; timestampMillis?: unknown };
  appIntegrity?: { appRecognitionVerdict?: unknown; packageName?: unknown };
  deviceIntegrity?: { deviceRecognitionVerdict?: unknown };
}

const FUTURE_SKEW_MS = 60_000;

/** Pure verdict checks, separated from the network call so they are unit-testable. */
export function evaluateIntegrityVerdict(
  payload: IntegrityVerdictPayload,
  expected: { packageName: string; requestHash: string; now: Date; maxAgeMs: number },
): IntegrityEvaluation {
  const request = payload?.requestDetails;
  const app = payload?.appIntegrity;
  const device = payload?.deviceIntegrity;

  if (typeof request !== 'object' || request === null || typeof app !== 'object' || app === null ||
    typeof device !== 'object' || device === null) {
    return { passed: false, reason: 'malformed_verdict' };
  }

  if (request.requestPackageName !== expected.packageName) {
    return { passed: false, reason: 'package_mismatch' };
  }

  if (request.requestHash !== expected.requestHash) {
    return { passed: false, reason: 'request_hash_mismatch' };
  }

  const issuedAt = Number(request.timestampMillis);
  const nowMs = expected.now.getTime();

  if (!Number.isFinite(issuedAt) || issuedAt < nowMs - expected.maxAgeMs || issuedAt > nowMs + FUTURE_SKEW_MS) {
    return { passed: false, reason: 'token_stale' };
  }

  if (app.appRecognitionVerdict !== 'PLAY_RECOGNIZED' || app.packageName !== expected.packageName) {
    return { passed: false, reason: 'app_not_recognized' };
  }

  const deviceVerdicts = device.deviceRecognitionVerdict;

  if (!Array.isArray(deviceVerdicts) || !deviceVerdicts.includes('MEETS_DEVICE_INTEGRITY')) {
    return { passed: false, reason: 'device_not_trusted' };
  }

  return { passed: true };
}

/** `invalid`: Google rejected the token (client error). `unavailable`: the check could not run. */
export class PlayIntegrityError extends Error {
  constructor(public readonly kind: 'invalid' | 'unavailable') {
    super(`Play Integrity ${kind}`);
    this.name = 'PlayIntegrityError';
  }
}

export interface PlayIntegrityVerifier {
  /** Decode a token server-side. Throws PlayIntegrityError. */
  decode(integrityToken: string, packageName: string): Promise<IntegrityVerdictPayload>;
}

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const PLAY_INTEGRITY_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const GOOGLE_TIMEOUT_MS = 5000;

/** Calls Google's decodeIntegrityToken with a service-account access token held only on the server. */
export function createGooglePlayIntegrityVerifier(
  serviceAccount: { clientEmail: string; privateKey: string } | null,
): PlayIntegrityVerifier {
  let cachedToken: { value: string; expiresAtMs: number } | null = null;

  async function accessToken(): Promise<string> {
    if (serviceAccount === null) {
      throw new PlayIntegrityError('unavailable');
    }

    if (cachedToken && cachedToken.expiresAtMs - 60_000 > Date.now()) {
      return cachedToken.value;
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: serviceAccount.clientEmail,
      scope: PLAY_INTEGRITY_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(serviceAccount.privateKey).toString('base64url');

    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });

    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };

    if (!response.ok || typeof body.access_token !== 'string') {
      throw new PlayIntegrityError('unavailable');
    }

    cachedToken = { value: body.access_token, expiresAtMs: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
    return cachedToken.value;
  }

  return {
    async decode(integrityToken, packageName) {
      try {
        const token = await accessToken();
        const response = await fetch(
          `https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ integrity_token: integrityToken }),
            signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
          },
        );

        if (response.status === 400) {
          throw new PlayIntegrityError('invalid');
        }

        if (!response.ok) {
          throw new PlayIntegrityError('unavailable');
        }

        const body = (await response.json()) as { tokenPayloadExternal?: IntegrityVerdictPayload };

        if (typeof body.tokenPayloadExternal !== 'object' || body.tokenPayloadExternal === null) {
          throw new PlayIntegrityError('invalid');
        }

        return body.tokenPayloadExternal;
      } catch (error) {
        throw error instanceof PlayIntegrityError ? error : new PlayIntegrityError('unavailable');
      }
    },
  };
}

let activeVerifier: PlayIntegrityVerifier = createGooglePlayIntegrityVerifier(env.mobilePlayIntegrityServiceAccountJson);

export function getPlayIntegrityVerifier(): PlayIntegrityVerifier {
  return activeVerifier;
}

/** Test seam: replace the verifier (tests must never call Google). */
export function setPlayIntegrityVerifier(verifier: PlayIntegrityVerifier | null): void {
  activeVerifier = verifier ?? createGooglePlayIntegrityVerifier(env.mobilePlayIntegrityServiceAccountJson);
}
