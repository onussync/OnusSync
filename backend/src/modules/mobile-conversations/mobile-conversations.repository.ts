import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { postgresPool, queryWithTenantScope } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { assertTenantServiceAvailable } from '../entitlements/entitlements.repository.js';
import type { ConversationStatus, MessageMetadata, MessageRole } from '../conversations/conversations.types.js';
import type { KnowledgeScope } from '../assistants/assistants.types.js';
import { encodeCursor } from './mobile-conversations.validation.js';
import type {
  ListMobileConversationsQuery,
  MobileConversationList,
  MobileConversationRecord,
  MobileScope,
} from './mobile-conversations.types.js';

// Storage for the mobile conversation API (Mobile 07). Every statement is filtered by the
// business_id and mobile_end_user_id taken from the verified session (MobileScope); no identifier
// that decides ownership ever comes from the request. A conversation owned by someone else, by
// another tenant, by another channel, or deleted is simply "not found".

const CONVERSATION_NOT_FOUND = () => new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
const ASSISTANT_UNAVAILABLE = () =>
  new HttpError(409, 'MOBILE_ASSISTANT_UNAVAILABLE', 'The assistant is not available.');

interface ConversationRow {
  id: string;
  status: ConversationStatus;
  message_count: number;
  created_at: Date;
  last_message_at: Date | null;
}

