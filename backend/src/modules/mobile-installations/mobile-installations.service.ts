import { env } from '../../config/env.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import { HttpError } from '../../utils/http-error.js';
import { tenantSuspendedError } from '../entitlements/entitlements.policy.js';
import {
  PlayIntegrityError,
  evaluateIntegrityVerdict,
  getPlayIntegrityVerifier,
  resolveAttestationPolicy,
} from './mobile-installations.attestation.js';
import {
  buildIntegrityRequestHash,
  buildSigningMessage,
  generateChallenge,
  hashChallenge,
  parseP256PublicKey,
  verifyProofOfPossession,
} from './mobile-installations.crypto.js';
import {
  consumeChallenge,
  createChallenge,
  findMobileAppByPublicId,
  recordRejection,
  registerDevice,
  type IntegrityStatus,
  type ResolvedMobileApp,
} from './mobile-installations.repository.js';
import type { ChallengeRequestInput, RegisterInstallationInput } from './mobile-installations.validation.js';

const SIGNING_ALGORITHM = 'SHA256withECDSA';

function notFound(): HttpError {
  return new HttpError(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');
}

/** Resolve the app from the public ID and refuse unknown, disabled, or suspended-tenant apps. */
async function requireUsableApp(publicAppId: string): Promise<ResolvedMobileApp> {
  const app = await findMobileAppByPublicId(publicAppId);

  if (!app) {
    throw notFound();
  }

  if (!app.businessActive) {
    throw tenantSuspendedError();
  }

  if (app.status !== 'active') {
    throw new HttpError(403, 'MOBILE_APP_DISABLED', 'This mobile app is disabled.');
  }

  return app;
}

function reject(app: ResolvedMobileApp, requestId: string | null, error: HttpError): never {
  logSecurityEvent({
    eventType: 'mobile.installation_rejected',
    severity: 'warning',
    businessId: app.businessId,
    requestId,
    metadata: { errorCode: error.code },
  });
  void recordRejection(app, error.code, requestId);
  throw error;
}

export interface ChallengeResponse {
  challengeId: string;
  challenge: string;
  expiresAt: Date;
  signing: { algorithm: string; message: string };
  integrity: { required: boolean; requestHash: string };
}

export async function issueChallenge(input: ChallengeRequestInput, requestId: string | null): Promise<ChallengeResponse> {
  const app = await requireUsableApp(input.publicAppId);

  // The registered package is the only one this app may install as. The message is deliberately
  // the same wording for any mismatch.
  if (input.packageName !== app.androidPackageName) {
    return reject(app, requestId, new HttpError(403, 'MOBILE_PACKAGE_MISMATCH', 'The package does not match this mobile app.'));
  }

  const key = parseP256PublicKey(input.publicKey);

  if (!key) {
    throw new HttpError(400, 'INVALID_PUBLIC_KEY', 'publicKey must be a base64 SubjectPublicKeyInfo P-256 (prime256v1) key.');
  }

  const challenge = generateChallenge();
  const created = await createChallenge({
    app,
    challengeHash: hashChallenge(challenge),
    publicKey: key.publicKey,
    fingerprint: key.fingerprint,
    ttlSeconds: env.mobileChallengeTtlSeconds,
    hourlyCap: env.mobileChallengesPerAppPerHour,
  });

  if (!created) {
    throw new HttpError(429, 'RATE_LIMIT_EXCEEDED', 'Too many requests. Please retry later.', { 'Retry-After': '300' });
  }

  const message = buildSigningMessage({
    challengeId: created.id,
    publicAppId: app.publicAppId,
    packageName: app.androidPackageName,
    fingerprint: key.fingerprint,
    challenge,
  });
  const policy = resolveAttestationPolicy({ nodeEnv: env.nodeEnv, mode: env.mobileAttestationMode, appConfig: app.config });

  return {
    challengeId: created.id,
    challenge,
    expiresAt: created.expiresAt,
    signing: { algorithm: SIGNING_ALGORITHM, message: message.toString('utf8') },
    integrity: { required: policy.required, requestHash: buildIntegrityRequestHash(message) },
  };
}

export interface InstallationResponse {
  deviceId: string;
  created: boolean;
  integrityStatus: IntegrityStatus;
  integrityRequired: boolean;
}

export async function registerInstallation(input: RegisterInstallationInput, requestId: string | null): Promise<InstallationResponse> {
  const app = await requireUsableApp(input.publicAppId);

  // Spend the challenge first: whatever happens next, it can never be used again.
  const consumed = await consumeChallenge({ app, challengeId: input.challengeId, challengeHash: hashChallenge(input.challenge) });

  if (!consumed.ok) {
    const failure = {
      invalid: new HttpError(400, 'MOBILE_CHALLENGE_INVALID', 'The challenge is not valid.'),
      expired: new HttpError(400, 'MOBILE_CHALLENGE_EXPIRED', 'The challenge has expired. Request a new one.'),
      replayed: new HttpError(400, 'MOBILE_CHALLENGE_REPLAYED', 'The challenge has already been used.'),
    }[consumed.reason];
    return reject(app, requestId, failure);
  }

  const { challenge } = consumed;
  const key = parseP256PublicKey(challenge.publicKey);

  // The app may have been re-pointed at another package since the challenge was issued.
  if (!key || challenge.androidPackageName !== app.androidPackageName) {
    return reject(app, requestId, new HttpError(403, 'MOBILE_PACKAGE_MISMATCH', 'The package does not match this mobile app.'));
  }

  // Proof of possession against the key stored with the challenge, never a key from this request.
  const message = buildSigningMessage({
    challengeId: challenge.id,
    publicAppId: app.publicAppId,
    packageName: app.androidPackageName,
    fingerprint: challenge.publicKeyFingerprint,
    challenge: input.challenge,
  });

  if (!verifyProofOfPossession(key.der, message, input.signature)) {
    return reject(app, requestId, new HttpError(403, 'MOBILE_PROOF_INVALID', 'Proof of key possession could not be verified.'));
  }

  const policy = resolveAttestationPolicy({ nodeEnv: env.nodeEnv, mode: env.mobileAttestationMode, appConfig: app.config });
  let integrityStatus: IntegrityStatus = 'unverified';

  if (input.integrityToken !== null && policy.verifyIfPresent) {
    integrityStatus = await verifyIntegrity(app, input.integrityToken, buildIntegrityRequestHash(message), policy.required, requestId);
  } else if (policy.required) {
    return reject(app, requestId, new HttpError(403, 'MOBILE_ATTESTATION_REQUIRED', 'Device attestation is required.'));
  }

  const device = await registerDevice({ challenge, integrityStatus, metadata: input.metadata, requestId });

  if (!device) {
    return reject(app, requestId, new HttpError(403, 'MOBILE_DEVICE_REVOKED', 'This device is no longer allowed.'));
  }

  logSecurityEvent({
    eventType: 'mobile.installation_registered',
    severity: 'info',
    businessId: app.businessId,
    requestId,
    metadata: {},
  });

  return { deviceId: device.id, created: device.created, integrityStatus: device.integrityStatus, integrityRequired: policy.required };
}

/**
 * Verify a Play Integrity token server-side. When attestation is required, any failure rejects.
 * When it is optional (development), a failing verdict is recorded as `failed` and registration
 * continues; an unreachable Google is still an error rather than a silent pass.
 */
async function verifyIntegrity(
  app: ResolvedMobileApp,
  token: string,
  requestHash: string,
  required: boolean,
  requestId: string | null,
): Promise<IntegrityStatus> {
  let evaluation;

  try {
    const payload = await getPlayIntegrityVerifier().decode(token, app.androidPackageName);
    evaluation = evaluateIntegrityVerdict(payload, {
      packageName: app.androidPackageName,
      requestHash,
      now: new Date(),
      maxAgeMs: env.mobileIntegrityTokenMaxAgeSeconds * 1000,
    });
  } catch (error) {
    if (error instanceof PlayIntegrityError && error.kind === 'invalid') {
      evaluation = { passed: false as const, reason: 'malformed_verdict' as const };
    } else {
      throw new HttpError(503, 'MOBILE_ATTESTATION_UNAVAILABLE', 'Device attestation is temporarily unavailable.', { 'Retry-After': '30' });
    }
  }

  if (evaluation.passed) {
    return 'passed';
  }

  if (required) {
    return reject(app, requestId, new HttpError(403, 'MOBILE_ATTESTATION_FAILED', 'Device attestation failed.'));
  }

  return 'failed';
}
