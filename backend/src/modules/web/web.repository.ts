import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { postgresPool, queryWithTenantScope } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { assertTenantServiceAvailable } from '../entitlements/entitlements.repository.js';
import type { AssistantTone, KnowledgeScope } from '../assistants/assistants.types.js';
import type { ConversationStatus, MessageMetadata, MessageRole } from '../conversations/conversations.types.js';
import type { VisitorMessageRecord } from '../widget/widget.repository.js';
import { decryptWebRefreshReplay, encryptWebRefreshReplay, type WebRefreshReplayPayload } from './web.crypto.js';
import { encodeCursor } from './web.validation.js';
import type {
  ListWebConversationsQuery,
  ResolvedWebApp,
  WebConversationList,
  WebConversationRecord,
  WebScope,
} from './web.types.js';

const CONVERSATION_NOT_FOUND = () => new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
const ASSISTANT_UNAVAILABLE = () => new HttpError(409, 'WEB_ASSISTANT_UNAVAILABLE', 'The assistant is not available.');

interface WebAppRow {
  id: string;
  business_id: string;
  business_active: boolean;
  assistant_id: string;
  public_app_id: string;
  name: string;
  allowed_origins: string[];
  status: 'active' | 'disabled';
  config: Record<string, unknown>;
  assistant_name: string | null;
  assistant_description: string | null;
  welcome_message: string | null;
  language: string | null;
  tone: AssistantTone | null;
}

interface ConversationRow {
  id: string;
  status: ConversationStatus;
  message_count: number;
  created_at: Date;
  last_message_at: Date | null;
}

const mapConversation = (row: ConversationRow): WebConversationRecord => ({
  id: row.id,
  status: row.status,
  messageCount: row.message_count,
  createdAt: row.created_at,
  lastMessageAt: row.last_message_at,
});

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

export async function findWebAppByPublicId(publicAppId: string): Promise<ResolvedWebApp | null> {
  const result = await postgresPool.query<WebAppRow>(
    `SELECT wa.id, wa.business_id, (b.status = 'active') AS business_active,
            wa.assistant_id, wa.public_app_id, wa.name, wa.allowed_origins, wa.status, wa.config,
            av.display_name AS assistant_name, av.description AS assistant_description,
            av.welcome_message, av.language, av.tone
       FROM web_apps wa
       JOIN businesses b ON b.id = wa.business_id
       JOIN assistants a ON a.business_id = wa.business_id AND a.id = wa.assistant_id
       LEFT JOIN assistant_versions av
         ON av.business_id = wa.business_id AND av.assistant_id = wa.assistant_id AND av.status = 'published'
      WHERE wa.public_app_id = $1
      LIMIT 1`,
    [publicAppId],
  );

  const row = result.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    businessId: row.business_id,
    businessActive: row.business_active,
    assistantId: row.assistant_id,
    publicAppId: row.public_app_id,
    name: row.name,
    allowedOrigins: row.allowed_origins,
    status: row.status,
    config: row.config,
    assistant: {
      displayName: row.assistant_name ?? row.name,
      description: row.assistant_description,
      welcomeMessage: row.welcome_message ?? 'How can I help you today?',
      language: row.language ?? 'en',
      tone: row.tone ?? 'friendly',
    },
  };
}