const mapConversation = (row: ConversationRow): MobileConversationRecord => ({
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

/**
 * Create a conversation for the session's end user with the mobile app's assistant. One
 * transaction: lock the end-user row (serializes this user's creates, so the per-user cap cannot be
 * raced past), check the tenant may use AI service, enforce the cap, resolve the app's assistant
 * and its published version, then insert.
 */
export async function createMobileConversation(
  scope: MobileScope,
  limits: { maxConversationsPerUser: number; defaultRetentionDays: number },
  clientKey: string,
): Promise<{ conversation: MobileConversationRecord; created: boolean }> {
  return inTransaction(async (client) => {
    const owner = await client.query(
      `SELECT 1 FROM mobile_end_users
        WHERE business_id = $1 AND mobile_app_id = $2 AND id = $3
        FOR UPDATE`,
      [scope.businessId, scope.mobileAppId, scope.mobileEndUserId],
    );

    if (owner.rowCount !== 1) {
      throw new HttpError(401, 'MOBILE_SESSION_INVALID', 'The session is not valid.', { 'WWW-Authenticate': 'Bearer' });
    }

    // The persisted key is namespaced by trusted session identity; raw client keys are never
    // stored, and keys from other mobile users/apps cannot collide in this tenant-wide index.
    const idempotencyKey = `mobile:${createHash('sha256')
      .update(`${scope.mobileAppId}:${scope.mobileEndUserId}:${clientKey}`, 'utf8')
      .digest('hex')}`;
    const previous = await client.query<ConversationRow>(
      `SELECT id, status, message_count, created_at, last_message_at
         FROM conversations
        WHERE business_id = $1 AND mobile_end_user_id = $2 AND channel = 'mobile'
          AND idempotency_key = $3 AND deleted_at IS NULL
        LIMIT 1`,
      [scope.businessId, scope.mobileEndUserId, idempotencyKey],
    );

    if (previous.rows[0]) {
      return { conversation: mapConversation(previous.rows[0]), created: false };
    }

    await assertTenantServiceAvailable(client, scope.businessId);

    const count = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM conversations
        WHERE business_id = $1 AND mobile_end_user_id = $2 AND channel = 'mobile' AND deleted_at IS NULL`,
      [scope.businessId, scope.mobileEndUserId],
    );

    if ((count.rows[0]?.n ?? 0) >= limits.maxConversationsPerUser) {
      throw new HttpError(
        429,
        'MOBILE_CONVERSATION_LIMIT_REACHED',
        'This user cannot start more conversations. Delete or finish existing ones first.',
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
         FROM mobile_apps m
         JOIN assistants a ON a.business_id = m.business_id AND a.id = m.assistant_id
         JOIN businesses b ON b.id = m.business_id
         LEFT JOIN business_locations bl ON bl.business_id = a.business_id AND bl.id = a.location_id
        WHERE m.business_id = $1 AND m.id = $2 AND m.status = 'active'
        LIMIT 1`,
      [scope.businessId, scope.mobileAppId],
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

    // Mobile users are customers: an assistant with no public knowledge cannot serve them.
    if (!published || !published.allowed_knowledge_scopes.includes('public')) {
      throw ASSISTANT_UNAVAILABLE();
    }

    const inserted = await client.query<ConversationRow>(
      `INSERT INTO conversations (
         business_id, location_id, assistant_id, assistant_version_id,
         channel, status, created_by_user_id, mobile_end_user_id, idempotency_key, retain_until
       )
       VALUES ($1, $2, $3, $4, 'mobile', 'active', NULL, $5, $6, CURRENT_TIMESTAMP + ($7 * interval '1 day'))
       RETURNING id, status, message_count, created_at, last_message_at`,
      [
        scope.businessId,
        profile.location_id,
        profile.assistant_id,
        published.id,
        scope.mobileEndUserId,
        idempotencyKey,
        profile.retention_days ?? limits.defaultRetentionDays,
      ],
    );
    const row = inserted.rows[0];

    if (!row) {
      throw new Error('Failed to create mobile conversation.');
    }

    return { conversation: mapConversation(row), created: true };
  });
}

/** The conversation, only if it is a live mobile conversation owned by this end user. */
export async function findOwnedMobileConversation(
  scope: MobileScope,
  conversationId: string,
): Promise<MobileConversationRecord | null> {
  const result = await queryWithTenantScope<ConversationRow>(
    scope.businessId,
    `SELECT id, status, message_count, created_at, last_message_at
       FROM conversations
      WHERE business_id = $1 AND id = $2 AND mobile_end_user_id = $3
        AND channel = 'mobile' AND deleted_at IS NULL
      LIMIT 1`,
    [scope.businessId, conversationId, scope.mobileEndUserId],
  );

  const row = result.rows[0];
  return row ? mapConversation(row) : null;
}

/** Keyset-paginated, newest first, owned conversations only. */
export async function listOwnedMobileConversations(
  scope: MobileScope,
  query: ListMobileConversationsQuery,
): Promise<MobileConversationList> {
  const params: unknown[] = [scope.businessId, scope.mobileEndUserId, query.limit + 1];
  let after = '';

  if (query.after) {
    params.push(query.after.createdAt, query.after.id);
    after = 'AND (created_at, id) < ($4::timestamptz, $5::uuid)';
  }

  const result = await queryWithTenantScope<
    ConversationRow & { cursor_ts: string }
  >(
    scope.businessId,
    `SELECT id, status, message_count, created_at, last_message_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
       FROM conversations
      WHERE business_id = $1 AND mobile_end_user_id = $2
        AND channel = 'mobile' AND deleted_at IS NULL ${after}
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    params,
  );

  const page = result.rows.slice(0, query.limit);
  const last = page.at(-1);

  return {
    conversations: page.map(mapConversation),
    nextCursor: result.rows.length > query.limit && last ? encodeCursor(last.cursor_ts, last.id) : null,
  };
}

export interface MobileMessageRecord {
  id: string;
  sequenceNumber: number;
  role: MessageRole;
  content: string;
  metadata: MessageMetadata;
  createdAt: Date;
}

/** Customer-visible messages (no system messages), oldest first, after a sequence cursor. */
export async function listMobileMessages(
  businessId: string,
  conversationId: string,
  query: { afterSequence: number; limit: number },
): Promise<{ messages: MobileMessageRecord[]; hasMore: boolean }> {
  const result = await queryWithTenantScope<{
    id: string; sequence_number: number; role: MessageRole; content: string; metadata: MessageMetadata; created_at: Date;
  }>(
    businessId,
    `SELECT id, sequence_number, role, content, metadata, created_at
       FROM conversation_messages
      WHERE business_id = $1 AND conversation_id = $2
        AND role IN ('user', 'assistant', 'operator')
        AND sequence_number > $3
      ORDER BY sequence_number ASC
      LIMIT $4`,
    [businessId, conversationId, query.afterSequence, query.limit + 1],
  );

  return {
    messages: result.rows.slice(0, query.limit).map((row) => ({
      id: row.id,
      sequenceNumber: row.sequence_number,
      role: row.role,
      content: row.content,
      metadata: row.metadata,
      createdAt: row.created_at,
    })),
    hasMore: result.rows.length > query.limit,
  };
}

/**
 * A plain user message while a human handles the conversation (no AI call), the mobile
 * counterpart of the widget's handoff message. One transaction: lock the owned conversation,
 * replay an earlier message with the same Idempotency-Key, otherwise require a handoff state and
 * room under the per-conversation message cap, then append.
 */
export async function appendMobileHandoffMessage(params: {
  scope: MobileScope;
  conversationId: string;
  content: string;
  idempotencyKey: string;
  maxMessages: number;
}): Promise<{ message: MobileMessageRecord; created: boolean }> {
  const { scope } = params;

  try {
    return await inTransaction(async (client) => {
      const locked = await client.query<{ status: ConversationStatus; message_count: number }>(
        `SELECT status, message_count
           FROM conversations
          WHERE business_id = $1 AND id = $2 AND mobile_end_user_id = $3
            AND channel = 'mobile' AND deleted_at IS NULL
          FOR UPDATE`,
        [scope.businessId, params.conversationId, scope.mobileEndUserId],
      );
      const conversation = locked.rows[0];

      if (!conversation) {
        throw CONVERSATION_NOT_FOUND();
      }

      const existing = await client.query<{
        id: string; sequence_number: number; role: MessageRole; content: string; metadata: MessageMetadata; created_at: Date;
      }>(
        `SELECT id, sequence_number, role, content, metadata, created_at
           FROM conversation_messages
          WHERE business_id = $1 AND conversation_id = $2 AND idempotency_key = $3
          LIMIT 1`,
        [scope.businessId, params.conversationId, params.idempotencyKey],
      );
      const replay = existing.rows[0];

      if (replay) {
        if (replay.role !== 'user' || replay.content !== params.content) {
          throw new HttpError(409, 'IDEMPOTENCY_KEY_CONFLICT', 'Idempotency key was already used with a different message.');
        }

        return {
          message: {
            id: replay.id, sequenceNumber: replay.sequence_number, role: replay.role,
            content: replay.content, metadata: replay.metadata, createdAt: replay.created_at,
          },
          created: false,
        };
      }

      if (conversation.status !== 'pending_human' && conversation.status !== 'human_active') {
        throw new HttpError(
          409,
          'CONVERSATION_NOT_IN_HANDOFF',
          'Messages without an AI reply are only accepted while a human is handling the conversation.',
        );
      }

      if (conversation.message_count >= params.maxMessages) {
        throw new HttpError(429, 'CONVERSATION_MESSAGE_LIMIT_REACHED', 'This conversation has reached its message limit.');
      }

      const inserted = await client.query<{
        id: string; sequence_number: number; role: MessageRole; content: string; metadata: MessageMetadata; created_at: Date;
      }>(
        `INSERT INTO conversation_messages (
           business_id, conversation_id, sequence_number, role,
           author_user_id, content, metadata, idempotency_key
         )
         SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, 'user', NULL, $3, '{}'::jsonb, $4
           FROM conversation_messages
          WHERE business_id = $1 AND conversation_id = $2
         RETURNING id, sequence_number, role, content, metadata, created_at`,
        [scope.businessId, params.conversationId, params.content, params.idempotencyKey],
      );
      const row = inserted.rows[0];

      if (!row) {
        throw new Error('Failed to insert mobile message.');
      }

      await client.query(
        `UPDATE conversations
            SET message_count = message_count + 1, last_message_at = $3
          WHERE business_id = $1 AND id = $2`,
        [scope.businessId, params.conversationId, row.created_at],
      );

      return {
        message: {
          id: row.id, sequenceNumber: row.sequence_number, role: row.role,
          content: row.content, metadata: row.metadata, createdAt: row.created_at,
        },
        created: true,
      };
    });
  } catch (error) {
    const pgError = error as { code?: unknown; constraint?: unknown };

    // A concurrent identical retry lost the unique-index race.
    if (pgError.code === '23505' && pgError.constraint === 'conversation_messages_idempotency_unique') {
      throw new HttpError(409, 'IDEMPOTENCY_KEY_CONFLICT', 'A request with the same idempotency key is already in progress or completed.');
    }

    throw error;
  }
}

/**
 * Let the owning end user cancel a handoff still waiting for an operator. Uses the same row lock
 * order as operator acceptance, so exactly one side wins the race.
 */
export async function returnMobileConversationToAi(
  scope: MobileScope,
  conversationId: string,
): Promise<MobileConversationRecord> {
  return inTransaction(async (client) => {
    const locked = await client.query<ConversationRow>(
      `SELECT id, status, message_count, created_at, last_message_at
         FROM conversations
        WHERE business_id = $1 AND id = $2 AND mobile_end_user_id = $3
          AND channel = 'mobile' AND deleted_at IS NULL
        FOR UPDATE`,
      [scope.businessId, conversationId, scope.mobileEndUserId],
    );
    const conversation = locked.rows[0];

    if (!conversation) throw CONVERSATION_NOT_FOUND();
    if (conversation.status === 'active') return mapConversation(conversation);
    if (conversation.status === 'closed') {
      throw new HttpError(409, 'CONVERSATION_CLOSED', 'Closed conversations cannot return to AI.');
    }
    if (conversation.status === 'human_active') {
      throw new HttpError(409, 'HANDOFF_ALREADY_ACCEPTED', 'A team member has already joined this conversation.');
    }
    if (conversation.status !== 'pending_human') {
      throw new HttpError(409, 'HANDOFF_NOT_PENDING', 'This conversation is not waiting for a team member.');
    }

    const handoff = (await client.query<{ status: 'pending' | 'accepted' }>(
      `SELECT status FROM conversation_handoffs
        WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')
        FOR UPDATE`,
      [scope.businessId, conversationId],
    )).rows[0];

    if (!handoff) {
      throw new HttpError(409, 'HANDOFF_NOT_PENDING', 'This conversation is no longer waiting for a team member.');
    }
    if (handoff.status === 'accepted') {
      throw new HttpError(409, 'HANDOFF_ALREADY_ACCEPTED', 'A team member has already joined this conversation.');
    }

    await client.query(
      `UPDATE conversation_handoffs SET status = 'cancelled', resolved_at = CURRENT_TIMESTAMP
        WHERE business_id = $1 AND conversation_id = $2 AND status = 'pending'`,
      [scope.businessId, conversationId],
    );
    const updated = await client.query<ConversationRow>(
      `UPDATE conversations
          SET status = 'active', assigned_operator_user_id = NULL, handoff_reason = NULL
        WHERE business_id = $1 AND id = $2
        RETURNING id, status, message_count, created_at, last_message_at`,
      [scope.businessId, conversationId],
    );
    const row = updated.rows[0];

    if (!row) throw new Error('Failed to return mobile conversation to AI.');
    return mapConversation(row);
  });
}
