import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import type { WebhookEventType } from './webhooks.contract.js';
import { decryptWebhookSecret, encryptWebhookSecret, generateWebhookSecret } from './webhooks.crypto.js';
import type {
  AttemptOutcome,
  ClaimedDelivery,
  CreateEndpointInput,
  ListDeliveriesQuery,
  UpdateEndpointInput,
  WebhookAttemptRecord,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
} from './webhooks.types.js';

const MAX_ENDPOINTS_PER_BUSINESS = 10;
const MAX_MANUAL_REDELIVERIES = 20;

async function runInTx<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await postgresPool.connect();
  let failed = true;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    failed = false;
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release(failed);
  }
}

function requireEncryptionKey(): Buffer {
  if (env.webhookSecretEncryptionKey === null) {
    throw new HttpError(503, 'WEBHOOKS_NOT_CONFIGURED', 'Webhook secret encryption is not configured.');
  }
  return env.webhookSecretEncryptionKey;
}

async function insertSecret(
  client: PoolClient,
  businessId: string,
  endpointId: string,
): Promise<{ id: string; secret: string }> {
  const key = requireEncryptionKey();
  const secretId = randomUUID();
  const secret = generateWebhookSecret();
  const encrypted = encryptWebhookSecret(key, { businessId, endpointId, secretId }, secret);
  await client.query(
    `INSERT INTO webhook_endpoint_secrets (
       id, business_id, endpoint_id, secret_ciphertext, secret_iv, secret_auth_tag, encryption_key_version
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [secretId, businessId, endpointId, encrypted.ciphertext, encrypted.iv, encrypted.authTag,
      env.webhookSecretEncryptionKeyVersion],
  );
  return { id: secretId, secret };
}

interface EndpointRow {
  id: string;
  business_id: string;
  name: string;
  url: string;
  event_types: WebhookEventType[];
  contract_version: string;
  status: 'active' | 'disabled';
  created_at: Date;
  updated_at: Date;
  secrets: { id: string; status: string; expires_at: string | null; created_at: string }[];
}

const ENDPOINT_SELECT = `
  SELECT e.id, e.business_id, e.name, e.url, e.event_types, e.contract_version, e.status,
         e.created_at, e.updated_at,
         COALESCE((
           SELECT json_agg(json_build_object(
             'id', s.id, 'status', s.status, 'expires_at', s.expires_at, 'created_at', s.created_at
           ) ORDER BY s.created_at DESC)
           FROM webhook_endpoint_secrets s
           WHERE s.business_id = e.business_id AND s.endpoint_id = e.id
             AND (s.status = 'active' OR (s.status = 'retiring' AND s.expires_at > CURRENT_TIMESTAMP))
         ), '[]'::json) AS secrets
  FROM webhook_endpoints e`;

function mapEndpoint(row: EndpointRow): WebhookEndpointRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    url: row.url,
    eventTypes: row.event_types,
    contractVersion: row.contract_version,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    secrets: row.secrets.map((s) => ({
      id: s.id,
      status: s.status,
      expiresAt: s.expires_at === null ? null : new Date(s.expires_at),
      createdAt: new Date(s.created_at),
    })),
  };
}

async function selectEndpoint(
  queryable: Pick<PoolClient, 'query'>,
  businessId: string,
  endpointId: string,
): Promise<WebhookEndpointRecord> {
  const result = await queryable.query<EndpointRow>(
    `${ENDPOINT_SELECT} WHERE e.business_id = $1 AND e.id = $2`,
    [businessId, endpointId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND', 'Webhook endpoint not found.');
  }
  return mapEndpoint(row);
}

export async function createEndpoint(
  businessId: string,
  userId: string,
  input: CreateEndpointInput,
): Promise<{ endpoint: WebhookEndpointRecord; secret: string }> {
  requireEncryptionKey();
  return runInTx(async (client) => {
    // Serialize endpoint creation per tenant so the quota check cannot race.
    await client.query('SELECT id FROM businesses WHERE id = $1 FOR UPDATE', [businessId]);
    const count = await client.query<{ total: string }>(
      'SELECT count(*) AS total FROM webhook_endpoints WHERE business_id = $1',
      [businessId],
    );
    if (Number(count.rows[0]?.total ?? 0) >= MAX_ENDPOINTS_PER_BUSINESS) {
      throw new HttpError(409, 'WEBHOOK_ENDPOINT_LIMIT', 'Webhook endpoint limit reached.');
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO webhook_endpoints (business_id, name, url, event_types, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [businessId, input.name, input.url, input.eventTypes, userId],
    );
    const endpointId = inserted.rows[0]!.id;
    const { secret } = await insertSecret(client, businessId, endpointId);
    return { endpoint: await selectEndpoint(client, businessId, endpointId), secret };
  });
}

export async function listEndpoints(businessId: string): Promise<WebhookEndpointRecord[]> {
  const result = await postgresPool.query<EndpointRow>(
    `${ENDPOINT_SELECT} WHERE e.business_id = $1 ORDER BY e.created_at DESC, e.id DESC`,
    [businessId],
  );
  return result.rows.map(mapEndpoint);
}

export function getEndpoint(businessId: string, endpointId: string): Promise<WebhookEndpointRecord> {
  return selectEndpoint(postgresPool, businessId, endpointId);
}

export async function updateEndpoint(
  businessId: string,
  endpointId: string,
  input: UpdateEndpointInput,
): Promise<WebhookEndpointRecord> {
  return runInTx(async (client) => {
    const updated = await client.query(
      `UPDATE webhook_endpoints
       SET name = COALESCE($3, name),
           url = COALESCE($4, url),
           event_types = COALESCE($5, event_types),
           status = COALESCE($6, status)
       WHERE business_id = $1 AND id = $2`,
      [businessId, endpointId, input.name ?? null, input.url ?? null, input.eventTypes ?? null,
        input.status ?? null],
    );
    if (updated.rowCount === 0) {
      throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND', 'Webhook endpoint not found.');
    }
    if (input.status === 'disabled') {
      // In-flight leased attempts finish; queued work for a disabled endpoint is cancelled.
      await client.query(
        `UPDATE webhook_deliveries SET status = 'cancelled', last_error_code = 'endpoint_disabled'
         WHERE business_id = $1 AND endpoint_id = $2 AND status = 'queued'`,
        [businessId, endpointId],
      );
    }
    return selectEndpoint(client, businessId, endpointId);
  });
}

// Rotation: the current active secret becomes `retiring` for the grace window (signatures are
// sent for both, so receivers can switch without downtime); older retiring secrets are revoked.
// graceSeconds = 0 revokes the old secret immediately (compromise response).
export async function rotateEndpointSecret(
  businessId: string,
  endpointId: string,
  graceSeconds: number,
): Promise<{ endpoint: WebhookEndpointRecord; secret: string }> {
  requireEncryptionKey();
  return runInTx(async (client) => {
    const locked = await client.query(
      'SELECT id FROM webhook_endpoints WHERE business_id = $1 AND id = $2 FOR UPDATE',
      [businessId, endpointId],
    );
    if (locked.rowCount === 0) {
      throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND', 'Webhook endpoint not found.');
    }
    await client.query(
      `UPDATE webhook_endpoint_secrets
       SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP
       WHERE business_id = $1 AND endpoint_id = $2 AND status = 'retiring'`,
      [businessId, endpointId],
    );
    await client.query(
      `UPDATE webhook_endpoint_secrets
       SET status = CASE WHEN $3::int = 0 THEN 'revoked' ELSE 'retiring' END,
           expires_at = CURRENT_TIMESTAMP + make_interval(secs => $3::int),
           revoked_at = CASE WHEN $3::int = 0 THEN CURRENT_TIMESTAMP ELSE NULL END
       WHERE business_id = $1 AND endpoint_id = $2 AND status = 'active'`,
      [businessId, endpointId, graceSeconds],
    );
    const { secret } = await insertSecret(client, businessId, endpointId);
    return { endpoint: await selectEndpoint(client, businessId, endpointId), secret };
  });
}

interface DeliveryRow {
  id: string;
  business_id: string;
  event_id: string;
  event_type: WebhookEventType;
  endpoint_id: string;
  status: WebhookDeliveryRecord['status'];
  attempt_count: number;
  total_attempts: number;
  max_attempts: number;
  manual_redelivery_count: number;
  next_attempt_at: Date;
  last_http_status: number | null;
  last_error_code: string | null;
  succeeded_at: Date | null;
  failed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const DELIVERY_SELECT = `
  SELECT d.id, d.business_id, d.event_id, ev.event_type, d.endpoint_id, d.status,
         d.attempt_count, d.total_attempts, d.max_attempts, d.manual_redelivery_count,
         d.next_attempt_at, d.last_http_status, d.last_error_code, d.succeeded_at, d.failed_at,
         d.created_at, d.updated_at
  FROM webhook_deliveries d
  JOIN webhook_events ev ON ev.business_id = d.business_id AND ev.id = d.event_id`;

function mapDelivery(row: DeliveryRow): WebhookDeliveryRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    eventId: row.event_id,
    eventType: row.event_type,
    endpointId: row.endpoint_id,
    status: row.status,
    attemptCount: row.attempt_count,
    totalAttempts: row.total_attempts,
    maxAttempts: row.max_attempts,
    manualRedeliveryCount: row.manual_redelivery_count,
    nextAttemptAt: row.next_attempt_at,
    lastHttpStatus: row.last_http_status,
    lastErrorCode: row.last_error_code,
    succeededAt: row.succeeded_at,
    failedAt: row.failed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listDeliveries(
  businessId: string,
  query: ListDeliveriesQuery,
): Promise<{ deliveries: WebhookDeliveryRecord[]; total: number }> {
  const conditions = ['d.business_id = $1'];
  const params: unknown[] = [businessId];
  if (query.status !== undefined) {
    params.push(query.status);
    conditions.push(`d.status = $${params.length}`);
  }
  if (query.endpointId !== undefined) {
    params.push(query.endpointId);
    conditions.push(`d.endpoint_id = $${params.length}`);
  }
  const where = conditions.join(' AND ');
  const count = await postgresPool.query<{ total: string }>(
    `SELECT count(*) AS total FROM webhook_deliveries d WHERE ${where}`,
    params,
  );
  params.push(query.limit, query.offset);
  const rows = await postgresPool.query<DeliveryRow>(
    `${DELIVERY_SELECT} WHERE ${where}
     ORDER BY d.created_at DESC, d.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { deliveries: rows.rows.map(mapDelivery), total: Number(count.rows[0]?.total ?? 0) };
}

export async function getDelivery(
  businessId: string,
  deliveryId: string,
): Promise<{ delivery: WebhookDeliveryRecord; attempts: WebhookAttemptRecord[] }> {
  const result = await postgresPool.query<DeliveryRow>(
    `${DELIVERY_SELECT} WHERE d.business_id = $1 AND d.id = $2`,
    [businessId, deliveryId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new HttpError(404, 'WEBHOOK_DELIVERY_NOT_FOUND', 'Webhook delivery not found.');
  }
  const attempts = await postgresPool.query<{
    attempt_number: number;
    trigger: 'automatic' | 'manual';
    outcome: AttemptOutcome | null;
    http_status: number | null;
    error_code: string | null;
    duration_ms: number | null;
    started_at: Date;
    finished_at: Date | null;
  }>(
    `SELECT attempt_number, trigger, outcome, http_status, error_code, duration_ms, started_at, finished_at
     FROM webhook_delivery_attempts
     WHERE business_id = $1 AND delivery_id = $2
     ORDER BY attempt_number ASC`,
    [businessId, deliveryId],
  );
  return {
    delivery: mapDelivery(row),
    attempts: attempts.rows.map((a) => ({
      attemptNumber: a.attempt_number,
      trigger: a.trigger,
      outcome: a.outcome,
      httpStatus: a.http_status,
      errorCode: a.error_code,
      durationMs: a.duration_ms,
      startedAt: a.started_at,
      finishedAt: a.finished_at,
    })),
  };
}

// Manual redelivery re-queues the SAME delivery ID (so receivers still deduplicate) with a
// fresh retry budget; the worker signs it again with a new timestamp.
export async function redeliver(businessId: string, deliveryId: string): Promise<WebhookDeliveryRecord> {
  return runInTx(async (client) => {
    const current = await client.query<{ status: string; manual_redelivery_count: number; endpoint_status: string }>(
      `SELECT d.status, d.manual_redelivery_count, e.status AS endpoint_status
       FROM webhook_deliveries d
       JOIN webhook_endpoints e ON e.business_id = d.business_id AND e.id = d.endpoint_id
       WHERE d.business_id = $1 AND d.id = $2
       FOR UPDATE OF d`,
      [businessId, deliveryId],
    );
    const row = current.rows[0];
    if (!row) {
      throw new HttpError(404, 'WEBHOOK_DELIVERY_NOT_FOUND', 'Webhook delivery not found.');
    }
    if (row.endpoint_status !== 'active') {
      throw new HttpError(409, 'WEBHOOK_ENDPOINT_DISABLED', 'Webhook endpoint is disabled.');
    }
    if (row.status === 'queued' || row.status === 'leased') {
      throw new HttpError(409, 'WEBHOOK_DELIVERY_IN_PROGRESS', 'Webhook delivery is already pending.');
    }
    if (row.manual_redelivery_count >= MAX_MANUAL_REDELIVERIES) {
      throw new HttpError(409, 'WEBHOOK_REDELIVERY_LIMIT', 'Manual redelivery limit reached.');
    }
    await client.query(
      `UPDATE webhook_deliveries
       SET status = 'queued', attempt_count = 0, next_attempt_at = CURRENT_TIMESTAMP,
           manual_redelivery_count = manual_redelivery_count + 1,
           succeeded_at = NULL, failed_at = NULL
       WHERE business_id = $1 AND id = $2`,
      [businessId, deliveryId],
    );
    const updated = await client.query<DeliveryRow>(
      `${DELIVERY_SELECT} WHERE d.business_id = $1 AND d.id = $2`,
      [businessId, deliveryId],
    );
    return mapDelivery(updated.rows[0]!);
  });
}

// ---- Worker operations -------------------------------------------------------------------

// Recovers deliveries whose worker died mid-attempt: the open attempt is closed as
// `lease_expired` and the delivery is re-queued, or failed when its budget is exhausted.
export async function recoverExpiredLeases(): Promise<number> {
  return runInTx(async (client) => {
    await client.query(
      `UPDATE webhook_delivery_attempts a
       SET outcome = 'lease_expired', error_code = 'lease_expired', finished_at = CURRENT_TIMESTAMP
       FROM webhook_deliveries d
       WHERE a.delivery_id = d.id AND a.lease_token = d.lease_token AND a.outcome IS NULL
         AND d.status = 'leased' AND d.lease_expires_at < CURRENT_TIMESTAMP`,
    );
    const recovered = await client.query(
      `UPDATE webhook_deliveries
       SET status = CASE WHEN attempt_count >= max_attempts THEN 'failed' ELSE 'queued' END,
           failed_at = CASE WHEN attempt_count >= max_attempts THEN CURRENT_TIMESTAMP ELSE NULL END,
           last_error_code = 'lease_expired', next_attempt_at = CURRENT_TIMESTAMP,
           lease_token = NULL, leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
       WHERE status = 'leased' AND lease_expires_at < CURRENT_TIMESTAMP`,
    );
    return recovered.rowCount ?? 0;
  });
}

export async function claimDeliveries(workerId: string, limit: number): Promise<ClaimedDelivery[]> {
  return runInTx(async (client) => {
    const claimed = await client.query<{
      id: string;
      business_id: string;
      endpoint_id: string;
      event_id: string;
      lease_token: string;
      attempt_count: number;
      total_attempts: number;
      max_attempts: number;
      manual_redelivery_count: number;
    }>(
      `WITH picked AS (
         SELECT d.id
         FROM webhook_deliveries d
         JOIN webhook_endpoints e ON e.business_id = d.business_id AND e.id = d.endpoint_id
         WHERE d.status = 'queued' AND d.next_attempt_at <= CURRENT_TIMESTAMP
           AND d.attempt_count < d.max_attempts AND e.status = 'active'
         ORDER BY d.next_attempt_at ASC, d.created_at ASC
         LIMIT $2
         FOR UPDATE OF d SKIP LOCKED
       )
       UPDATE webhook_deliveries d
       SET status = 'leased', lease_token = gen_random_uuid(), leased_by = $1,
           leased_at = CURRENT_TIMESTAMP,
           lease_expires_at = CURRENT_TIMESTAMP + make_interval(secs => $3::int),
           attempt_count = d.attempt_count + 1, total_attempts = d.total_attempts + 1
       FROM picked
       WHERE d.id = picked.id
       RETURNING d.id, d.business_id, d.endpoint_id, d.event_id, d.lease_token,
                 d.attempt_count, d.total_attempts, d.max_attempts, d.manual_redelivery_count`,
      [workerId, limit, env.webhookLeaseSeconds],
    );
    if (claimed.rows.length === 0) {
      return [];
    }
    for (const row of claimed.rows) {
      await client.query(
        `INSERT INTO webhook_delivery_attempts (business_id, delivery_id, attempt_number, trigger, lease_token)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.business_id, row.id, row.total_attempts,
          row.manual_redelivery_count > 0 && row.attempt_count === 1 ? 'manual' : 'automatic',
          row.lease_token],
      );
    }
    const details = await client.query<{
      id: string;
      url: string;
      event_type: WebhookEventType;
      occurred_at: Date;
      payload_json: Record<string, unknown>;
    }>(
      `SELECT d.id, e.url, ev.event_type, ev.occurred_at, ev.payload_json
       FROM webhook_deliveries d
       JOIN webhook_endpoints e ON e.business_id = d.business_id AND e.id = d.endpoint_id
       JOIN webhook_events ev ON ev.business_id = d.business_id AND ev.id = d.event_id
       WHERE d.id = ANY ($1::uuid[])`,
      [claimed.rows.map((r) => r.id)],
    );
    const byId = new Map(details.rows.map((d) => [d.id, d]));
    return claimed.rows.map((row) => {
      const detail = byId.get(row.id)!;
      return {
        id: row.id,
        businessId: row.business_id,
        endpointId: row.endpoint_id,
        leaseToken: row.lease_token,
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
        url: detail.url,
        event: {
          id: row.event_id,
          eventType: detail.event_type,
          occurredAt: detail.occurred_at,
          payload: detail.payload_json,
        },
      };
    });
  });
}

// Returns decrypted, currently valid signing secrets (active first). Rows that cannot be
// decrypted with the configured key version are skipped rather than exposed.
export async function loadSigningSecrets(businessId: string, endpointId: string): Promise<string[]> {
  const key = env.webhookSecretEncryptionKey;
  if (key === null) {
    return [];
  }
  const result = await postgresPool.query<{
    id: string;
    secret_ciphertext: Buffer;
    secret_iv: Buffer;
    secret_auth_tag: Buffer;
    encryption_key_version: number;
  }>(
    `SELECT id, secret_ciphertext, secret_iv, secret_auth_tag, encryption_key_version
     FROM webhook_endpoint_secrets
     WHERE business_id = $1 AND endpoint_id = $2
       AND (status = 'active' OR (status = 'retiring' AND expires_at > CURRENT_TIMESTAMP))
     ORDER BY (status = 'active') DESC, created_at DESC`,
    [businessId, endpointId],
  );
  const secrets: string[] = [];
  for (const row of result.rows) {
    if (row.encryption_key_version !== env.webhookSecretEncryptionKeyVersion) continue;
    try {
      secrets.push(decryptWebhookSecret(key, { businessId, endpointId, secretId: row.id }, {
        ciphertext: row.secret_ciphertext,
        iv: row.secret_iv,
        authTag: row.secret_auth_tag,
      }));
    } catch {
      // Authentication failure: tampered or mis-keyed row. Never sign with it.
    }
  }
  return secrets;
}

export interface AttemptCompletion {
  outcome: Exclude<AttemptOutcome, 'lease_expired'>;
  httpStatus: number | null;
  errorCode: string | null;
  durationMs: number;
  signatureTimestamp: number | null;
  nextAttemptDelaySeconds: number | null;
}

// Fenced by lease token: a worker that lost its lease cannot overwrite newer state.
export async function completeAttempt(
  delivery: Pick<ClaimedDelivery, 'id' | 'leaseToken' | 'attemptCount' | 'maxAttempts'>,
  completion: AttemptCompletion,
): Promise<{ applied: boolean; status: 'succeeded' | 'queued' | 'failed' }> {
  const exhausted = delivery.attemptCount >= delivery.maxAttempts;
  const status = completion.outcome === 'succeeded'
    ? 'succeeded'
    : completion.outcome === 'retryable_failure' && !exhausted
      ? 'queued'
      : 'failed';
  return runInTx(async (client) => {
    const updated = await client.query(
      `UPDATE webhook_deliveries
       SET status = $3,
           next_attempt_at = CASE WHEN $3 = 'queued'
             THEN CURRENT_TIMESTAMP + make_interval(secs => $4::int) ELSE next_attempt_at END,
           last_http_status = $5, last_error_code = $6,
           succeeded_at = CASE WHEN $3 = 'succeeded' THEN CURRENT_TIMESTAMP ELSE NULL END,
           failed_at = CASE WHEN $3 = 'failed' THEN CURRENT_TIMESTAMP ELSE NULL END,
           lease_token = NULL, leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
       WHERE id = $1 AND lease_token = $2 AND status = 'leased'`,
      [delivery.id, delivery.leaseToken, status, completion.nextAttemptDelaySeconds ?? 0,
        completion.httpStatus, completion.errorCode],
    );
    if (updated.rowCount === 0) {
      return { applied: false, status };
    }
    await client.query(
      `UPDATE webhook_delivery_attempts
       SET outcome = $3, http_status = $4, error_code = $5, duration_ms = $6,
           signature_timestamp = $7, finished_at = CURRENT_TIMESTAMP
       WHERE delivery_id = $1 AND lease_token = $2 AND outcome IS NULL`,
      [delivery.id, delivery.leaseToken, completion.outcome, completion.httpStatus,
        completion.errorCode, completion.durationMs, completion.signatureTimestamp],
    );
    return { applied: true, status };
  });
}
