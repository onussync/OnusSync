import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { decryptRefreshReplay, encryptRefreshReplay, type RefreshReplayPayload } from './mobile-auth.crypto.js';
import { removePushRegistrationInTransaction } from '../mobile-push/mobile-push.repository.js';
import type { ResolvedMobileApp } from '../mobile-installations/mobile-installations.repository.js';

// Storage for mobile device authentication and sessions (Mobile 06). The public paths resolve the
// tenant from public_app_id or from a token hash, so they run as the application database user
// (not under per-tenant RLS) and scope every statement by the business_id they resolved. Staff
// paths receive the business_id from verified tenant membership. No statement here accepts a
// client-supplied business_id.

export type RevokeReason = 'logout' | 'refresh_reuse' | 'device_revoked' | 'app_disabled' | 'admin';

type AuditAction =
  | 'mobile_session.created' | 'mobile_session.auth_rejected' | 'mobile_session.refreshed'
  | 'mobile_session.refresh_reuse_detected' | 'mobile_session.revoked' | 'mobile_device.revoked';

async function withClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;

  try {
    client = await postgresPool.connect();
  } catch {
    throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database is unavailable.');
  }

  try {
    return await work(client);
  } finally {
    client.release();
  }
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  return withClient(async (client) => {
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

/** Append an audit row. `changes` must never contain tokens, signatures, challenges, or keys. */
async function insertAudit(
  client: PoolClient,
  event: {
    businessId: string; mobileAppId: string; actorUserId: string | null; action: AuditAction;
    changes: Record<string, string | number | boolean | null>; requestId: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO mobile_app_audit_events (business_id, mobile_app_id, actor_user_id, action, changes, request_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [event.businessId, event.mobileAppId, event.actorUserId, event.action, JSON.stringify(event.changes), event.requestId],
  );
}

/** Best-effort audit row for a rejected authentication attempt; never throws into the request path. */
export async function recordAuthRejection(
  app: ResolvedMobileApp,
  reason: string,
  deviceId: string | null,
  requestId: string | null,
): Promise<void> {
  try {
    await withClient((client) => insertAudit(client, {
      businessId: app.businessId, mobileAppId: app.id, actorUserId: null,
      action: 'mobile_session.auth_rejected', changes: { reason, deviceId }, requestId,
    }));
  } catch {
    // Audit failure must not mask the original rejection.
  }
}

// ---------------------------------------------------------------------------------------------
// Devices and challenges
// ---------------------------------------------------------------------------------------------

export interface AuthDevice {
  id: string;
  status: 'active' | 'revoked';
  publicKey: string;
  publicKeyFingerprint: string;
}

/** Look a device up inside the app the public_app_id resolved to; another tenant's device is never visible. */
export async function findDeviceForApp(app: ResolvedMobileApp, deviceId: string): Promise<AuthDevice | null> {
  return withClient(async (client) => {
    const result = await client.query<{
      id: string; status: 'active' | 'revoked'; public_key: string; public_key_fingerprint: string;
    }>(
      `SELECT id, status, public_key, public_key_fingerprint
         FROM mobile_devices
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3`,
      [deviceId, app.businessId, app.id],
    );
    const row = result.rows[0];

    return row
      ? { id: row.id, status: row.status, publicKey: row.public_key, publicKeyFingerprint: row.public_key_fingerprint }
      : null;
  });
}

/**
 * Insert an authentication challenge for an active device unless the device or the app already hit
 * its hourly cap (a durable backstop that holds even when Redis rate limiting is off).
 */
export async function createAuthChallenge(params: {
  app: ResolvedMobileApp;
  device: AuthDevice;
  challengeHash: string;
  ttlSeconds: number;
  perDeviceCap: number;
  perAppCap: number;
}): Promise<{ id: string; expiresAt: Date } | null> {
  return inTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`mobile-auth-challenge:${params.app.id}`]);
    await client.query(
      `DELETE FROM mobile_attestation_challenges
        WHERE business_id = $1 AND mobile_app_id = $2 AND purpose = 'device_authentication'
          AND expires_at < now() - interval '1 hour'`,
      [params.app.businessId, params.app.id],
    );
    const counts = await client.query<{ device_count: string; app_count: string }>(
      `SELECT count(*) FILTER (WHERE mobile_device_id = $3) AS device_count, count(*) AS app_count
         FROM mobile_attestation_challenges
        WHERE business_id = $1 AND mobile_app_id = $2 AND purpose = 'device_authentication'
          AND created_at > now() - interval '1 hour'`,
      [params.app.businessId, params.app.id, params.device.id],
    );

    if (Number(counts.rows[0]!.device_count) >= params.perDeviceCap || Number(counts.rows[0]!.app_count) >= params.perAppCap) {
      return null;
    }

    const inserted = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO mobile_attestation_challenges
         (business_id, mobile_app_id, mobile_device_id, purpose, challenge_hash, public_key,
          public_key_algorithm, public_key_fingerprint, android_package_name, expires_at)
       VALUES ($1, $2, $3, 'device_authentication', $4, $5, 'ecdsa-p256', $6, $7, now() + make_interval(secs => $8))
       RETURNING id, expires_at`,
      [params.app.businessId, params.app.id, params.device.id, params.challengeHash, params.device.publicKey,
        params.device.publicKeyFingerprint, params.app.androidPackageName, params.ttlSeconds],
    );

    return { id: inserted.rows[0]!.id, expiresAt: inserted.rows[0]!.expires_at };
  });
}

export interface AuthChallengeRecord {
  id: string;
  deviceId: string;
  publicKey: string;
  publicKeyFingerprint: string;
  androidPackageName: string;
}

export type AuthChallengeConsumeResult =
  | { ok: true; challenge: AuthChallengeRecord }
  | { ok: false; reason: 'invalid' | 'expired' | 'replayed' };

/**
 * Atomically spend an authentication challenge. The single UPDATE checks "unspent and unexpired,
 * for this purpose, this device, this app" and marks it consumed, so concurrent attempts cannot
 * both succeed and a replay finds it spent. A registration challenge can never match.
 */
export async function consumeAuthChallenge(params: {
  app: ResolvedMobileApp;
  deviceId: string;
  challengeId: string;
  challengeHash: string;
}): Promise<AuthChallengeConsumeResult> {
  return withClient(async (client) => {
    const match = [params.challengeId, params.app.businessId, params.app.id, params.deviceId, params.challengeHash];
    const spent = await client.query<{
      id: string; mobile_device_id: string; public_key: string; public_key_fingerprint: string; android_package_name: string;
    }>(
      `UPDATE mobile_attestation_challenges
          SET consumed_at = now()
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 AND mobile_device_id = $4
          AND challenge_hash = $5 AND purpose = 'device_authentication'
          AND consumed_at IS NULL AND expires_at > now()
        RETURNING id, mobile_device_id, public_key, public_key_fingerprint, android_package_name`,
      match,
    );
    const row = spent.rows[0];

    if (row) {
      return {
        ok: true,
        challenge: {
          id: row.id,
          deviceId: row.mobile_device_id,
          publicKey: row.public_key,
          publicKeyFingerprint: row.public_key_fingerprint,
          androidPackageName: row.android_package_name,
        },
      };
    }

    const state = await client.query<{ consumed: boolean }>(
      `SELECT consumed_at IS NOT NULL AS consumed
         FROM mobile_attestation_challenges
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 AND mobile_device_id = $4
          AND challenge_hash = $5 AND purpose = 'device_authentication'`,
      match,
    );
    const existing = state.rows[0];

    if (!existing) {
      return { ok: false, reason: 'invalid' };
    }

    return { ok: false, reason: existing.consumed ? 'replayed' : 'expired' };
  });
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

export interface SessionTimes {
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
}

export interface CreatedSession extends SessionTimes {
  sessionId: string;
  refreshOperationId: string;
}

/**
 * Create a new session family for an authenticated device. The device row is locked so a
 * concurrent staff revocation either happens before (the device is refused) or after (the new
 * session is revoked with the device). The first session also creates the device's anonymous
 * mobile end user, which stays the stable owner of its conversations across sessions.
 */
export async function createSession(params: {
  app: ResolvedMobileApp;
  deviceId: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  requestId: string | null;
}): Promise<CreatedSession | null> {
  const { app } = params;
  const familyId = randomUUID();

  return inTransaction(async (client) => {
    const device = await client.query<{ status: string; mobile_end_user_id: string | null }>(
      `SELECT status, mobile_end_user_id
         FROM mobile_devices
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3
        FOR UPDATE`,
      [params.deviceId, app.businessId, app.id],
    );
    const row = device.rows[0];

    if (!row || row.status !== 'active') {
      return null;
    }

    let endUserId = row.mobile_end_user_id;

    if (!endUserId) {
      const created = await client.query<{ id: string }>(
        'INSERT INTO mobile_end_users (business_id, mobile_app_id, last_seen_at) VALUES ($1, $2, now()) RETURNING id',
        [app.businessId, app.id],
      );
      endUserId = created.rows[0]!.id;
      await client.query(
        'UPDATE mobile_devices SET mobile_end_user_id = $4 WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
        [params.deviceId, app.businessId, app.id, endUserId],
      );
    } else {
      await client.query(
        'UPDATE mobile_end_users SET last_seen_at = now() WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
        [endUserId, app.businessId, app.id],
      );
    }

    await client.query(
      'UPDATE mobile_devices SET last_seen_at = now() WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
      [params.deviceId, app.businessId, app.id],
    );
    // Rows past their refresh expiry can never be used again (not even for reuse detection).
    await client.query(
      `DELETE FROM mobile_sessions
        WHERE business_id = $1 AND mobile_device_id = $2 AND refresh_expires_at < now() - interval '1 day'`,
      [app.businessId, params.deviceId],
    );

    const inserted = await client.query<{ access_expires_at: Date; refresh_expires_at: Date; refresh_operation_id: string }>(
      `INSERT INTO mobile_sessions
         (business_id, mobile_app_id, mobile_device_id, mobile_end_user_id, family_id,
          access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7,
               now() + make_interval(secs => $8), now() + make_interval(secs => $9))
       RETURNING access_expires_at, refresh_expires_at, refresh_operation_id`,
      [app.businessId, app.id, params.deviceId, endUserId, familyId, params.accessTokenHash,
        params.refreshTokenHash, params.accessTtlSeconds, params.refreshTtlSeconds],
    );

    await insertAudit(client, {
      businessId: app.businessId, mobileAppId: app.id, actorUserId: null, action: 'mobile_session.created',
      changes: { deviceId: params.deviceId, sessionId: familyId }, requestId: params.requestId,
    });

    return {
      sessionId: familyId,
      accessExpiresAt: inserted.rows[0]!.access_expires_at,
      refreshExpiresAt: inserted.rows[0]!.refresh_expires_at,
      refreshOperationId: inserted.rows[0]!.refresh_operation_id,
    };
  });
}

export type RefreshResult =
  | ({ kind: 'rotated'; sessionId: string; businessId: string; refreshOperationId: string } & SessionTimes)
  | { kind: 'replayed'; businessId: string; session: RefreshReplayPayload }
  | { kind: 'invalid' }
  | { kind: 'replay_expired' }
  | { kind: 'reuse'; businessId: string }
  | { kind: 'tenant_suspended' }
  | { kind: 'app_disabled' };

/**
 * Rotate a refresh token. One transaction locks the presented row (FOR UPDATE), so two concurrent
 * refreshes with the same token are serialized: the first rotates it, the second then sees it as
 * already rotated, which is indistinguishable from a replayed stolen token and revokes the whole
 * family. The family's absolute refresh expiry is carried over, so rotation never extends it.
 */
export async function rotateRefreshToken(params: {
  publicAppId: string;
  refreshTokenHash: string;
  refreshOperationId: string | null;
  newAccessTokenHash: string;
  newRefreshTokenHash: string;
  newRefreshOperationId: string;
  newAccessToken: string;
  newRefreshToken: string;
  accessTtlSeconds: number;
  replayEncryptionKey: Buffer;
  requestId: string | null;
}): Promise<RefreshResult> {
  return inTransaction(async (client) => {
    const found = await client.query<{
      id: string; business_id: string; mobile_app_id: string; mobile_device_id: string;
      mobile_end_user_id: string; family_id: string; rotated_at: Date | null; revoked_at: Date | null;
      expired: boolean; public_app_id: string; app_status: string; business_status: string; device_status: string;
      refresh_operation_id: string; replay_active: boolean; refresh_replay_ciphertext: string | null;
    }>(
      `SELECT s.id, s.business_id, s.mobile_app_id, s.mobile_device_id, s.mobile_end_user_id, s.family_id,
              s.rotated_at, s.revoked_at, s.refresh_expires_at <= now() AS expired,
              s.refresh_operation_id,
              (s.refresh_replay_until IS NOT NULL AND s.refresh_replay_until > now()) AS replay_active,
              s.refresh_replay_ciphertext,
              a.public_app_id, a.status AS app_status, b.status AS business_status, d.status AS device_status
         FROM mobile_sessions s
         JOIN mobile_apps a ON a.business_id = s.business_id AND a.id = s.mobile_app_id
         JOIN mobile_devices d ON d.business_id = s.business_id AND d.id = s.mobile_device_id
         JOIN businesses b ON b.id = s.business_id
        WHERE s.refresh_token_hash = $1
        FOR UPDATE OF s`,
      [params.refreshTokenHash],
    );
    const row = found.rows[0];

    // Unknown token, or a token presented for another app: nothing to attribute or revoke.
    if (!row || row.public_app_id !== params.publicAppId) {
      return { kind: 'invalid' };
    }

    // Already revoked (logout, admin, an earlier reuse): refuse without further side effects.
    if (row.revoked_at) {
      return { kind: 'invalid' };
    }

    if (row.expired) {
      return { kind: 'invalid' };
    }

    if (row.device_status !== 'active') {
      await revokeFamily(client, row.business_id, row.family_id, 'device_revoked');
      return { kind: 'invalid' };
    }

    if (row.business_status !== 'active') {
      return { kind: 'tenant_suspended' };
    }

    if (row.app_status !== 'active') {
      return { kind: 'app_disabled' };
    }

    if (row.rotated_at) {
      if (params.refreshOperationId !== null && row.refresh_operation_id === params.refreshOperationId) {
        if (row.replay_active && row.refresh_replay_ciphertext) {
          return {
            kind: 'replayed',
            businessId: row.business_id,
            session: decryptRefreshReplay(row.refresh_replay_ciphertext, params.replayEncryptionKey),
          };
        }

        if (row.refresh_replay_ciphertext !== null) {
          await client.query(
            `UPDATE mobile_sessions SET refresh_replay_until = NULL, refresh_replay_ciphertext = NULL
              WHERE id = $1 AND business_id = $2`,
            [row.id, row.business_id],
          );
        }

        return { kind: 'replay_expired' };
      }

      // A rotated refresh token was presented again: treat the family as compromised.
      await revokeFamily(client, row.business_id, row.family_id, 'refresh_reuse');
      await insertAudit(client, {
        businessId: row.business_id, mobileAppId: row.mobile_app_id, actorUserId: null,
        action: 'mobile_session.refresh_reuse_detected',
        changes: { deviceId: row.mobile_device_id, sessionId: row.family_id }, requestId: params.requestId,
      });
      return { kind: 'reuse', businessId: row.business_id };
    }

    if (params.refreshOperationId !== null && params.refreshOperationId !== row.refresh_operation_id) {
      return { kind: 'invalid' };
    }

    await client.query(
      'UPDATE mobile_sessions SET rotated_at = now(), last_used_at = now() WHERE id = $1 AND business_id = $2',
      [row.id, row.business_id],
    );
    const inserted = await client.query<{ access_expires_at: Date; refresh_expires_at: Date; refresh_operation_id: string }>(
      `INSERT INTO mobile_sessions
         (business_id, mobile_app_id, mobile_device_id, mobile_end_user_id, family_id,
          access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at, refresh_operation_id)
       SELECT business_id, mobile_app_id, mobile_device_id, mobile_end_user_id, family_id, $3, $4,
              LEAST(now() + make_interval(secs => $5), refresh_expires_at), refresh_expires_at, $6
         FROM mobile_sessions
        WHERE id = $1 AND business_id = $2
       RETURNING access_expires_at, refresh_expires_at, refresh_operation_id`,
      [row.id, row.business_id, params.newAccessTokenHash, params.newRefreshTokenHash, params.accessTtlSeconds, params.newRefreshOperationId],
    );

    const issued: RefreshReplayPayload = {
      sessionId: row.family_id,
      tokenType: 'Bearer',
      accessToken: params.newAccessToken,
      accessTokenExpiresAt: inserted.rows[0]!.access_expires_at.toISOString(),
      refreshToken: params.newRefreshToken,
      refreshTokenExpiresAt: inserted.rows[0]!.refresh_expires_at.toISOString(),
      refreshOperationId: inserted.rows[0]!.refresh_operation_id,
    };
    const replayCiphertext = encryptRefreshReplay(issued, params.replayEncryptionKey);
    await client.query(
      `UPDATE mobile_sessions SET refresh_replay_until = now() + interval '60 seconds', refresh_replay_ciphertext = $3
        WHERE id = $1 AND business_id = $2`,
      [row.id, row.business_id, replayCiphertext],
    );
    await client.query(
      'UPDATE mobile_devices SET last_seen_at = now() WHERE id = $1 AND business_id = $2',
      [row.mobile_device_id, row.business_id],
    );
    await insertAudit(client, {
      businessId: row.business_id, mobileAppId: row.mobile_app_id, actorUserId: null,
      action: 'mobile_session.refreshed',
      changes: { deviceId: row.mobile_device_id, sessionId: row.family_id }, requestId: params.requestId,
    });

    return {
      kind: 'rotated',
      sessionId: row.family_id,
      businessId: row.business_id,
      accessExpiresAt: inserted.rows[0]!.access_expires_at,
      refreshExpiresAt: inserted.rows[0]!.refresh_expires_at,
      refreshOperationId: inserted.rows[0]!.refresh_operation_id,
    };
  });
}

async function revokeFamily(client: PoolClient, businessId: string, familyId: string, reason: RevokeReason): Promise<number> {
  const result = await client.query<{ mobile_app_id: string; mobile_device_id: string }>(
    `UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = $3
      WHERE business_id = $1 AND family_id = $2 AND revoked_at IS NULL
      RETURNING mobile_app_id, mobile_device_id`,
    [businessId, familyId, reason],
  );
  const device = result.rows[0];

  // Mobile 11: a compromised family (refresh reuse) must not leave a push token behind.
  if (device) {
    await removePushRegistrationInTransaction(
      client,
      { businessId, mobileAppId: device.mobile_app_id, mobileDeviceId: device.mobile_device_id },
      'logout', null, { onlyIfNoLiveSession: true },
    );
  }

  return result.rowCount ?? 0;
}

export type AccessCheck =
  | { kind: 'valid'; session: ActiveSession }
  | { kind: 'invalid' }
  | { kind: 'tenant_suspended' }
  | { kind: 'app_disabled' };

export interface ActiveSession {
  sessionId: string;
  businessId: string;
  mobileAppId: string;
  mobileDeviceId: string;
  mobileEndUserId: string;
}

/**
 * Resolve a bearer access-token hash to a live session. Expiry, rotation, revocation, device
 * state, app state, and tenant state are all evaluated against the database on every call, so a
 * revocation or suspension takes effect immediately rather than when the token expires.
 */
export async function checkAccessToken(accessTokenHash: string): Promise<AccessCheck> {
  return withClient(async (client) => {
    const result = await client.query<{
      id: string; business_id: string; mobile_app_id: string; mobile_device_id: string;
      mobile_end_user_id: string; family_id: string; stale: boolean; touch: boolean;
      app_status: string; business_status: string; device_status: string;
    }>(
      `SELECT s.id, s.business_id, s.mobile_app_id, s.mobile_device_id, s.mobile_end_user_id, s.family_id,
              (s.rotated_at IS NOT NULL OR s.revoked_at IS NOT NULL OR s.access_expires_at <= now()) AS stale,
              (s.last_used_at IS NULL OR s.last_used_at < now() - interval '1 minute') AS touch,
              a.status AS app_status, b.status AS business_status, d.status AS device_status
         FROM mobile_sessions s
         JOIN mobile_apps a ON a.business_id = s.business_id AND a.id = s.mobile_app_id
         JOIN mobile_devices d ON d.business_id = s.business_id AND d.id = s.mobile_device_id
         JOIN businesses b ON b.id = s.business_id
        WHERE s.access_token_hash = $1`,
      [accessTokenHash],
    );
    const row = result.rows[0];

    if (!row || row.stale || row.device_status !== 'active') {
      return { kind: 'invalid' };
    }

    if (row.business_status !== 'active') {
      return { kind: 'tenant_suspended' };
    }

    if (row.app_status !== 'active') {
      return { kind: 'app_disabled' };
    }

    if (row.touch) {
      await client.query(
        'UPDATE mobile_sessions SET last_used_at = now() WHERE id = $1 AND business_id = $2',
        [row.id, row.business_id],
      );
    }

    return {
      kind: 'valid',
      session: {
        sessionId: row.family_id,
        businessId: row.business_id,
        mobileAppId: row.mobile_app_id,
        mobileDeviceId: row.mobile_device_id,
        mobileEndUserId: row.mobile_end_user_id,
      },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Revocation and listing (device-side and staff-side share these; the tenant is always explicit)
// ---------------------------------------------------------------------------------------------

export interface RevocationActor {
  /** Staff user, or null when the device revokes its own sessions. */
  userId: string | null;
  requestId: string | null;
}

/** Revoke one session family belonging to a device. Returns false when no live session matched. */
export async function revokeDeviceSession(params: {
  businessId: string;
  mobileAppId: string;
  deviceId: string;
  sessionId: string;
  reason: RevokeReason;
  actor: RevocationActor;
}): Promise<boolean> {
  return inTransaction(async (client) => {
    const result = await client.query(
      `UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = $5
        WHERE business_id = $1 AND mobile_app_id = $2 AND mobile_device_id = $3 AND family_id = $4
          AND revoked_at IS NULL`,
      [params.businessId, params.mobileAppId, params.deviceId, params.sessionId, params.reason],
    );

    if ((result.rowCount ?? 0) === 0) {
      return false;
    }

    // Mobile 11: signing the last session out removes the device's push token in the same transaction.
    await removePushRegistrationInTransaction(
      client,
      { businessId: params.businessId, mobileAppId: params.mobileAppId, mobileDeviceId: params.deviceId },
      params.reason === 'admin' ? 'admin' : 'logout', params.actor.requestId, { onlyIfNoLiveSession: true },
    );

    await insertAudit(client, {
      businessId: params.businessId, mobileAppId: params.mobileAppId, actorUserId: params.actor.userId,
      action: 'mobile_session.revoked',
      changes: { deviceId: params.deviceId, sessionId: params.sessionId, reason: params.reason },
      requestId: params.actor.requestId,
    });

    return true;
  });
}

/**
 * Revoke every live session of a device and, when `revokeDevice` is set, also revoke the device
 * itself so it can never authenticate again. The device row is locked first, so a concurrent
 * session creation is ordered before or after the revocation, never missed. Returns null when the
 * device does not exist in this tenant and app.
 */
export async function revokeAllDeviceSessions(params: {
  businessId: string;
  mobileAppId: string;
  deviceId: string;
  reason: RevokeReason;
  revokeDevice: boolean;
  actor: RevocationActor;
}): Promise<{ revokedSessions: number; deviceRevoked: boolean } | null> {
  return inTransaction(async (client) => {
    const device = await client.query<{ status: string }>(
      `SELECT status FROM mobile_devices
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 FOR UPDATE`,
      [params.deviceId, params.businessId, params.mobileAppId],
    );

    if (!device.rows[0]) {
      return null;
    }

    let deviceRevoked = false;

    if (params.revokeDevice && device.rows[0].status === 'active') {
      await client.query(
        `UPDATE mobile_devices SET status = 'revoked', revoked_at = now()
          WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3`,
        [params.deviceId, params.businessId, params.mobileAppId],
      );
      deviceRevoked = true;
    }

    // Families are counted by their live row; rotated rows are history, not separate sessions.
    const revokedSessions = Number((await client.query<{ count: string }>(
      `SELECT count(*) FROM mobile_sessions
        WHERE business_id = $1 AND mobile_app_id = $2 AND mobile_device_id = $3
          AND revoked_at IS NULL AND rotated_at IS NULL`,
      [params.businessId, params.mobileAppId, params.deviceId],
    )).rows[0]!.count);
    const revoked = await client.query(
      `UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = $4
        WHERE business_id = $1 AND mobile_app_id = $2 AND mobile_device_id = $3 AND revoked_at IS NULL`,
      [params.businessId, params.mobileAppId, params.deviceId, params.reason],
    );

    // Mobile 11: every session is gone (and the device may be), so the push token goes with them.
    await removePushRegistrationInTransaction(
      client,
      { businessId: params.businessId, mobileAppId: params.mobileAppId, mobileDeviceId: params.deviceId },
      deviceRevoked ? 'device_revoked' : params.reason === 'admin' ? 'admin' : 'logout', params.actor.requestId,
    );

    if (deviceRevoked || (revoked.rowCount ?? 0) > 0) {
      await insertAudit(client, {
        businessId: params.businessId, mobileAppId: params.mobileAppId, actorUserId: params.actor.userId,
        action: deviceRevoked ? 'mobile_device.revoked' : 'mobile_session.revoked',
        changes: { deviceId: params.deviceId, sessions: revokedSessions, reason: params.reason },
        requestId: params.actor.requestId,
      });
    }

    return { revokedSessions, deviceRevoked };
  });
}

export interface DeviceSessionSummary {
  sessionId: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  refreshExpiresAt: Date;
}

/** Live session families for one device (one entry per family, however many times it rotated). */
export async function listLiveDeviceSessions(businessId: string, mobileAppId: string, deviceId: string): Promise<DeviceSessionSummary[]> {
  return withClient(async (client) => {
    const result = await client.query<{
      family_id: string; created_at: Date; last_used_at: Date | null; refresh_expires_at: Date;
    }>(
      `SELECT s.family_id, s.last_used_at, s.refresh_expires_at,
              (SELECT min(f.created_at) FROM mobile_sessions f
                WHERE f.business_id = s.business_id AND f.family_id = s.family_id) AS created_at
         FROM mobile_sessions s
        WHERE s.business_id = $1 AND s.mobile_app_id = $2 AND s.mobile_device_id = $3
          AND s.rotated_at IS NULL AND s.revoked_at IS NULL AND s.refresh_expires_at > now()
        ORDER BY created_at DESC`,
      [businessId, mobileAppId, deviceId],
    );

    return result.rows.map((row) => ({
      sessionId: row.family_id,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      refreshExpiresAt: row.refresh_expires_at,
    }));
  });
}

export interface StaffDeviceSummary {
  id: string;
  status: 'active' | 'revoked';
  integrityStatus: string;
  appVersionName: string | null;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  liveSessionCount: number;
}

/** Devices of one app in one tenant, for the staff revocation API. Null when the app is not in the tenant. */
export async function listDevicesForApp(businessId: string, mobileAppId: string): Promise<StaffDeviceSummary[] | null> {
  return withClient(async (client) => {
    const app = await client.query('SELECT 1 FROM mobile_apps WHERE id = $1 AND business_id = $2', [mobileAppId, businessId]);

    if (app.rowCount === 0) {
      return null;
    }

    const result = await client.query<{
      id: string; status: 'active' | 'revoked'; integrity_status: string; app_version: string | null;
      last_seen_at: Date | null; revoked_at: Date | null; created_at: Date; live_sessions: string;
    }>(
      `SELECT d.id, d.status, d.integrity_status, d.installation_metadata->>'appVersionName' AS app_version,
              d.last_seen_at, d.revoked_at, d.created_at,
              (SELECT count(*) FROM mobile_sessions s
                WHERE s.business_id = d.business_id AND s.mobile_device_id = d.id
                  AND s.rotated_at IS NULL AND s.revoked_at IS NULL AND s.refresh_expires_at > now()) AS live_sessions
         FROM mobile_devices d
        WHERE d.business_id = $1 AND d.mobile_app_id = $2
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT 200`,
      [businessId, mobileAppId],
    );

    return result.rows.map((row) => ({
      id: row.id,
      status: row.status,
      integrityStatus: row.integrity_status,
      appVersionName: row.app_version,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      liveSessionCount: Number(row.live_sessions),
    }));
  });
}
