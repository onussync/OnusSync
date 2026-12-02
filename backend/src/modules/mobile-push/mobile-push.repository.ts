import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { hashToken } from '../../utils/tokens.js';
import type {
  ClaimedPushDelivery, PushEventType, PushPreferences, PushRegistration, RegistrationOutcome, SendContext, SkipReason,
} from './mobile-push.types.js';

// Storage for FCM tokens and the push outbox (Mobile 11). Session-scoped paths receive the tenant,
// app, and device from the verified mobile session and filter every statement by them; the worker
// paths re-derive eligibility from the database at send time. No statement here takes a
// client-supplied tenant, app, device, or customer identifier.

type AuditAction =
  | 'mobile_push_token.registered' | 'mobile_push_token.rotated' | 'mobile_push_token.updated'
  | 'mobile_push_token.removed' | 'mobile_push_token.invalidated';

export interface DeviceScope {
  businessId: string;
  mobileAppId: string;
  mobileDeviceId: string;
}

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

/** Audit rows hold identifiers and reasons only: never a token, its hash, or notification content. */
async function insertAudit(
  client: Pick<PoolClient, 'query'>,
  scope: DeviceScope,
  action: AuditAction,
  changes: Record<string, string | number | boolean | null>,
  requestId: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO mobile_app_audit_events (business_id, mobile_app_id, actor_user_id, action, changes, request_id)
     VALUES ($1, $2, NULL, $3, $4::jsonb, $5)`,
    [scope.businessId, scope.mobileAppId, action, JSON.stringify({ deviceId: scope.mobileDeviceId, ...changes }), requestId],
  );
}

const PREFERENCE_COLUMNS = 'notify_handoff_replies, notify_handoff_status, notify_conversation_updates';

interface PreferenceRow {
  notify_handoff_replies: boolean;
  notify_handoff_status: boolean;
  notify_conversation_updates: boolean;
}

const toPreferences = (row: PreferenceRow): PushPreferences => ({
  handoffReplies: row.notify_handoff_replies,
  handoffStatus: row.notify_handoff_status,
  conversationUpdates: row.notify_conversation_updates,
});

const DEFAULT_PREFERENCES: PushPreferences = { handoffReplies: true, handoffStatus: true, conversationUpdates: true };

// ---------------------------------------------------------------------------------------------
// Token registration (device session scoped)
// ---------------------------------------------------------------------------------------------

/**
 * Register or rotate the calling device's FCM token. The device row is locked first so a
 * concurrent revocation is ordered before or after this call, never missed: a revoked device
 * cannot register. A token already held by a different, non-revoked device is refused (409)
 * rather than moved, so knowing a token never lets one install take over another's notifications.
 */
export async function upsertPushToken(params: {
  scope: DeviceScope;
  token: string;
  appVersionName: string | null;
  preferences: Partial<PushPreferences>;
  requestId: string | null;
}): Promise<{ outcome: RegistrationOutcome; preferences: PushPreferences }> {
  const { scope } = params;
  const tokenHash = hashToken(params.token);

  try {
    return await inTransaction(async (client) => {
      const device = await client.query<{ status: string }>(
        `SELECT status FROM mobile_devices
          WHERE id = $1 AND business_id = $2 AND mobile_app_id = $3 FOR UPDATE`,
        [scope.mobileDeviceId, scope.businessId, scope.mobileAppId],
      );

      if (device.rows[0]?.status !== 'active') {
        throw new HttpError(403, 'MOBILE_DEVICE_REVOKED', 'This device is no longer authorized.');
      }

      const holder = await client.query<{ mobile_device_id: string; device_status: string }>(
        `SELECT t.mobile_device_id, d.status AS device_status
           FROM mobile_push_tokens t
           JOIN mobile_devices d ON d.business_id = t.business_id AND d.id = t.mobile_device_id
          WHERE t.fcm_token_hash = $1`,
        [tokenHash],
      );
      const other = holder.rows[0];

      if (other && other.mobile_device_id !== scope.mobileDeviceId) {
        if (other.device_status !== 'revoked') {
          throw tokenConflict();
        }
        await client.query('DELETE FROM mobile_push_tokens WHERE fcm_token_hash = $1', [tokenHash]);
      }

      const existing = await client.query<{ fcm_token_hash: string } & PreferenceRow>(
        `SELECT fcm_token_hash, ${PREFERENCE_COLUMNS} FROM mobile_push_tokens
          WHERE business_id = $1 AND mobile_device_id = $2 FOR UPDATE`,
        [scope.businessId, scope.mobileDeviceId],
      );
      const current = existing.rows[0];
      const merged: PushPreferences = {
        ...(current ? toPreferences(current) : DEFAULT_PREFERENCES),
        ...params.preferences,
      };

      let outcome: RegistrationOutcome;

      if (!current) {
        await client.query(
          `INSERT INTO mobile_push_tokens
             (business_id, mobile_app_id, mobile_device_id, fcm_token, fcm_token_hash,
              notify_handoff_replies, notify_handoff_status, notify_conversation_updates, app_version_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [scope.businessId, scope.mobileAppId, scope.mobileDeviceId, params.token, tokenHash,
            merged.handoffReplies, merged.handoffStatus, merged.conversationUpdates, params.appVersionName],
        );
        outcome = 'registered';
      } else {
        await client.query(
          `UPDATE mobile_push_tokens
              SET fcm_token = $3, fcm_token_hash = $4, notify_handoff_replies = $5, notify_handoff_status = $6,
                  notify_conversation_updates = $7, app_version_name = COALESCE($8, app_version_name),
                  last_registered_at = now()
            WHERE business_id = $1 AND mobile_device_id = $2`,
          [scope.businessId, scope.mobileDeviceId, params.token, tokenHash,
            merged.handoffReplies, merged.handoffStatus, merged.conversationUpdates, params.appVersionName],
        );
        outcome = current.fcm_token_hash === tokenHash ? 'updated' : 'rotated';
      }

      await insertAudit(client, scope, `mobile_push_token.${outcome}`, {}, params.requestId);

      return { outcome, preferences: merged };
    });
  } catch (error) {
    // A concurrent registration of the same token on another device lost the unique-index race.
    if ((error as { code?: string }).code === '23505') {
      throw tokenConflict();
    }
    throw error;
  }
}

