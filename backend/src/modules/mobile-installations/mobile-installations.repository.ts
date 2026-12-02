import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { normalizeStoredConfig } from '../mobile-apps/mobile-apps.validation.js';
import type { MobileAppConfig, MobileAppStatus } from '../mobile-apps/mobile-apps.types.js';
import type { InstallationMetadata } from './mobile-installations.validation.js';

// Public-path storage for installation registration. These queries resolve the tenant from
// public_app_id, so they cannot run under a per-tenant RLS role; they run as the application
// database user and scope every statement by the business_id / mobile_app_id they just resolved.

export interface ResolvedMobileApp {
  id: string;
  businessId: string;
  publicAppId: string;
  androidPackageName: string;
  status: MobileAppStatus;
  config: MobileAppConfig;
  businessActive: boolean;
}

export type IntegrityStatus = 'unverified' | 'passed' | 'failed';

export interface ChallengeRecord {
  id: string;
  businessId: string;
  mobileAppId: string;
  publicKey: string;
  publicKeyAlgorithm: string;
  publicKeyFingerprint: string;
  androidPackageName: string;
}

export type ChallengeConsumeResult =
  | { ok: true; challenge: ChallengeRecord }
  | { ok: false; reason: 'invalid' | 'expired' | 'replayed' };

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

export async function findMobileAppByPublicId(publicAppId: string): Promise<ResolvedMobileApp | null> {
  return withClient(async (client) => {
    const result = await client.query<{
      id: string; business_id: string; public_app_id: string; android_package_name: string;
      status: MobileAppStatus; config: unknown; business_status: string;
    }>(
      `SELECT a.id, a.business_id, a.public_app_id, a.android_package_name, a.status, a.config,
              b.status AS business_status
         FROM mobile_apps a
         JOIN businesses b ON b.id = a.business_id
        WHERE a.public_app_id = $1`,
      [publicAppId],
    );
    const row = result.rows[0];

    return row
      ? {
          id: row.id,
          businessId: row.business_id,
          publicAppId: row.public_app_id,
          androidPackageName: row.android_package_name,
          status: row.status,
          config: normalizeStoredConfig(row.config),
          businessActive: row.business_status === 'active',
        }
      : null;
  });
}

/**
 * Insert a challenge unless the app already issued its hourly cap (a durable backstop that holds
 * even when Redis rate limiting is off). Also prunes this app's long-expired rows.
 */