export async function createWebSessionRecord(params: {
  app: ResolvedWebApp;
  origin: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  hourlyAppCap: number;
}): Promise<{
  sessionId: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  refreshOperationId: string;
} | null> {
  return inTransaction(async (client) => {
    await client.query('SELECT id FROM web_apps WHERE id = $1 FOR UPDATE', [params.app.id]);
    await assertTenantServiceAvailable(client, params.app.businessId);

    const recent = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM web_sessions
        WHERE web_app_id = $1 AND created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour'`,
      [params.app.id],
    );

    if ((recent.rows[0]?.n ?? 0) >= params.hourlyAppCap) {
      return null;
    }

    const endUser = await client.query<{ id: string }>(
      `INSERT INTO web_end_users (business_id, web_app_id, last_seen_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       RETURNING id`,
      [params.app.businessId, params.app.id],
    );
    const webEndUserId = endUser.rows[0]!.id;

    const inserted = await client.query<{
      id: string;
      access_expires_at: Date;
      refresh_expires_at: Date;
      refresh_operation_id: string;
    }>(
      `INSERT INTO web_sessions (
         business_id, web_app_id, web_end_user_id, family_id,
         access_token_hash, refresh_token_hash, origin,
         access_expires_at, refresh_expires_at, last_used_at
       )
       VALUES (
         $1, $2, $3, gen_random_uuid(),
         $4, $5, $6,
         CURRENT_TIMESTAMP + make_interval(secs => $7),
         CURRENT_TIMESTAMP + make_interval(secs => $8),
         CURRENT_TIMESTAMP
       )
       RETURNING id, access_expires_at, refresh_expires_at, refresh_operation_id`,
      [
        params.app.businessId,
        params.app.id,
        webEndUserId,
        params.accessTokenHash,
        params.refreshTokenHash,
        params.origin,
        params.accessTtlSeconds,
        params.refreshTtlSeconds,
      ],
    );

    const row = inserted.rows[0]!;
    return {
      sessionId: row.id,
      accessExpiresAt: row.access_expires_at,
      refreshExpiresAt: row.refresh_expires_at,
      refreshOperationId: row.refresh_operation_id,
    };
  });
}

export interface CheckedWebSession {
  sessionId: string;
  businessId: string;
  businessActive: boolean;
  webAppId: string;
  webAppStatus: 'active' | 'disabled';
  webEndUserId: string;
  origin: string;
  allowedOrigins: string[];
  revoked: boolean;
  expired: boolean;
}

export async function findWebSessionByAccessTokenHash(accessTokenHash: string): Promise<CheckedWebSession | null> {
  const result = await postgresPool.query<{
    id: string;
    business_id: string;
    business_active: boolean;
    web_app_id: string;
    web_app_status: 'active' | 'disabled';
    web_end_user_id: string;
    origin: string;
    allowed_origins: string[];
    revoked: boolean;
    expired: boolean;
  }>(
    `SELECT ws.id, ws.business_id, (b.status = 'active') AS business_active,
            ws.web_app_id, wa.status AS web_app_status, ws.web_end_user_id,
            ws.origin, wa.allowed_origins,
            (ws.revoked_at IS NOT NULL OR ws.rotated_at IS NOT NULL) AS revoked,
            (ws.access_expires_at <= CURRENT_TIMESTAMP) AS expired
       FROM web_sessions ws
       JOIN businesses b ON b.id = ws.business_id
       JOIN web_apps wa ON wa.id = ws.web_app_id AND wa.business_id = ws.business_id
      WHERE ws.access_token_hash = $1
      LIMIT 1`,
    [accessTokenHash],
  );

  const row = result.rows[0];
  if (!row) return null;

  return {
    sessionId: row.id,
    businessId: row.business_id,
    businessActive: row.business_active,
    webAppId: row.web_app_id,
    webAppStatus: row.web_app_status,
    webEndUserId: row.web_end_user_id,
    origin: row.origin,
    allowedOrigins: row.allowed_origins,
    revoked: row.revoked,
    expired: row.expired,
  };
}

export type RotateWebRefreshResult =
  | {
      kind: 'rotated';
      businessId: string;
      sessionId: string;
      accessExpiresAt: Date;
      refreshExpiresAt: Date;
      refreshOperationId: string;
    }
  | { kind: 'replayed'; businessId: string; session: WebRefreshReplayPayload }
  | { kind: 'reuse'; businessId: string }
  | { kind: 'tenant_suspended' }
  | { kind: 'app_disabled' }
  | { kind: 'origin_denied' }
  | { kind: 'invalid' };