const tokenConflict = () => new HttpError(409, 'PUSH_TOKEN_CONFLICT', 'This push token cannot be registered for this device.');

export async function getPushRegistration(scope: DeviceScope): Promise<PushRegistration> {
  const result = await postgresPool.query<PreferenceRow & { last_registered_at: Date }>(
    `SELECT ${PREFERENCE_COLUMNS}, last_registered_at FROM mobile_push_tokens
      WHERE business_id = $1 AND mobile_app_id = $2 AND mobile_device_id = $3`,
    [scope.businessId, scope.mobileAppId, scope.mobileDeviceId],
  );
  const row = result.rows[0];

  return row
    ? { registered: true, preferences: toPreferences(row), lastRegisteredAt: row.last_registered_at }
    : { registered: false, preferences: DEFAULT_PREFERENCES, lastRegisteredAt: null };
}

/** Update preferences of the calling device's registration. Returns null when no token is registered. */
export async function updatePushPreferences(params: {
  scope: DeviceScope;
  preferences: Partial<PushPreferences>;
  requestId: string | null;
}): Promise<PushPreferences | null> {
  const { scope, preferences } = params;

  return inTransaction(async (client) => {
    const result = await client.query<PreferenceRow>(
      `UPDATE mobile_push_tokens
          SET notify_handoff_replies = COALESCE($4, notify_handoff_replies),
              notify_handoff_status = COALESCE($5, notify_handoff_status),
              notify_conversation_updates = COALESCE($6, notify_conversation_updates)
        WHERE business_id = $1 AND mobile_app_id = $2 AND mobile_device_id = $3
        RETURNING ${PREFERENCE_COLUMNS}`,
      [scope.businessId, scope.mobileAppId, scope.mobileDeviceId,
        preferences.handoffReplies ?? null, preferences.handoffStatus ?? null, preferences.conversationUpdates ?? null],
    );

    if (!result.rows[0]) return null;

    await insertAudit(client, scope, 'mobile_push_token.updated', { preferencesChanged: true }, params.requestId);
    return toPreferences(result.rows[0]);
  });
}

