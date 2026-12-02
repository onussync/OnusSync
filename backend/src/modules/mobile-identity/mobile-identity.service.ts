import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import type { MobileSessionContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { assertTenantServiceAvailable } from '../entitlements/entitlements.repository.js';
import { generateChallenge, hashChallenge } from '../mobile-installations/mobile-installations.crypto.js';
import {
  readAssertionHeader,
  validateAssertionClaims,
  verifyAssertionSignature,
} from './mobile-identity.crypto.js';
import {
  createIdentityNonce,
  findActiveIdentityKey,
  isEndUserIdentified,
  linkDeviceToCustomer,
  recordLinkRejection,
  unlinkDeviceFromCustomer,
  type DeviceScope,
} from './mobile-identity.repository.js';

// Optional customer identity (Mobile 08). The mobile client never states who the customer is: it
// relays an assertion that the tenant's own backend signed after authenticating the customer, and
// OnusSync verifies that signature against a key the tenant registered. The tenant, app, device
// and current end user always come from the verified device session.

// One generic error for every assertion failure except expiry, so a response never reveals whether
// a key ID exists, which check failed, or anything about another tenant.
const assertionInvalid = () =>
  new HttpError(403, 'MOBILE_IDENTITY_ASSERTION_INVALID', 'The identity assertion could not be verified.');
const assertionExpired = () =>
  new HttpError(400, 'MOBILE_IDENTITY_ASSERTION_EXPIRED', 'The identity assertion has expired. Request a new one.');
const nonceInvalid = () =>
  new HttpError(400, 'MOBILE_IDENTITY_NONCE_INVALID', 'The identity nonce is invalid, expired, or already used.');
const alreadyLinked = () =>
  new HttpError(409, 'MOBILE_IDENTITY_ALREADY_LINKED', 'This device is linked to a different customer. Unlink it first.');

const scopeOf = (session: MobileSessionContext): DeviceScope => ({
  businessId: session.businessId,
  mobileAppId: session.mobileAppId,
  mobileDeviceId: session.mobileDeviceId,
});

export interface IdentityNonce {
  nonce: string;
  expiresAt: Date;
}

/** Issue a single-use nonce bound to the calling device; the business backend must sign it into the assertion. */
export async function issueIdentityNonce(session: MobileSessionContext): Promise<IdentityNonce> {
  const nonce = generateChallenge();
  const created = await createIdentityNonce({
    scope: scopeOf(session),
    nonceHash: hashChallenge(nonce),
    ttlSeconds: env.mobileChallengeTtlSeconds,
    perDeviceCap: env.mobileAuthChallengesPerDevicePerHour,
  });

  if (!created) {
    throw new HttpError(429, 'RATE_LIMIT_EXCEEDED', 'Too many requests. Please retry later.', { 'Retry-After': '300' });
  }

  return { nonce, expiresAt: created.expiresAt };
}

export interface LinkOutcome {
  identified: true;
  /** True when this device joined a customer that already had another device or conversations. */
  mergedWithExistingCustomer: boolean;
  /** Anonymous conversations of this device that now belong to the customer. */
  movedConversations: number;
  alreadyLinked: boolean;
}

function reject(session: MobileSessionContext, requestId: string | null, error: HttpError, reason: string): never {
  logSecurityEvent({
    eventType: 'mobile.identity_rejected',
    severity: 'warning',
    businessId: session.businessId,
    requestId,
    metadata: { errorCode: error.code },
  });
  void recordLinkRejection(scopeOf(session), reason, requestId);
  throw error;
}

export async function linkCustomer(
  session: MobileSessionContext,
  input: { assertion: string },
  requestId: string | null,
): Promise<LinkOutcome> {
  // A suspended tenant or inactive subscription cannot start new customer identification.
  await assertTenantServiceAvailable(postgresPool, session.businessId);

  const header = readAssertionHeader(input.assertion);

  if (!header) {
    return reject(session, requestId, assertionInvalid(), 'malformed');
  }

  const key = await findActiveIdentityKey(session.businessId, session.mobileAppId, header.keyId);

  if (!key || !verifyAssertionSignature(header, key)) {
    return reject(session, requestId, assertionInvalid(), 'signature_or_key');
  }

  // The app's public ID is the audience; it comes from the database via the session's app.
  const app = await postgresPool.query<{ public_app_id: string }>(
    'SELECT public_app_id FROM mobile_apps WHERE id = $1 AND business_id = $2',
    [session.mobileAppId, session.businessId],
  );
  const publicAppId = app.rows[0]?.public_app_id;
  const claims = publicAppId ? validateAssertionClaims(header.segments[1], publicAppId, new Date()) : null;

  if (!claims || !claims.ok) {
    const reason = claims && !claims.ok ? claims.reason : 'app_missing';
    return reject(session, requestId, reason === 'expired' ? assertionExpired() : assertionInvalid(), reason);
  }

  const result = await linkDeviceToCustomer({
    scope: scopeOf(session),
    nonceHash: hashChallenge(claims.claims.nonce),
    externalCustomerId: claims.claims.externalCustomerId,
    requestId,
  });

  switch (result.kind) {
    case 'linked':
      logSecurityEvent({ eventType: 'mobile.identity_linked', severity: 'info', businessId: session.businessId, requestId, metadata: {} });
      return {
        identified: true,
        mergedWithExistingCustomer: result.mode === 'merged',
        movedConversations: result.movedConversations,
        alreadyLinked: false,
      };
    case 'already_linked':
      return { identified: true, mergedWithExistingCustomer: false, movedConversations: 0, alreadyLinked: true };
    case 'linked_to_other_customer':
      return reject(session, requestId, alreadyLinked(), 'linked_to_other_customer');
    case 'nonce_invalid':
      return reject(session, requestId, nonceInvalid(), 'nonce_invalid');
    default:
      return reject(session, requestId, assertionInvalid(), 'device_unavailable');
  }
}

export async function unlinkCustomer(session: MobileSessionContext, requestId: string | null): Promise<{ unlinked: boolean }> {
  const unlinked = await unlinkDeviceFromCustomer({ scope: scopeOf(session), requestId });

  if (unlinked) {
    logSecurityEvent({ eventType: 'mobile.identity_unlinked', severity: 'info', businessId: session.businessId, requestId, metadata: {} });
  }

  return { unlinked };
}

export async function getIdentityStatus(session: MobileSessionContext): Promise<{ identified: boolean }> {
  return { identified: await isEndUserIdentified(session.businessId, session.mobileAppId, session.mobileEndUserId) };
}