export async function rotateWebRefreshToken(params: {
  publicAppId: string;
  origin: string;
  refreshTokenHash: string;
  refreshOperationId: string | null;
  newAccessTokenHash: string;
  newRefreshTokenHash: string;
  newRefreshOperationId: string;
  newAccessToken: string;
  newRefreshToken: string;
  accessTtlSeconds: number;
  replayEncryptionKey: Buffer;
}): Promise<RotateWebRefreshResult> {
  return inTransaction(async (client) => {
    const found = await client.query<{
      id: string;
      business_id: string;
      business_active: boolean;
      web_app_id: string;
      public_app_id: string;
      web_app_status: 'active' | 'disabled';
      allowed_origins: string[];
      web_end_user_id: string;
      family_id: string;
      origin: string;
      refresh_expires_at: Date;
      rotated_at: Date | null;
      revoked_at: Date | null;
      refresh_operation_id: string;
      refresh_replay_until: Date | null;
      refresh_replay_ciphertext: string | null;
      expired: boolean;
    }>(
      `SELECT ws.id, ws.business_id, (b.status = 'active') AS business_active,
              ws.web_app_id, wa.public_app_id, wa.status AS web_app_status, wa.allowed_origins,
              ws.web_end_user_id, ws.family_id, ws.origin, ws.refresh_expires_at,
              ws.rotated_at, ws.revoked_at, ws.refresh_operation_id,
              ws.refresh_replay_until, ws.refresh_replay_ciphertext,
              (ws.refresh_expires_at <= CURRENT_TIMESTAMP) AS expired
         FROM web_sessions ws
         JOIN businesses b ON b.id = ws.business_id
         JOIN web_apps wa ON wa.id = ws.web_app_id AND wa.business_id = ws.business_id
        WHERE ws.refresh_token_hash = $1
        FOR UPDATE OF ws`,
      [params.refreshTokenHash],
    );

    const row = found.rows[0];
    if (!row || row.public_app_id !== params.publicAppId) {
      return { kind: 'invalid' };
    }

    if (!row.business_active) return { kind: 'tenant_suspended' };
    if (row.web_app_status !== 'active') return { kind: 'app_disabled' };

    if (params.origin !== row.origin || !row.allowed_origins.includes(params.origin)) {
      return { kind: 'origin_denied' };
    }

    if (row.revoked_at !== null) {
      return { kind: 'invalid' };
    }

    if (row.rotated_at !== null) {
      if (
        params.refreshOperationId !== null &&
        params.refreshOperationId === row.refresh_operation_id &&
        row.refresh_replay_ciphertext !== null &&
        row.refresh_replay_until !== null &&
        row.refresh_replay_until.getTime() > Date.now()
      ) {
        try {
          const payload = decryptWebRefreshReplay(row.refresh_replay_ciphertext, params.replayEncryptionKey);
          return { kind: 'replayed', businessId: row.business_id, session: payload };
        } catch {
          // Fall through to reuse revocation if replay payload is corrupted.
        }
      }

      await client.query(
        `UPDATE web_sessions
            SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'refresh_reuse',
                refresh_replay_until = NULL, refresh_replay_ciphertext = NULL
          WHERE family_id = $1 AND revoked_at IS NULL`,
        [row.family_id],
      );
      return { kind: 'reuse', businessId: row.business_id };
    }

    if (row.expired) {
      return { kind: 'invalid' };
    }

    const nextSessionId = randomUUID();
    const accessExpiresAt = new Date(Date.now() + params.accessTtlSeconds * 1000);
    const replayPayload: WebRefreshReplayPayload = {
      sessionId: nextSessionId,
      tokenType: 'Bearer',
      accessToken: params.newAccessToken,
      accessTokenExpiresAt: accessExpiresAt.toISOString(),
      refreshToken: params.newRefreshToken,
      refreshTokenExpiresAt: row.refresh_expires_at.toISOString(),
      refreshOperationId: params.newRefreshOperationId,
    };
    const ciphertext = encryptWebRefreshReplay(replayPayload, params.replayEncryptionKey);

    // Mark the current row rotated BEFORE inserting the replacement so the partial unique index
    // web_sessions_family_live_unique (WHERE rotated_at IS NULL AND revoked_at IS NULL) holds.
    await client.query(
      `UPDATE web_sessions
          SET rotated_at = CURRENT_TIMESTAMP,
              refresh_replay_until = CURRENT_TIMESTAMP + INTERVAL '60 seconds',
              refresh_replay_ciphertext = $2
        WHERE id = $1`,
      [row.id, ciphertext],
    );

    const inserted = await client.query<{
      id: string;
      access_expires_at: Date;
      refresh_expires_at: Date;
      refresh_operation_id: string;
    }>(
      `INSERT INTO web_sessions (
         id, business_id, web_app_id, web_end_user_id, family_id,
         access_token_hash, refresh_token_hash, origin,
         access_expires_at, refresh_expires_at, refresh_operation_id, last_used_at
       )
       VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8,
         $9, $10, $11, CURRENT_TIMESTAMP
       )
       RETURNING id, access_expires_at, refresh_expires_at, refresh_operation_id`,
      [
        nextSessionId,
        row.business_id,
        row.web_app_id,
        row.web_end_user_id,
        row.family_id,
        params.newAccessTokenHash,
        params.newRefreshTokenHash,
        row.origin,
        accessExpiresAt,
        row.refresh_expires_at,
        params.newRefreshOperationId,
      ],
    );

    const next = inserted.rows[0]!;

    return {
      kind: 'rotated',
      businessId: row.business_id,
      sessionId: next.id,
      accessExpiresAt: next.access_expires_at,
      refreshExpiresAt: next.refresh_expires_at,
      refreshOperationId: next.refresh_operation_id,
    };
  });
}