/**
 * Delete a device's push registration and skip its not-yet-sent deliveries. Takes the caller's
 * transaction so session and device revocation remove the token atomically with the revocation.
 * `onlyIfNoLiveSession` keeps the token when another session of the device is still signed in.
 */
export async function removePushRegistrationInTransaction(
  client: Pick<PoolClient, 'query'>,
  scope: DeviceScope,
  reason: 'logout' | 'device_revoked' | 'admin' | 'unregistered',
  requestId: string | null,
  options: { onlyIfNoLiveSession?: boolean } = {},
): Promise<boolean> {
  if (options.onlyIfNoLiveSession) {
    const live = await client.query(
      `SELECT 1 FROM mobile_sessions
        WHERE business_id = $1 AND mobile_device_id = $2 AND revoked_at IS NULL AND rotated_at IS NULL
          AND refresh_expires_at > now() LIMIT 1`,
      [scope.businessId, scope.mobileDeviceId],
    );
    if (live.rows.length > 0) return false;
  }

  const removed = await client.query(
    'DELETE FROM mobile_push_tokens WHERE business_id = $1 AND mobile_app_id = $2 AND mobile_device_id = $3',
    [scope.businessId, scope.mobileAppId, scope.mobileDeviceId],
  );

  if ((removed.rowCount ?? 0) === 0) return false;

  await client.query(
    `UPDATE mobile_push_deliveries SET status = 'skipped', last_error_code = 'token_removed'
      WHERE business_id = $1 AND mobile_device_id = $2 AND status = 'queued'`,
    [scope.businessId, scope.mobileDeviceId],
  );
  await insertAudit(client, scope, 'mobile_push_token.removed', { reason }, requestId);

  return true;
}

export async function removePushRegistration(scope: DeviceScope, requestId: string | null): Promise<boolean> {
  return inTransaction((client) => removePushRegistrationInTransaction(client, scope, 'unregistered', requestId));
}

// ---------------------------------------------------------------------------------------------
// Outbox: enqueue (producer side)
// ---------------------------------------------------------------------------------------------