export async function createChallenge(params: {
  app: ResolvedMobileApp;
  challengeHash: string;
  publicKey: string;
  fingerprint: string;
  ttlSeconds: number;
  hourlyCap: number;
}): Promise<{ id: string; expiresAt: Date } | null> {
  return inTransaction(async (client) => {
    // Serialize issuance per app so the cap check cannot be raced.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`mobile-challenge:${params.app.id}`]);
    await client.query(
      `DELETE FROM mobile_attestation_challenges
        WHERE business_id = $1 AND mobile_app_id = $2 AND expires_at < now() - interval '1 hour'`,
      [params.app.businessId, params.app.id],
    );
    const issued = await client.query<{ count: string }>(
      `SELECT count(*) FROM mobile_attestation_challenges
        WHERE business_id = $1 AND mobile_app_id = $2 AND created_at > now() - interval '1 hour'
          AND purpose = 'installation_registration'`,
      [params.app.businessId, params.app.id],
    );

    if (Number(issued.rows[0]!.count) >= params.hourlyCap) {
      return null;
    }

    const inserted = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO mobile_attestation_challenges
         (business_id, mobile_app_id, challenge_hash, public_key, public_key_algorithm,
          public_key_fingerprint, android_package_name, expires_at)
       VALUES ($1, $2, $3, $4, 'ecdsa-p256', $5, $6, now() + make_interval(secs => $7))
       RETURNING id, expires_at`,
      [params.app.businessId, params.app.id, params.challengeHash, params.publicKey, params.fingerprint,
        params.app.androidPackageName, params.ttlSeconds],
    );

    return { id: inserted.rows[0]!.id, expiresAt: inserted.rows[0]!.expires_at };
  });
}

/**
 * Atomically spend a challenge. The single UPDATE both checks "unspent and unexpired" and marks it
 * consumed, so two concurrent registrations cannot both succeed and a replay finds it spent. The
 * challenge is matched by its hash, id, and the app the public_app_id resolved to.
 */
export async function consumeChallenge(params: {
  app: ResolvedMobileApp;
  challengeId: string;
  challengeHash: string;
}): Promise<ChallengeConsumeResult> {
  return withClient(async (client) => {
    const spent = await client.query<{
      id: string; business_id: string; mobile_app_id: string; public_key: string;
      public_key_algorithm: string; public_key_fingerprint: string; android_package_name: string;
    }>(
      `UPDATE mobile_attestation_challenges
          SET consumed_at = now()
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 AND challenge_hash = $4
          AND purpose = 'installation_registration'
          AND consumed_at IS NULL AND expires_at > now()
        RETURNING id, business_id, mobile_app_id, public_key, public_key_algorithm,
                  public_key_fingerprint, android_package_name`,
      [params.challengeId, params.app.businessId, params.app.id, params.challengeHash],
    );
    const row = spent.rows[0];

    if (row) {
      return {
        ok: true,
        challenge: {
          id: row.id,
          businessId: row.business_id,
          mobileAppId: row.mobile_app_id,
          publicKey: row.public_key,
          publicKeyAlgorithm: row.public_key_algorithm,
          publicKeyFingerprint: row.public_key_fingerprint,
          androidPackageName: row.android_package_name,
        },
      };
    }

    const state = await client.query<{ consumed: boolean; expired: boolean }>(
      `SELECT consumed_at IS NOT NULL AS consumed, expires_at <= now() AS expired
         FROM mobile_attestation_challenges
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 AND challenge_hash = $4
          AND purpose = 'installation_registration'`,
      [params.challengeId, params.app.businessId, params.app.id, params.challengeHash],
    );
    const existing = state.rows[0];

    if (!existing) {
      return { ok: false, reason: 'invalid' };
    }

    return { ok: false, reason: existing.consumed ? 'replayed' : 'expired' };
  });
}

export interface RegisteredDevice {
  id: string;
  created: boolean;
  integrityStatus: IntegrityStatus;
}

/**
 * Create the device, or refresh it when the same key re-registers (a reinstall with a surviving
 * key, or a retry). A revoked device is never reactivated. The audit row is in the same transaction.
 */
export async function registerDevice(params: {
  challenge: ChallengeRecord;
  integrityStatus: IntegrityStatus;
  metadata: InstallationMetadata;
  requestId: string | null;
}): Promise<RegisteredDevice | null> {
  const { challenge } = params;

  return inTransaction(async (client) => {
    const result = await client.query<{ id: string; inserted: boolean; integrity_status: IntegrityStatus }>(
      `INSERT INTO mobile_devices
         (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint,
          android_package_name, installation_metadata, integrity_status, integrity_checked_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, CASE WHEN $8 = 'unverified' THEN NULL ELSE now() END, now())
       ON CONFLICT (mobile_app_id, public_key_fingerprint) DO UPDATE
          SET android_package_name = EXCLUDED.android_package_name,
              installation_metadata = EXCLUDED.installation_metadata,
              integrity_status = EXCLUDED.integrity_status,
              integrity_checked_at = EXCLUDED.integrity_checked_at,
              last_seen_at = now()
        WHERE mobile_devices.status = 'active' AND mobile_devices.business_id = EXCLUDED.business_id
       RETURNING id, (xmax = 0) AS inserted, integrity_status`,
      [challenge.businessId, challenge.mobileAppId, challenge.publicKey, challenge.publicKeyAlgorithm,
        challenge.publicKeyFingerprint, challenge.androidPackageName, JSON.stringify(params.metadata),
        params.integrityStatus],
    );
    const row = result.rows[0];

    if (!row) {
      return null;
    }

    await client.query(
      `INSERT INTO mobile_app_audit_events (business_id, mobile_app_id, actor_user_id, action, changes, request_id)
       VALUES ($1, $2, NULL, $3, $4::jsonb, $5)`,
      [challenge.businessId, challenge.mobileAppId,
        row.inserted ? 'mobile_device.registered' : 'mobile_device.reregistered',
        JSON.stringify({ deviceId: row.id, publicKeyFingerprint: challenge.publicKeyFingerprint, integrityStatus: row.integrity_status }),
        params.requestId],
    );

    return { id: row.id, created: row.inserted, integrityStatus: row.integrity_status };
  });
}

/** Best-effort audit row for a rejected registration; never throws into the request path. */
export async function recordRejection(app: ResolvedMobileApp, reason: string, requestId: string | null): Promise<void> {
  try {
    await withClient((client) => client.query(
      `INSERT INTO mobile_app_audit_events (business_id, mobile_app_id, actor_user_id, action, changes, request_id)
       VALUES ($1, $2, NULL, 'mobile_device.registration_rejected', $3::jsonb, $4)`,
      [app.businessId, app.id, JSON.stringify({ reason }), requestId],
    ));
  } catch {
    // Audit failure must not mask the original rejection.
  }
}
