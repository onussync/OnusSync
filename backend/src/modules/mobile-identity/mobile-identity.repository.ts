import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import type { IdentityAlgorithm } from './mobile-identity.crypto.js';

// Storage for optional customer identity on mobile end users (Mobile 08). The mobile paths run
// with the tenant, app, device and end user taken from a verified device session; the staff paths
// with the business from verified membership. Every statement is scoped by those values and no
// statement accepts a client-supplied tenant. Audit rows are written in the same transaction as the
// change they describe and never contain assertions, nonces, keys or the raw customer ID.

type AuditAction =
  | 'mobile_identity_key.created' | 'mobile_identity_key.revoked'
  | 'mobile_customer.linked' | 'mobile_customer.unlinked' | 'mobile_customer.link_rejected';

export const MAX_ACTIVE_IDENTITY_KEYS_PER_APP = 5;

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;

  try {
    client = await postgresPool.connect();
  } catch {
    throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database is unavailable.');
  }

  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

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

/**
 * A stable, non-reversible reference for audit rows: the tenant's customer ID is opaque but may
 * still identify a person to the tenant, so the audit trail keeps only a short hash of it.
 */
export function customerRef(businessId: string, externalCustomerId: string): string {
  return createHash('sha256').update(`${businessId}:${externalCustomerId}`).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------------------------
// Staff: identity verification keys
// ---------------------------------------------------------------------------------------------

export interface IdentityKeySummary {
  keyId: string;
  algorithm: IdentityAlgorithm;
  publicKeyFingerprint: string;
  status: 'active' | 'revoked';
  createdAt: Date;
  revokedAt: Date | null;
}

interface KeyRow {
  key_id: string; algorithm: IdentityAlgorithm; public_key_fingerprint: string;
  status: 'active' | 'revoked'; created_at: Date; revoked_at: Date | null;
}

const mapKey = (row: KeyRow): IdentityKeySummary => ({
  keyId: row.key_id,
  algorithm: row.algorithm,
  publicKeyFingerprint: row.public_key_fingerprint,
  status: row.status,
  createdAt: row.created_at,
  revokedAt: row.revoked_at,
});

const KEY_COLUMNS = 'key_id, algorithm, public_key_fingerprint, status, created_at, revoked_at';

/** Null when the app does not exist in this tenant. */
export async function listIdentityKeys(businessId: string, mobileAppId: string): Promise<IdentityKeySummary[] | null> {
  const app = await postgresPool.query('SELECT 1 FROM mobile_apps WHERE id = $1 AND business_id = $2', [mobileAppId, businessId]);

  if (app.rowCount === 0) return null;

  const result = await postgresPool.query<KeyRow>(
    `SELECT ${KEY_COLUMNS} FROM mobile_identity_keys
      WHERE business_id = $1 AND mobile_app_id = $2 ORDER BY created_at DESC, key_id`,
    [businessId, mobileAppId],
  );

  return result.rows.map(mapKey);
}

/** Null when the app does not exist in this tenant. */
export async function createIdentityKey(params: {
  businessId: string; mobileAppId: string; actorUserId: string; requestId: string | null;
  keyId: string; algorithm: IdentityAlgorithm; publicKey: string; publicKeyFingerprint: string;
}): Promise<IdentityKeySummary | null> {
  try {
    return await inTransaction(async (client) => {
      // Locking the app row serializes key creation, so the active-key cap cannot be raced past.
      const app = await client.query(
        'SELECT 1 FROM mobile_apps WHERE id = $1 AND business_id = $2 FOR UPDATE',
        [params.mobileAppId, params.businessId],
      );

      if (app.rowCount === 0) return null;

      const active = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM mobile_identity_keys
          WHERE business_id = $1 AND mobile_app_id = $2 AND status = 'active'`,
        [params.businessId, params.mobileAppId],
      );

      if (active.rows[0]!.n >= MAX_ACTIVE_IDENTITY_KEYS_PER_APP) {
        throw new HttpError(409, 'IDENTITY_KEY_LIMIT_REACHED', 'Revoke an identity key before adding another.');
      }

      const inserted = await client.query<KeyRow>(
        `INSERT INTO mobile_identity_keys
           (business_id, mobile_app_id, key_id, algorithm, public_key, public_key_fingerprint, created_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${KEY_COLUMNS}`,
        [params.businessId, params.mobileAppId, params.keyId, params.algorithm, params.publicKey,
          params.publicKeyFingerprint, params.actorUserId],
      );
      await insertAudit(client, {
        businessId: params.businessId, mobileAppId: params.mobileAppId, actorUserId: params.actorUserId,
        action: 'mobile_identity_key.created',
        changes: { keyId: params.keyId, algorithm: params.algorithm, fingerprint: params.publicKeyFingerprint },
        requestId: params.requestId,
      });

      return mapKey(inserted.rows[0]!);
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new HttpError(409, 'IDENTITY_KEY_EXISTS', 'An identity key with this keyId already exists for this app.');
    }

    throw error;
  }
}

/** Revoke a key so it can no longer verify new assertions. False when no active key matched. */
export async function revokeIdentityKey(params: {
  businessId: string; mobileAppId: string; keyId: string; actorUserId: string; requestId: string | null;
}): Promise<boolean> {
  return inTransaction(async (client) => {
    const revoked = await client.query(
      `UPDATE mobile_identity_keys SET status = 'revoked', revoked_at = now()
        WHERE business_id = $1 AND mobile_app_id = $2 AND key_id = $3 AND status = 'active'`,
      [params.businessId, params.mobileAppId, params.keyId],
    );

    if (revoked.rowCount === 0) return false;

    await insertAudit(client, {
      businessId: params.businessId, mobileAppId: params.mobileAppId, actorUserId: params.actorUserId,
      action: 'mobile_identity_key.revoked', changes: { keyId: params.keyId }, requestId: params.requestId,
    });

    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// Mobile: nonces, key lookup, linking
// ---------------------------------------------------------------------------------------------

export interface DeviceScope {
  businessId: string;
  mobileAppId: string;
  mobileDeviceId: string;
}

/** Issue a nonce for the calling device unless it hit its hourly cap (a durable backstop beyond Redis). */
export async function createIdentityNonce(params: {
  scope: DeviceScope; nonceHash: string; ttlSeconds: number; perDeviceCap: number;
}): Promise<{ expiresAt: Date } | null> {
  const { scope } = params;

  return inTransaction(async (client) => {
    const device = await client.query(
      `SELECT 1 FROM mobile_devices
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3
        FOR UPDATE`,
      [scope.mobileDeviceId, scope.businessId, scope.mobileAppId],
    );

    if (device.rowCount !== 1) return null;

    await client.query(
      `DELETE FROM mobile_identity_nonces
        WHERE business_id = $1 AND mobile_device_id = $2 AND expires_at < now() - interval '1 hour'`,
      [scope.businessId, scope.mobileDeviceId],
    );
    const count = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM mobile_identity_nonces
        WHERE business_id = $1 AND mobile_device_id = $2 AND created_at > now() - interval '1 hour'`,
      [scope.businessId, scope.mobileDeviceId],
    );

    if (count.rows[0]!.n >= params.perDeviceCap) return null;

    const inserted = await client.query<{ expires_at: Date }>(
      `INSERT INTO mobile_identity_nonces (business_id, mobile_app_id, mobile_device_id, nonce_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
       RETURNING expires_at`,
      [scope.businessId, scope.mobileAppId, scope.mobileDeviceId, params.nonceHash, params.ttlSeconds],
    );

    return { expiresAt: inserted.rows[0]!.expires_at };
  });
}

export interface ActiveIdentityKey {
  algorithm: IdentityAlgorithm;
  publicKey: string;
}

/** An active key of this app only; another app's or tenant's key, or a revoked one, is invisible. */
export async function findActiveIdentityKey(businessId: string, mobileAppId: string, keyId: string): Promise<ActiveIdentityKey | null> {
  const result = await postgresPool.query<{ algorithm: IdentityAlgorithm; public_key: string }>(
    `SELECT algorithm, public_key FROM mobile_identity_keys
      WHERE business_id = $1 AND mobile_app_id = $2 AND key_id = $3 AND status = 'active'`,
    [businessId, mobileAppId, keyId],
  );
  const row = result.rows[0];

  return row ? { algorithm: row.algorithm, publicKey: row.public_key } : null;
}

export type LinkResult =
  | { kind: 'linked'; mode: 'converted' | 'merged'; movedConversations: number }
  | { kind: 'already_linked' }
  | { kind: 'linked_to_other_customer' }
  | { kind: 'nonce_invalid' }
  | { kind: 'device_unavailable' };

/**
 * Link the calling device to a verified customer, in one transaction:
 *   1. lock the device (a concurrent revocation is ordered before or after, never missed);
 *   2. spend the nonce, which only matches an unspent, unexpired nonce issued to THIS device;
 *   3. serialize all links of this customer (advisory lock), then lock the affected end users;
 *   4. either give the device's anonymous user the customer ID (first device), or move the device
 *      onto the existing customer's end user (further devices) together with its conversations,
 *      live and past sessions, and delete the now-empty anonymous user.
 * A device already linked to a different customer must unlink first, so one device cannot be
 * silently re-pointed at another account.
 */
export async function linkDeviceToCustomer(params: {
  scope: DeviceScope; nonceHash: string; externalCustomerId: string; requestId: string | null;
}): Promise<LinkResult> {
  const { scope, externalCustomerId } = params;

  return inTransaction(async (client): Promise<LinkResult> => {
    const device = await client.query<{ status: string; mobile_end_user_id: string | null }>(
      `SELECT status, mobile_end_user_id FROM mobile_devices
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 FOR UPDATE`,
      [scope.mobileDeviceId, scope.businessId, scope.mobileAppId],
    );
    const deviceRow = device.rows[0];

    if (!deviceRow || deviceRow.status !== 'active' || !deviceRow.mobile_end_user_id) {
      return { kind: 'device_unavailable' };
    }

    const nonce = await client.query(
      `UPDATE mobile_identity_nonces SET consumed_at = now()
        WHERE nonce_hash = $1 AND business_id = $2 AND mobile_app_id = $3 AND mobile_device_id = $4
          AND consumed_at IS NULL AND expires_at > now()`,
      [params.nonceHash, scope.businessId, scope.mobileAppId, scope.mobileDeviceId],
    );

    if (nonce.rowCount !== 1) return { kind: 'nonce_invalid' };

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `mobile-identity:${scope.mobileAppId}:${externalCustomerId}`,
    ]);

    const currentId = deviceRow.mobile_end_user_id;
    const users = await client.query<{ id: string; external_user_id: string | null }>(
      `SELECT id, external_user_id FROM mobile_end_users
        WHERE business_id = $1 AND mobile_app_id = $2 AND (id = $3 OR external_user_id = $4)
        ORDER BY id FOR UPDATE`,
      [scope.businessId, scope.mobileAppId, currentId, externalCustomerId],
    );
    const current = users.rows.find((row) => row.id === currentId);
    const target = users.rows.find((row) => row.external_user_id === externalCustomerId);

    if (!current) return { kind: 'device_unavailable' };

    if (current.external_user_id === externalCustomerId) return { kind: 'already_linked' };

    if (current.external_user_id !== null) return { kind: 'linked_to_other_customer' };

    const ref = customerRef(scope.businessId, externalCustomerId);

    if (!target) {
      // First device of this customer: the anonymous user simply becomes the customer, so its
      // conversations and sessions stay exactly where they are.
      await client.query(
        'UPDATE mobile_end_users SET external_user_id = $4 WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
        [currentId, scope.businessId, scope.mobileAppId, externalCustomerId],
      );
      await insertAudit(client, {
        businessId: scope.businessId, mobileAppId: scope.mobileAppId, actorUserId: null,
        action: 'mobile_customer.linked',
        changes: { deviceId: scope.mobileDeviceId, customerRef: ref, mode: 'converted', movedConversations: 0 },
        requestId: params.requestId,
      });

      return { kind: 'linked', mode: 'converted', movedConversations: 0 };
    }

    // Another device of an existing customer: move this device onto the customer's end user.
    const moved = await client.query(
      'UPDATE conversations SET mobile_end_user_id = $3 WHERE business_id = $1 AND mobile_end_user_id = $2',
      [scope.businessId, currentId, target.id],
    );
    await client.query(
      'UPDATE mobile_sessions SET mobile_end_user_id = $3 WHERE business_id = $1 AND mobile_end_user_id = $2',
      [scope.businessId, currentId, target.id],
    );
    await client.query(
      'UPDATE mobile_devices SET mobile_end_user_id = $4 WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
      [scope.mobileDeviceId, scope.businessId, scope.mobileAppId, target.id],
    );
    await client.query(
      `DELETE FROM mobile_end_users
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 AND external_user_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM mobile_devices WHERE business_id = $2 AND mobile_end_user_id = $1)`,
      [currentId, scope.businessId, scope.mobileAppId],
    );
    await client.query(
      'UPDATE mobile_end_users SET last_seen_at = now() WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
      [target.id, scope.businessId, scope.mobileAppId],
    );
    await insertAudit(client, {
      businessId: scope.businessId, mobileAppId: scope.mobileAppId, actorUserId: null,
      action: 'mobile_customer.linked',
      changes: { deviceId: scope.mobileDeviceId, customerRef: ref, mode: 'merged', movedConversations: moved.rowCount ?? 0 },
      requestId: params.requestId,
    });

    return { kind: 'linked', mode: 'merged', movedConversations: moved.rowCount ?? 0 };
  });
}