/** The identifier of the conversation's most recent handoff, used to make status events idempotent. */
export async function findLatestHandoffId(businessId: string, conversationId: string): Promise<string | null> {
  const result = await postgresPool.query<{ id: string }>(
    `SELECT id FROM conversation_handoffs
      WHERE business_id = $1 AND conversation_id = $2
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [businessId, conversationId],
  );

  return result.rows[0]?.id ?? null;
}

/**
 * Queue one delivery per eligible device of the conversation's owner. Eligibility here: a mobile
 * conversation that still exists, an active device with a registered token and the matching
 * preference turned on, in an active app of an active tenant. The unique (device, event key)
 * index makes a repeat of the same fact a no-op, so an event is never queued twice.
 */
export async function enqueuePushDeliveries(params: {
  businessId: string;
  conversationId: string;
  eventType: PushEventType;
  eventKey: string;
}): Promise<number> {
  const result = await postgresPool.query(
    `INSERT INTO mobile_push_deliveries
       (business_id, mobile_app_id, mobile_device_id, conversation_id, event_type, event_key, max_attempts)
     SELECT c.business_id, d.mobile_app_id, d.id, c.id, $3, $4, $5
       FROM conversations c
       JOIN mobile_devices d ON d.business_id = c.business_id AND d.mobile_end_user_id = c.mobile_end_user_id
                            AND d.status = 'active'
       JOIN mobile_apps a ON a.business_id = d.business_id AND a.id = d.mobile_app_id AND a.status = 'active'
       JOIN businesses b ON b.id = c.business_id AND b.status = 'active'
       JOIN mobile_push_tokens t ON t.business_id = d.business_id AND t.mobile_device_id = d.id
      WHERE c.business_id = $1 AND c.id = $2 AND c.channel = 'mobile' AND c.deleted_at IS NULL
        AND CASE $3
              WHEN 'handoff_reply' THEN t.notify_handoff_replies
              WHEN 'handoff_status' THEN t.notify_handoff_status
              ELSE t.notify_conversation_updates
            END
     ON CONFLICT (mobile_device_id, event_key) DO NOTHING`,
    [params.businessId, params.conversationId, params.eventType, params.eventKey, env.mobilePushMaxAttempts],
  );

  return result.rowCount ?? 0;
}

// ---------------------------------------------------------------------------------------------
// Outbox: worker side
// ---------------------------------------------------------------------------------------------

export async function recoverExpiredPushLeases(): Promise<number> {
  const result = await postgresPool.query(
    `UPDATE mobile_push_deliveries
        SET status = CASE WHEN attempt_count >= max_attempts THEN 'failed' ELSE 'queued' END,
            last_error_code = 'lease_expired', next_attempt_at = now(),
            lease_token = NULL, leased_by = NULL, lease_expires_at = NULL
      WHERE status = 'leased' AND lease_expires_at < now()`,
  );

  return result.rowCount ?? 0;
}

export async function claimPushDeliveries(workerId: string, limit: number): Promise<ClaimedPushDelivery[]> {
  const result = await postgresPool.query<{
    id: string; business_id: string; mobile_app_id: string; mobile_device_id: string;
    conversation_id: string; event_type: PushEventType; lease_token: string; attempt_count: number; max_attempts: number;
  }>(
    `WITH picked AS (
       SELECT id FROM mobile_push_deliveries
        WHERE status = 'queued' AND next_attempt_at <= now() AND attempt_count < max_attempts
        ORDER BY next_attempt_at ASC, created_at ASC
        LIMIT $2
        FOR UPDATE SKIP LOCKED
     )
     UPDATE mobile_push_deliveries d
        SET status = 'leased', lease_token = gen_random_uuid(), leased_by = $1,
            lease_expires_at = now() + make_interval(secs => $3::int), attempt_count = d.attempt_count + 1
       FROM picked
      WHERE d.id = picked.id
     RETURNING d.id, d.business_id, d.mobile_app_id, d.mobile_device_id, d.conversation_id,
               d.event_type, d.lease_token, d.attempt_count, d.max_attempts`,
    [workerId, limit, env.mobilePushLeaseSeconds],
  );

  return result.rows.map((row) => ({
    id: row.id, businessId: row.business_id, mobileAppId: row.mobile_app_id, mobileDeviceId: row.mobile_device_id,
    conversationId: row.conversation_id, eventType: row.event_type, leaseToken: row.lease_token,
    attemptCount: row.attempt_count, maxAttempts: row.max_attempts,
  }));
}

/**
 * Re-evaluate eligibility at send time from the database. A notification must not go out after a
 * tenant was suspended, an app disabled, a device or session revoked, a preference turned off, or
 * the conversation deleted, however long the delivery sat in the queue.
 */
export async function loadSendContext(delivery: ClaimedPushDelivery): Promise<SendContext> {
  const result = await postgresPool.query<{
    business_status: string; app_status: string; device_status: string; token_id: string | null;
    fcm_token: string | null; fcm_token_hash: string | null; pref: boolean | null; live_session: boolean; conversation_ok: boolean;
  }>(
    `SELECT b.status AS business_status, a.status AS app_status, d.status AS device_status,
            t.id AS token_id, t.fcm_token, t.fcm_token_hash,
            CASE $3 WHEN 'handoff_reply' THEN t.notify_handoff_replies
                    WHEN 'handoff_status' THEN t.notify_handoff_status
                    ELSE t.notify_conversation_updates END AS pref,
            EXISTS (SELECT 1 FROM mobile_sessions s
                     WHERE s.business_id = d.business_id AND s.mobile_device_id = d.id
                       AND s.revoked_at IS NULL AND s.rotated_at IS NULL AND s.refresh_expires_at > now()) AS live_session,
            EXISTS (SELECT 1 FROM conversations c
                     WHERE c.business_id = d.business_id AND c.id = $4 AND c.deleted_at IS NULL
                       AND c.mobile_end_user_id = d.mobile_end_user_id) AS conversation_ok
       FROM mobile_devices d
       JOIN mobile_apps a ON a.business_id = d.business_id AND a.id = d.mobile_app_id
       JOIN businesses b ON b.id = d.business_id
       LEFT JOIN mobile_push_tokens t ON t.business_id = d.business_id AND t.mobile_device_id = d.id
      WHERE d.business_id = $1 AND d.id = $2`,
    [delivery.businessId, delivery.mobileDeviceId, delivery.eventType, delivery.conversationId],
  );
  const row = result.rows[0];
  const skip = (reason: SkipReason) => ({ eligible: false as const, reason });

  if (!row || row.device_status !== 'active') return skip('device_revoked');
  if (row.business_status !== 'active') return skip('tenant_suspended');
  if (row.app_status !== 'active') return skip('app_disabled');
  if (!row.token_id || !row.fcm_token || !row.fcm_token_hash) return skip('no_token');
  if (!row.pref) return skip('preference_off');
  if (!row.live_session) return skip('no_live_session');
  if (!row.conversation_ok) return skip('conversation_unavailable');

  return { eligible: true, fcmToken: row.fcm_token, tokenId: row.token_id, tokenHash: row.fcm_token_hash };
}

export type DeliveryCompletion =
  | { kind: 'sent' }
  | { kind: 'skipped'; reason: SkipReason }
  | { kind: 'retry'; errorCode: string; delaySeconds: number }
  | { kind: 'failed'; errorCode: string };

/** Finish a leased delivery. Returns false when the lease was lost (another worker owns the row now). */
export async function completePushDelivery(delivery: ClaimedPushDelivery, completion: DeliveryCompletion): Promise<boolean> {
  const status = completion.kind === 'sent' ? 'sent'
    : completion.kind === 'skipped' ? 'skipped'
      : completion.kind === 'failed' || delivery.attemptCount >= delivery.maxAttempts ? 'failed' : 'queued';
  const errorCode = completion.kind === 'sent' ? null : completion.kind === 'skipped' ? completion.reason : completion.errorCode;
  const delay = completion.kind === 'retry' ? completion.delaySeconds : 0;

  const result = await postgresPool.query(
    `UPDATE mobile_push_deliveries
        SET status = $3, last_error_code = $4,
            sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END,
            next_attempt_at = now() + make_interval(secs => $5::int),
            lease_token = NULL, leased_by = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2 AND status = 'leased'`,
    [delivery.id, delivery.leaseToken, status, errorCode, delay],
  );

  if (completion.kind === 'sent' && (result.rowCount ?? 0) > 0) {
    await postgresPool.query(
      `UPDATE mobile_push_tokens SET last_sent_at = now() WHERE business_id = $1 AND mobile_device_id = $2`,
      [delivery.businessId, delivery.mobileDeviceId],
    );
  }

  return (result.rowCount ?? 0) > 0;
}

/**
 * FCM said the token is unregistered or invalid: remove it (only if it is still the token that was
 * sent, so a rotation that happened meanwhile is not undone) and audit the removal.
 */
export async function invalidatePushToken(delivery: ClaimedPushDelivery, tokenHash: string): Promise<boolean> {
  const scope: DeviceScope = {
    businessId: delivery.businessId, mobileAppId: delivery.mobileAppId, mobileDeviceId: delivery.mobileDeviceId,
  };

  return inTransaction(async (client) => {
    const removed = await client.query(
      `DELETE FROM mobile_push_tokens WHERE business_id = $1 AND mobile_device_id = $2 AND fcm_token_hash = $3`,
      [scope.businessId, scope.mobileDeviceId, tokenHash],
    );

    if ((removed.rowCount ?? 0) === 0) return false;

    await client.query(
      `UPDATE mobile_push_deliveries SET status = 'skipped', last_error_code = 'token_invalid'
        WHERE business_id = $1 AND mobile_device_id = $2 AND status = 'queued'`,
      [scope.businessId, scope.mobileDeviceId],
    );
    await insertAudit(client, scope, 'mobile_push_token.invalidated', { reason: 'fcm_rejected' }, null);

    return true;
  });
}