export async function revokeWebSessionFamily(sessionId: string, businessId: string): Promise<void> {
  await queryWithTenantScope(
    businessId,
    `UPDATE web_sessions
        SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'logout',
            refresh_replay_until = NULL, refresh_replay_ciphertext = NULL
      WHERE family_id = (SELECT family_id FROM web_sessions WHERE id = $1 AND business_id = $2)
        AND revoked_at IS NULL`,
    [sessionId, businessId],
  );
}

// ---------------------------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------------------------

export async function createWebConversation(
  scope: WebScope,
  limits: { maxConversationsPerUser: number; defaultRetentionDays: number },
  clientKey: string,
): Promise<{ conversation: WebConversationRecord; created: boolean }> {
  return inTransaction(async (client) => {
    const owner = await client.query(
      `SELECT 1 FROM web_end_users
        WHERE business_id = $1 AND web_app_id = $2 AND id = $3
        FOR UPDATE`,
      [scope.businessId, scope.webAppId, scope.webEndUserId],
    );

    if (owner.rowCount !== 1) {
      throw new HttpError(401, 'WEB_SESSION_INVALID', 'The session is not valid.');
    }

    const idempotencyKey = `web:${createHash('sha256')
      .update(`${scope.webAppId}:${scope.webEndUserId}:${clientKey}`, 'utf8')
      .digest('hex')}`;

    const previous = await client.query<ConversationRow>(
      `SELECT id, status, message_count, created_at, last_message_at
         FROM conversations
        WHERE business_id = $1 AND web_end_user_id = $2 AND channel = 'web'
          AND idempotency_key = $3 AND deleted_at IS NULL
        LIMIT 1`,
      [scope.businessId, scope.webEndUserId, idempotencyKey],
    );

    if (previous.rows[0]) {
      return { conversation: mapConversation(previous.rows[0]), created: false };
    }

    await assertTenantServiceAvailable(client, scope.businessId);

    const count = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM conversations
        WHERE business_id = $1 AND web_end_user_id = $2 AND channel = 'web' AND deleted_at IS NULL`,
      [scope.businessId, scope.webEndUserId],
    );

    if ((count.rows[0]?.n ?? 0) >= limits.maxConversationsPerUser) {
      throw new HttpError(
        429,
        'WEB_CONVERSATION_LIMIT_REACHED',
        'This session cannot start more conversations.',
      );
    }

    const assistant = await client.query<{
      assistant_id: string;
      location_id: string | null;
      location_archived: boolean;
      retention_days: number | null;
    }>(
      `SELECT a.id AS assistant_id, a.location_id,
              (bl.archived_at IS NOT NULL) AS location_archived,
              b.retention_days
         FROM web_apps wa
         JOIN assistants a ON a.business_id = wa.business_id AND a.id = wa.assistant_id
         JOIN businesses b ON b.id = wa.business_id
         LEFT JOIN business_locations bl ON bl.business_id = a.business_id AND bl.id = a.location_id
        WHERE wa.business_id = $1 AND wa.id = $2 AND wa.status = 'active'
        LIMIT 1`,
      [scope.businessId, scope.webAppId],
    );

    const profile = assistant.rows[0];
    if (!profile || profile.location_archived) {
      throw ASSISTANT_UNAVAILABLE();
    }

    const version = await client.query<{ id: string; allowed_knowledge_scopes: KnowledgeScope[] }>(
      `SELECT id, allowed_knowledge_scopes
         FROM assistant_versions
        WHERE business_id = $1 AND assistant_id = $2 AND status = 'published'
        LIMIT 1`,
      [scope.businessId, profile.assistant_id],
    );
    const published = version.rows[0];
    if (!published || !published.allowed_knowledge_scopes.includes('public')) {
      throw ASSISTANT_UNAVAILABLE();
    }

    const retentionDays = profile.retention_days ?? limits.defaultRetentionDays;

    const inserted = await client.query<ConversationRow>(
      `INSERT INTO conversations (
         business_id, location_id, assistant_id, assistant_version_id, channel,
         web_end_user_id, idempotency_key, retain_until
       )
       VALUES (
         $1, $2, $3, $4, 'web', $5, $6,
         CURRENT_TIMESTAMP + make_interval(days => $7)
       )
       RETURNING id, status, message_count, created_at, last_message_at`,
      [
        scope.businessId,
        profile.location_id,
        profile.assistant_id,
        published.id,
        scope.webEndUserId,
        idempotencyKey,
        retentionDays,
      ],
    );

    return { conversation: mapConversation(inserted.rows[0]!), created: true };
  });
}

export async function findOwnedWebConversation(
  scope: WebScope,
  conversationId: string,
): Promise<WebConversationRecord | null> {
  const result = await queryWithTenantScope<ConversationRow>(
    scope.businessId,
    `SELECT id, status, message_count, created_at, last_message_at
       FROM conversations
      WHERE business_id = $1 AND id = $2 AND channel = 'web'
        AND web_end_user_id = $3 AND deleted_at IS NULL
      LIMIT 1`,
    [scope.businessId, conversationId, scope.webEndUserId],
  );
  return result.rows[0] ? mapConversation(result.rows[0]) : null;
}

export async function listOwnedWebConversations(
  scope: WebScope,
  query: ListWebConversationsQuery,
): Promise<WebConversationList> {
  const params: unknown[] = [scope.businessId, scope.webEndUserId, query.limit + 1];
  const cursorClause = query.after ? 'AND (created_at, id) < ($4::timestamptz, $5::uuid)' : '';
  if (query.after) params.push(query.after.createdAt, query.after.id);

  const result = await queryWithTenantScope<ConversationRow & { created_at_iso: string }>(
    scope.businessId,
    `SELECT id, status, message_count, created_at, last_message_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
       FROM conversations
      WHERE business_id = $1 AND web_end_user_id = $2 AND channel = 'web' AND deleted_at IS NULL
        ${cursorClause}
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    params,
  );

  const hasMore = result.rows.length > query.limit;
  const rows = hasMore ? result.rows.slice(0, query.limit) : result.rows;
  const last = rows.at(-1);

  return {
    conversations: rows.map(mapConversation),
    nextCursor: hasMore && last ? encodeCursor(last.created_at_iso, last.id) : null,
  };
}

export async function listWebMessages(
  businessId: string,
  conversationId: string,
  query: { afterSequence: number; limit: number },
): Promise<{ messages: VisitorMessageRecord[]; hasMore: boolean }> {
  const result = await queryWithTenantScope<{
    id: string;
    sequence_number: number;
    role: MessageRole;
    content: string;
    metadata: MessageMetadata;
    created_at: Date;
  }>(
    businessId,
    `SELECT id, sequence_number, role, content, metadata, created_at
       FROM conversation_messages
      WHERE business_id = $1 AND conversation_id = $2 AND sequence_number > $3
      ORDER BY sequence_number ASC
      LIMIT $4`,
    [businessId, conversationId, query.afterSequence, query.limit + 1],
  );

  const hasMore = result.rows.length > query.limit;
  const rows = hasMore ? result.rows.slice(0, query.limit) : result.rows;

  return {
    messages: rows.map((row) => ({
      id: row.id,
      sequenceNumber: row.sequence_number,
      role: row.role,
      content: row.content,
      metadata: row.metadata,
      createdAt: row.created_at,
    })),
    hasMore,
  };
}

export async function appendWebHandoffMessage(params: {
  scope: WebScope;
  conversationId: string;
  content: string;
  idempotencyKey: string;
  maxMessages: number;
}): Promise<{ message: VisitorMessageRecord; created: boolean }> {
  return inTransaction(async (client) => {
    const locked = await client.query<{ status: ConversationStatus; message_count: number }>(
      `SELECT status, message_count FROM conversations
        WHERE business_id = $1 AND id = $2 AND channel = 'web'
          AND web_end_user_id = $3 AND deleted_at IS NULL
        FOR UPDATE`,
      [params.scope.businessId, params.conversationId, params.scope.webEndUserId],
    );
    const conv = locked.rows[0];
    if (!conv) throw CONVERSATION_NOT_FOUND();
    if (conv.status !== 'pending_human' && conv.status !== 'human_active') {
      throw new HttpError(409, 'CONVERSATION_NOT_IN_HANDOFF', 'Conversation is not in human handoff.');
    }

    const existing = await client.query<{
      id: string;
      sequence_number: number;
      role: MessageRole;
      content: string;
      metadata: MessageMetadata;
      created_at: Date;
    }>(
      `SELECT id, sequence_number, role, content, metadata, created_at
         FROM conversation_messages
        WHERE business_id = $1 AND conversation_id = $2 AND idempotency_key = $3
        LIMIT 1`,
      [params.scope.businessId, params.conversationId, params.idempotencyKey],
    );

    if (existing.rows[0]) {
      const row = existing.rows[0];
      return {
        message: {
          id: row.id,
          sequenceNumber: row.sequence_number,
          role: row.role,
          content: row.content,
          metadata: row.metadata,
          createdAt: row.created_at,
        },
        created: false,
      };
    }

    if (conv.message_count >= params.maxMessages) {
      throw new HttpError(429, 'CONVERSATION_MESSAGE_LIMIT_REACHED', 'This conversation has reached its message limit.');
    }

    const nextSeqResult = await client.query<{ next_seq: number }>(
      `SELECT COALESCE(MAX(sequence_number), 0)::int + 1 AS next_seq
         FROM conversation_messages
        WHERE business_id = $1 AND conversation_id = $2`,
      [params.scope.businessId, params.conversationId],
    );
    const nextSequence = nextSeqResult.rows[0]!.next_seq;

    const inserted = await client.query<{
      id: string;
      sequence_number: number;
      role: MessageRole;
      content: string;
      metadata: MessageMetadata;
      created_at: Date;
    }>(
      `INSERT INTO conversation_messages (
         business_id, conversation_id, sequence_number, role, content, idempotency_key, metadata
       )
       VALUES ($1, $2, $3, 'user', $4, $5, '{}'::jsonb)
       RETURNING id, sequence_number, role, content, metadata, created_at`,
      [params.scope.businessId, params.conversationId, nextSequence, params.content, params.idempotencyKey],
    );

    await client.query(
      `UPDATE conversations
          SET message_count = message_count + 1, last_message_at = CURRENT_TIMESTAMP
        WHERE business_id = $1 AND id = $2`,
      [params.scope.businessId, params.conversationId],
    );

    const row = inserted.rows[0]!;
    return {
      message: {
        id: row.id,
        sequenceNumber: row.sequence_number,
        role: row.role,
        content: row.content,
        metadata: row.metadata,
        createdAt: row.created_at,
      },
      created: true,
    };
  });
}

export async function returnWebConversationToAi(
  scope: WebScope,
  conversationId: string,
): Promise<WebConversationRecord> {
  return inTransaction(async (client) => {
    const locked = await client.query<ConversationRow>(
      `SELECT id, status, message_count, created_at, last_message_at
         FROM conversations
        WHERE business_id = $1 AND id = $2 AND channel = 'web'
          AND web_end_user_id = $3 AND deleted_at IS NULL
        FOR UPDATE`,
      [scope.businessId, conversationId, scope.webEndUserId],
    );
    const conv = locked.rows[0];
    if (!conv) throw CONVERSATION_NOT_FOUND();
    if (conv.status === 'active') return mapConversation(conv);
    if (conv.status !== 'pending_human') {
      throw new HttpError(409, 'HANDOFF_ALREADY_ACCEPTED', 'A team member has already joined this conversation.');
    }

    await client.query(
      `UPDATE conversation_handoffs
          SET status = 'cancelled', resolved_at = CURRENT_TIMESTAMP
        WHERE business_id = $1 AND conversation_id = $2 AND status = 'pending'`,
      [scope.businessId, conversationId],
    );

    const updated = await client.query<ConversationRow>(
      `UPDATE conversations SET status = 'active'
        WHERE business_id = $1 AND id = $2
        RETURNING id, status, message_count, created_at, last_message_at`,
      [scope.businessId, conversationId],
    );

    return mapConversation(updated.rows[0]!);
  });
}