/**
 * Detach the calling device from its customer. The device gets a fresh anonymous end user, so
 * the customer's conversations stay with the customer and are not visible to whoever uses the
 * device next. Other linked devices are unaffected. Returns false when the device was anonymous.
 */
export async function unlinkDeviceFromCustomer(params: { scope: DeviceScope; requestId: string | null }): Promise<boolean> {
  const { scope } = params;

  return inTransaction(async (client) => {
    const device = await client.query<{ status: string; mobile_end_user_id: string | null }>(
      `SELECT status, mobile_end_user_id FROM mobile_devices
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 FOR UPDATE`,
      [scope.mobileDeviceId, scope.businessId, scope.mobileAppId],
    );
    const row = device.rows[0];

    if (!row || row.status !== 'active' || !row.mobile_end_user_id) return false;

    const user = await client.query<{ external_user_id: string | null }>(
      `SELECT external_user_id FROM mobile_end_users
        WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 FOR UPDATE`,
      [row.mobile_end_user_id, scope.businessId, scope.mobileAppId],
    );
    const externalId = user.rows[0]?.external_user_id;

    if (!externalId) return false;

    const fresh = await client.query<{ id: string }>(
      'INSERT INTO mobile_end_users (business_id, mobile_app_id, last_seen_at) VALUES ($1, $2, now()) RETURNING id',
      [scope.businessId, scope.mobileAppId],
    );
    const freshId = fresh.rows[0]!.id;

    await client.query(
      `UPDATE mobile_sessions SET mobile_end_user_id = $4
        WHERE business_id = $1 AND mobile_device_id = $2 AND mobile_end_user_id = $3`,
      [scope.businessId, scope.mobileDeviceId, row.mobile_end_user_id, freshId],
    );
    await client.query(
      'UPDATE mobile_devices SET mobile_end_user_id = $4 WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3',
      [scope.mobileDeviceId, scope.businessId, scope.mobileAppId, freshId],
    );
    await insertAudit(client, {
      businessId: scope.businessId, mobileAppId: scope.mobileAppId, actorUserId: null,
      action: 'mobile_customer.unlinked',
      changes: { deviceId: scope.mobileDeviceId, customerRef: customerRef(scope.businessId, externalId) },
      requestId: params.requestId,
    });

    return true;
  });
}

export async function isEndUserIdentified(businessId: string, mobileAppId: string, mobileEndUserId: string): Promise<boolean> {
  const result = await postgresPool.query<{ identified: boolean }>(
    `SELECT external_user_id IS NOT NULL AS identified FROM mobile_end_users
      WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3`,
    [mobileEndUserId, businessId, mobileAppId],
  );

  return result.rows[0]?.identified ?? false;
}

/** Best-effort audit row for a rejected link attempt; never throws into the request path. */
export async function recordLinkRejection(scope: DeviceScope, reason: string, requestId: string | null): Promise<void> {
  try {
    await inTransaction((client) => insertAudit(client, {
      businessId: scope.businessId, mobileAppId: scope.mobileAppId, actorUserId: null,
      action: 'mobile_customer.link_rejected', changes: { deviceId: scope.mobileDeviceId, reason }, requestId,
    }));
  } catch {
    // Audit failure must not mask the original rejection.
  }
}
