import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import type {
  Conversation,
  ConversationMessage,
  ConversationStatus,
  CreateConversationInput,
  ListConversationsFilter,
  ListMessagesQuery,
  MessageMetadata,
  MessageRole,
  PaginationMeta,
  StoredConversationChannel,
} from './conversations.types.js';
import { decideStatusPatch } from './status-transitions.js';

interface ConversationRow {
  id: string;
  business_id: string;
  location_id: string | null;
  assistant_id: string;
  assistant_version_id: string;
  channel: StoredConversationChannel;
  status: ConversationStatus;
  assigned_operator_user_id: string | null;
  handoff_reason: string | null;
  created_by_user_id: string | null;
  visitor_session_id: string | null;
  mobile_end_user_id: string | null;
  web_end_user_id: string | null;
  idempotency_key: string | null;
  message_count: number;
  last_message_at: Date | null;
  retain_until: Date;
  created_at: Date;
  updated_at: Date;
}

interface ConversationMessageRow {
  id: string;
  business_id: string;
  conversation_id: string;
  sequence_number: number;
  role: MessageRole;
  author_user_id: string | null;
  content: string;
  metadata: MessageMetadata;
  idempotency_key: string | null;
  created_at: Date;
}

const CONVERSATION_COLUMNS = `
  id, business_id, location_id, assistant_id, assistant_version_id,
  channel, status, assigned_operator_user_id, handoff_reason, created_by_user_id, visitor_session_id, mobile_end_user_id, web_end_user_id, idempotency_key,
  message_count, last_message_at, retain_until, created_at, updated_at
`;

const MESSAGE_COLUMNS = `
  id, business_id, conversation_id, sequence_number, role,
  author_user_id, content, metadata, idempotency_key, created_at
`;

function mapConversationRow(row: ConversationRow): Conversation {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    assistantId: row.assistant_id,
    assistantVersionId: row.assistant_version_id,
    channel: row.channel,
    status: row.status,
    assignedOperatorUserId: row.assigned_operator_user_id,
    handoffReason: row.handoff_reason,
    createdByUserId: row.created_by_user_id,
    visitorSessionId: row.visitor_session_id,
    mobileEndUserId: row.mobile_end_user_id,
    webEndUserId: row.web_end_user_id,
    messageCount: row.message_count,
    lastMessageAt: row.last_message_at,
    retainUntil: row.retain_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageRow(row: ConversationMessageRow): ConversationMessage {
  return {
    id: row.id,
    businessId: row.business_id,
    conversationId: row.conversation_id,
    sequenceNumber: row.sequence_number,
    role: row.role,
    authorUserId: row.author_user_id,
    content: row.content,
    metadata: row.metadata,
    createdAt: row.created_at,
  };
}

function isPgUniqueViolation(error: unknown, constraintName: string): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const pgError = error as { code?: unknown; constraint?: unknown };
  return pgError.code === '23505' && pgError.constraint === constraintName;
}

async function runInTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;

  try {
    client = await postgresPool.connect();
  } catch {
    throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database is unavailable.');
  }

  let failed = true;

  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    failed = false;
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Discard broken client below.
    }

    throw error;
  } finally {
    client.release(failed);
  }
}

export async function createPlaygroundConversation(
  businessId: string,
  userId: string,
  input: CreateConversationInput,
): Promise<{ conversation: Conversation; created: boolean }> {
  try {
    return await runInTransaction(async (client) => {
      if (input.idempotencyKey !== null) {
        const existingResult = await client.query<ConversationRow>(
          `SELECT ${CONVERSATION_COLUMNS}
           FROM conversations
           WHERE business_id = $1 AND idempotency_key = $2 AND deleted_at IS NULL
           LIMIT 1`,
          [businessId, input.idempotencyKey],
        );

        const existing = existingResult.rows[0];

        if (existing) {
          if (
            existing.assistant_id !== input.assistantId ||
            (input.locationId !== null && existing.location_id !== input.locationId)
          ) {
            throw new HttpError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'Idempotency key was already used for a different conversation payload.',
            );
          }

          return { conversation: mapConversationRow(existing), created: false };
        }
      }

      const businessResult = await client.query<{ retention_days: number | null }>(
        `SELECT retention_days FROM businesses WHERE id = $1 LIMIT 1`,
        [businessId],
      );

      if (!businessResult.rows[0]) {
        throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
      }

      const retentionDays = businessResult.rows[0].retention_days ?? env.conversationRetentionDays;

      const assistantResult = await client.query<{ id: string; location_id: string | null }>(
        `SELECT id, location_id
         FROM assistants
         WHERE business_id = $1 AND id = $2
         LIMIT 1`,
        [businessId, input.assistantId],
      );

      const assistant = assistantResult.rows[0];

      if (!assistant) {
        throw new HttpError(404, 'ASSISTANT_NOT_FOUND', 'Assistant not found.');
      }

      const publishedVersionResult = await client.query<{ id: string }>(
        `SELECT id
         FROM assistant_versions
         WHERE business_id = $1 AND assistant_id = $2 AND status = 'published'
         LIMIT 1`,
        [businessId, input.assistantId],
      );

      const publishedVersion = publishedVersionResult.rows[0];

      if (!publishedVersion) {
        throw new HttpError(
          409,
          'ASSISTANT_NOT_PUBLISHED',
          'Assistant must have a published version before starting a conversation.',
        );
      }

      let resolvedLocationId: string | null = assistant.location_id;

      if (assistant.location_id !== null) {
        if (input.locationId !== null && input.locationId !== assistant.location_id) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'locationId does not match the location-scoped assistant.',
          );
        }
      } else {
        resolvedLocationId = input.locationId;
      }

      if (resolvedLocationId !== null) {
        const locationResult = await client.query<{ archived_at: Date | null }>(
          `SELECT archived_at
           FROM business_locations
           WHERE business_id = $1 AND id = $2
           LIMIT 1`,
          [businessId, resolvedLocationId],
        );

        const locationRow = locationResult.rows[0];

        if (!locationRow) {
          throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Business location not found.');
        }

        if (locationRow.archived_at !== null) {
          throw new HttpError(
            409,
            'LOCATION_ARCHIVED',
            'Cannot create a conversation for an archived business location.',
          );
        }
      }

      const inserted = await client.query<ConversationRow>(
        `INSERT INTO conversations (
           business_id, location_id, assistant_id, assistant_version_id,
           channel, status, created_by_user_id, idempotency_key, retain_until
         )
         VALUES (
           $1, $2, $3, $4,
           $5, $6, $7, $8,
           CURRENT_TIMESTAMP + ($9 * interval '1 day')
         )
         RETURNING ${CONVERSATION_COLUMNS}`,
        [
          businessId,
          resolvedLocationId,
          input.assistantId,
          publishedVersion.id,
          input.channel,
          input.status,
          userId,
          input.idempotencyKey,
          retentionDays,
        ],
      );

      const row = inserted.rows[0];

      if (!row) {
        throw new Error('Failed to create conversation.');
      }

      return { conversation: mapConversationRow(row), created: true };
    });
  } catch (error) {
    if (isPgUniqueViolation(error, 'conversations_idempotency_unique')) {
      throw new HttpError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'Concurrent request with the same idempotency key is already in progress or completed.',
      );
    }

    throw error;
  }
}

export async function listConversationsForTenant(
  businessId: string,
  filter: ListConversationsFilter,
): Promise<{ conversations: Conversation[]; pagination: PaginationMeta }> {
  const conditions = ['business_id = $1', 'deleted_at IS NULL'];
  const params: unknown[] = [businessId];

  if (filter.channel !== undefined) {
    params.push(filter.channel);
    conditions.push(`channel = $${params.length}`);
  }
  if (filter.status !== undefined) {
    params.push(filter.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filter.assistantId !== undefined) {
    params.push(filter.assistantId);
    conditions.push(`assistant_id = $${params.length}`);
  }
  if (filter.locationId !== undefined) {
    params.push(filter.locationId);
    conditions.push(`location_id = $${params.length}`);
  }

  const whereClause = conditions.join(' AND ');

  const countResult = await postgresPool.query<{ total: number }>(
    `SELECT count(*)::integer AS total
     FROM conversations
     WHERE ${whereClause}`,
    params,
  );
  const total = countResult.rows[0]?.total ?? 0;

  const listParams = [...params, filter.limit, filter.offset];
  const rowsResult = await postgresPool.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE ${whereClause}
     ORDER BY COALESCE(last_message_at, created_at) DESC, id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const conversations = rowsResult.rows.map(mapConversationRow);

  return {
    conversations,
    pagination: {
      limit: filter.limit,
      offset: filter.offset,
      total,
      hasMore: filter.offset + conversations.length < total,
    },
  };
}

export async function findActiveConversationForTenant(
  businessId: string,
  conversationId: string,
): Promise<Conversation | null> {
  const result = await postgresPool.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
     LIMIT 1`,
    [businessId, conversationId],
  );

  const row = result.rows[0];
  return row ? mapConversationRow(row) : null;
}

/**
 * Staff status update (PATCH). One transaction with the conversation row locked, so it
 * serializes with handoff accept / return-to-AI on the same row and cannot interleave with them.
 * Only transitions allowed by `decideStatusPatch` are applied. Closing a `human_active`
 * conversation is limited to its assigned operator or a business owner, checked against the
 * locked row (the same rule as return-to-AI). Closing also ends any open handoff and cancels
 * pending approvals, so a later reopen starts from a clean state.
 */
export async function updateConversationStatusForTenant(params: {
  businessId: string;
  conversationId: string;
  status: ConversationStatus;
  actorUserId: string;
  actorRole: 'owner' | 'operator';
}): Promise<Conversation> {
  return runInTransaction(async (client) => {
    const current = await client.query<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS}
       FROM conversations
       WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [params.businessId, params.conversationId],
    );
    const row = current.rows[0];
    if (!row) {
      throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }

    const decision = decideStatusPatch(row.status, params.status);
    if (decision === 'unchanged') {
      return mapConversationRow(row);
    }
    if (decision === 'rejected') {
      throw new HttpError(
        409,
        'INVALID_STATUS_TRANSITION',
        params.status === 'active'
          ? `Cannot change status from "${row.status}" to "active". Use the return-to-AI handoff action.`
          : `Cannot change status from "${row.status}" to "${params.status}". Human handoff states change only through the handoff actions.`,
      );
    }

    // Checked after the lock, so an accept that commits just before this request is honored.
    // An unassigned human_active row (legacy data) can be closed only by an owner.
    if (
      row.status === 'human_active' &&
      params.actorRole !== 'owner' &&
      row.assigned_operator_user_id !== params.actorUserId
    ) {
      throw new HttpError(
        403,
        'HANDOFF_OWNED_BY_OTHER_OPERATOR',
        'Only the assigned operator or business owner can close this conversation.',
      );
    }

    if (params.status === 'closed') {
      // Not yet accepted -> cancelled; accepted -> resolved (an operator handled it).
      await client.query(
        `UPDATE conversation_handoffs
         SET status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE 'resolved' END,
             resolved_at = CURRENT_TIMESTAMP
         WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')`,
        [params.businessId, params.conversationId],
      );
      await cancelPendingApprovalsForConversation(params.businessId, params.conversationId, params.actorUserId, client);
    }

    const updated = await client.query<ConversationRow>(
      `UPDATE conversations
       SET status = $3::text,
           assigned_operator_user_id = CASE WHEN $3::text = 'closed' THEN NULL ELSE assigned_operator_user_id END,
           handoff_reason = CASE WHEN $3::text = 'closed' THEN NULL ELSE handoff_reason END
       WHERE business_id = $1 AND id = $2
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.businessId, params.conversationId, params.status],
    );
    return mapConversationRow(updated.rows[0]!);
  });
}

export async function appendConversationMessage(params: {
  businessId: string;
  conversationId: string;
  role: MessageRole;
  authorUserId: string | null;
  content: string;
  metadata: MessageMetadata;
  idempotencyKey: string | null;
  operatorHandoff?: { actorUserId: string; actorRole: 'owner' | 'operator' };
}): Promise<{ message: ConversationMessage; created: boolean }> {
  try {
    return await runInTransaction(async (client) => {
      const convLock = await client.query<{
        id: string; message_count: number; status: ConversationStatus;
        assigned_operator_user_id: string | null;
      }>(
        `SELECT id, message_count, status, assigned_operator_user_id
         FROM conversations
         WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [params.businessId, params.conversationId],
      );

      if (!convLock.rows[0]) {
        throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      }

      if (params.operatorHandoff) {
        const conversation = convLock.rows[0];
        if (conversation.status !== 'pending_human' && conversation.status !== 'human_active') {
          throw new HttpError(409, 'CONVERSATION_NOT_IN_HANDOFF', 'Operator replies are allowed only while a handoff is active.');
        }

        const activeHandoff = await client.query<{
          status: 'pending' | 'accepted'; assigned_operator_user_id: string | null;
        }>(
          `SELECT status, assigned_operator_user_id
             FROM conversation_handoffs
            WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')
            FOR UPDATE`,
          [params.businessId, params.conversationId],
        );
        const handoff = activeHandoff.rows[0];
        const consistent = handoff && (
          conversation.status === 'pending_human'
            ? handoff.status === 'pending'
            : handoff.status === 'accepted' &&
              handoff.assigned_operator_user_id === conversation.assigned_operator_user_id
        );
        if (!consistent) {
          throw new HttpError(409, 'CONVERSATION_NOT_IN_HANDOFF', 'Operator replies are allowed only while a handoff is active.');
        }
        if (
          conversation.status === 'human_active' && conversation.assigned_operator_user_id &&
          conversation.assigned_operator_user_id !== params.operatorHandoff.actorUserId &&
          params.operatorHandoff.actorRole !== 'owner'
        ) {
          throw new HttpError(403, 'HANDOFF_OWNED_BY_OTHER_OPERATOR', 'Only the assigned operator or business owner can reply to this conversation.');
        }
      }

      if (params.idempotencyKey !== null) {
        const existingResult = await client.query<ConversationMessageRow>(
          `SELECT ${MESSAGE_COLUMNS}
           FROM conversation_messages
           WHERE business_id = $1 AND conversation_id = $2 AND idempotency_key = $3
           LIMIT 1`,
          [params.businessId, params.conversationId, params.idempotencyKey],
        );

        const existing = existingResult.rows[0];

        if (existing) {
          if (existing.role !== params.role || existing.content !== params.content || existing.author_user_id !== params.authorUserId) {
            throw new HttpError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'Idempotency key was already used with a different message payload.',
            );
          }

          return { message: mapMessageRow(existing), created: false };
        }
      }

      const maxSeqResult = await client.query<{ next_seq: number }>(
        `SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next_seq
         FROM conversation_messages
         WHERE business_id = $1 AND conversation_id = $2`,
        [params.businessId, params.conversationId],
      );
      const nextSequence = maxSeqResult.rows[0]?.next_seq ?? 1;

      const inserted = await client.query<ConversationMessageRow>(
        `INSERT INTO conversation_messages (
           business_id, conversation_id, sequence_number, role,
           author_user_id, content, metadata, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
         RETURNING ${MESSAGE_COLUMNS}`,
        [
          params.businessId,
          params.conversationId,
          nextSequence,
          params.role,
          params.authorUserId,
          params.content,
          JSON.stringify(params.metadata),
          params.idempotencyKey,
        ],
      );

      const messageRow = inserted.rows[0];

      if (!messageRow) {
        throw new Error('Failed to insert conversation message.');
      }

      await client.query(
        `UPDATE conversations
         SET
           message_count = message_count + 1,
           last_message_at = $3
         WHERE business_id = $1 AND id = $2`,
        [params.businessId, params.conversationId, messageRow.created_at],
      );

      return { message: mapMessageRow(messageRow), created: true };
    });
  } catch (error) {
    if (isPgUniqueViolation(error, 'conversation_messages_idempotency_unique')) {
      throw new HttpError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'Concurrent request with the same idempotency key is already in progress or completed.',
      );
    }

    throw error;
  }
}

export async function listMessagesForConversation(
  businessId: string,
  conversationId: string,
  query: ListMessagesQuery,
): Promise<{ messages: ConversationMessage[]; pagination: PaginationMeta } | null> {
  const convResult = await postgresPool.query<{ id: string }>(
    `SELECT id
     FROM conversations
     WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
     LIMIT 1`,
    [businessId, conversationId],
  );

  if (!convResult.rows[0]) {
    return null;
  }

  const conditions = ['business_id = $1', 'conversation_id = $2'];
  const params: unknown[] = [businessId, conversationId];

  if (query.afterSequence !== undefined) {
    params.push(query.afterSequence);
    conditions.push(`sequence_number > $${params.length}`);
  }

  const whereClause = conditions.join(' AND ');

  const countResult = await postgresPool.query<{ total: number }>(
    `SELECT count(*)::integer AS total
     FROM conversation_messages
     WHERE ${whereClause}`,
    params,
  );
  const total = countResult.rows[0]?.total ?? 0;

  const listParams = [...params, query.limit, query.offset];
  const rowsResult = await postgresPool.query<ConversationMessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM conversation_messages
     WHERE ${whereClause}
     ORDER BY sequence_number ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const messages = rowsResult.rows.map(mapMessageRow);

  return {
    messages,
    pagination: {
      limit: query.limit,
      offset: query.offset,
      total,
      hasMore: query.offset + messages.length < total,
    },
  };
}

export async function cancelPendingApprovalsForConversation(
  businessId: string,
  conversationId: string,
  actorUserId: string | null,
  queryable?: Pick<PoolClient, 'query'>,
): Promise<number> {
  const q = queryable ?? postgresPool;
  const cancelled = await q.query<{ id: string; target_resource_id: string }>(
    `UPDATE approval_requests
     SET status = 'cancelled'
     WHERE business_id = $1
       AND conversation_id = $2
       AND status = 'pending'
     RETURNING id, target_resource_id`,
    [businessId, conversationId],
  );
  for (const row of cancelled.rows) {
    await q.query(
      `UPDATE booking_requests
       SET status = 'cancelled'
       WHERE business_id = $1 AND id = $2 AND status = 'pending_approval'`,
      [businessId, row.target_resource_id],
    );
    await q.query(
      `INSERT INTO approval_audit_events (
         business_id, approval_id, event_type, actor_user_id, previous_status, new_status, metadata
       ) VALUES ($1, $2, 'cancelled', $3, 'pending', 'cancelled', $4::jsonb)`,
      [
        businessId,
        row.id,
        actorUserId,
        JSON.stringify({ conversationId, reason: 'conversation_closed_or_deleted' }),
      ],
    );
  }
  return cancelled.rows.length;
}

export interface ConversationHandoffRecord {
  id: string;
  businessId: string;
  locationId: string | null;
  conversationId: string;
  requestedByActorType: 'staff' | 'visitor' | 'ai';
  requestedByUserId: string | null;
  assignedOperatorUserId: string | null;
  status: 'pending' | 'accepted' | 'resolved' | 'cancelled';
  reason: string;
  acceptedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function createConversationHandoff(params: {
  businessId: string;
  locationId: string | null;
  conversationId: string;
  requestedByActorType: 'staff' | 'visitor' | 'ai';
  requestedByUserId: string | null;
  reason: string;
}): Promise<{ handoff: ConversationHandoffRecord; created: boolean }> {
  return runInTransaction(async (client) => {
    const convRes = await client.query<{ id: string; status: ConversationStatus }>(
      `SELECT id, status
       FROM conversations
       WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [params.businessId, params.conversationId],
    );
    const conv = convRes.rows[0];
    if (!conv) {
      throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }
    if (conv.status === 'closed') {
      throw new HttpError(409, 'CONVERSATION_CLOSED', 'Cannot hand off a closed conversation.');
    }

    const existing = await client.query<{
      id: string;
      business_id: string;
      location_id: string | null;
      conversation_id: string;
      requested_by_actor_type: 'staff' | 'visitor' | 'ai';
      requested_by_user_id: string | null;
      assigned_operator_user_id: string | null;
      status: 'pending' | 'accepted' | 'resolved' | 'cancelled';
      reason: string;
      accepted_at: Date | null;
      resolved_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, business_id, location_id, conversation_id, requested_by_actor_type,
              requested_by_user_id, assigned_operator_user_id, status, reason,
              accepted_at, resolved_at, created_at, updated_at
       FROM conversation_handoffs
       WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')
       LIMIT 1`,
      [params.businessId, params.conversationId],
    );
    if (existing.rows[0]) {
      const r = existing.rows[0];
      return {
        handoff: {
          id: r.id,
          businessId: r.business_id,
          locationId: r.location_id,
          conversationId: r.conversation_id,
          requestedByActorType: r.requested_by_actor_type,
          requestedByUserId: r.requested_by_user_id,
          assignedOperatorUserId: r.assigned_operator_user_id,
          status: r.status,
          reason: r.reason,
          acceptedAt: r.accepted_at,
          resolvedAt: r.resolved_at,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        },
        created: false,
      };
    }

    const inserted = await client.query<typeof existing.rows[number]>(
      `INSERT INTO conversation_handoffs (
         business_id, location_id, conversation_id, requested_by_actor_type,
         requested_by_user_id, status, reason
       ) VALUES ($1, $2, $3, $4, $5, 'pending', $6)
       RETURNING id, business_id, location_id, conversation_id, requested_by_actor_type,
                 requested_by_user_id, assigned_operator_user_id, status, reason,
                 accepted_at, resolved_at, created_at, updated_at`,
      [
        params.businessId,
        params.locationId,
        params.conversationId,
        params.requestedByActorType,
        params.requestedByUserId,
        params.reason,
      ],
    );
    await client.query(
      `UPDATE conversations
       SET status = 'pending_human', handoff_reason = $3
       WHERE business_id = $1 AND id = $2`,
      [params.businessId, params.conversationId, params.reason],
    );
    const r = inserted.rows[0]!;
    return {
      handoff: {
        id: r.id,
        businessId: r.business_id,
        locationId: r.location_id,
        conversationId: r.conversation_id,
        requestedByActorType: r.requested_by_actor_type,
        requestedByUserId: r.requested_by_user_id,
        assignedOperatorUserId: r.assigned_operator_user_id,
        status: r.status,
        reason: r.reason,
        acceptedAt: r.accepted_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      },
      created: true,
    };
  });
}

export async function acceptConversationHandoff(params: {
  businessId: string;
  conversationId: string;
  operatorUserId: string;
}): Promise<{ conversation: Conversation; handoff: ConversationHandoffRecord }> {
  return runInTransaction(async (client) => {
    const convRes = await client.query<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS}
       FROM conversations
       WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [params.businessId, params.conversationId],
    );
    const conv = convRes.rows[0];
    if (!conv) {
      throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }
    if (conv.status === 'closed') {
      throw new HttpError(409, 'CONVERSATION_CLOSED', 'Cannot accept handoff on a closed conversation.');
    }

    const handoffRes = await client.query<{
      id: string;
      business_id: string;
      location_id: string | null;
      conversation_id: string;
      requested_by_actor_type: 'staff' | 'visitor' | 'ai';
      requested_by_user_id: string | null;
      assigned_operator_user_id: string | null;
      status: 'pending' | 'accepted' | 'resolved' | 'cancelled';
      reason: string;
      accepted_at: Date | null;
      resolved_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, business_id, location_id, conversation_id, requested_by_actor_type,
              requested_by_user_id, assigned_operator_user_id, status, reason,
              accepted_at, resolved_at, created_at, updated_at
       FROM conversation_handoffs
       WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')
       FOR UPDATE`,
      [params.businessId, params.conversationId],
    );
    const handoff = handoffRes.rows[0];
    if (!handoff) {
      throw new HttpError(409, 'HANDOFF_NOT_PENDING', 'No pending handoff request for this conversation.');
    }
    if (handoff.status === 'accepted') {
      throw new HttpError(
        409,
        'HANDOFF_ALREADY_ACCEPTED',
        'Conversation handoff has already been accepted by an operator.',
      );
    }

    const updatedHandoff = await client.query<typeof handoffRes.rows[number]>(
      `UPDATE conversation_handoffs
       SET status = 'accepted', assigned_operator_user_id = $3, accepted_at = CURRENT_TIMESTAMP
       WHERE business_id = $1 AND id = $2
       RETURNING id, business_id, location_id, conversation_id, requested_by_actor_type,
                 requested_by_user_id, assigned_operator_user_id, status, reason,
                 accepted_at, resolved_at, created_at, updated_at`,
      [params.businessId, handoff.id, params.operatorUserId],
    );
    const updatedConv = await client.query<ConversationRow>(
      `UPDATE conversations
       SET status = 'human_active', assigned_operator_user_id = $3
       WHERE business_id = $1 AND id = $2
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.businessId, params.conversationId, params.operatorUserId],
    );

    const r = updatedHandoff.rows[0]!;
    return {
      conversation: mapConversationRow(updatedConv.rows[0]!),
      handoff: {
        id: r.id,
        businessId: r.business_id,
        locationId: r.location_id,
        conversationId: r.conversation_id,
        requestedByActorType: r.requested_by_actor_type,
        requestedByUserId: r.requested_by_user_id,
        assignedOperatorUserId: r.assigned_operator_user_id,
        status: r.status,
        reason: r.reason,
        acceptedAt: r.accepted_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      },
    };
  });
}

export async function returnConversationToAi(params: {
  businessId: string;
  conversationId: string;
  actorUserId: string;
  actorRole: 'owner' | 'operator';
}): Promise<Conversation> {
  return runInTransaction(async (client) => {
    const convRes = await client.query<ConversationRow & { assigned_operator_user_id: string | null }>(
      `SELECT ${CONVERSATION_COLUMNS}, assigned_operator_user_id
       FROM conversations
       WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [params.businessId, params.conversationId],
    );
    const conv = convRes.rows[0];
    if (!conv) {
      throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }
    if (conv.status === 'closed') {
      throw new HttpError(409, 'CONVERSATION_CLOSED', 'Closed conversations cannot return to AI.');
    }
    if (
      conv.status === 'human_active' &&
      conv.assigned_operator_user_id &&
      conv.assigned_operator_user_id !== params.actorUserId &&
      params.actorRole !== 'owner'
    ) {
      throw new HttpError(
        403,
        'HANDOFF_OWNED_BY_OTHER_OPERATOR',
        'Only the assigned operator or business owner can return this conversation to AI.',
      );
    }

    await client.query(
      `UPDATE conversation_handoffs
       SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP
       WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')`,
      [params.businessId, params.conversationId],
    );
    const updatedConv = await client.query<ConversationRow>(
      `UPDATE conversations
       SET status = 'active', assigned_operator_user_id = NULL, handoff_reason = NULL
       WHERE business_id = $1 AND id = $2
       RETURNING ${CONVERSATION_COLUMNS}`,
      [params.businessId, params.conversationId],
    );
    return mapConversationRow(updatedConv.rows[0]!);
  });
}

export async function getConversationOwnershipForOperatorMessage(
  businessId: string,
  conversationId: string,
): Promise<{ status: ConversationStatus; assignedOperatorUserId: string | null } | null> {
  const res = await postgresPool.query<{
    status: ConversationStatus;
    assigned_operator_user_id: string | null;
  }>(
    `SELECT status, assigned_operator_user_id
     FROM conversations
     WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [businessId, conversationId],
  );
  const row = res.rows[0];
  return row
    ? { status: row.status, assignedOperatorUserId: row.assigned_operator_user_id }
    : null;
}

export async function softDeleteConversationForTenant(
  businessId: string,
  conversationId: string,
  deletedByUserId: string,
): Promise<{ id: string; deletedAt: Date } | null> {
  const result = await postgresPool.query<{ id: string; deleted_at: Date }>(
    `UPDATE conversations
     SET
       deleted_at = CURRENT_TIMESTAMP,
       deleted_by_user_id = $3
     WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
     RETURNING id, deleted_at`,
    [businessId, conversationId, deletedByUserId],
  );

  const row = result.rows[0];
  return row ? { id: row.id, deletedAt: row.deleted_at } : null;
}

export async function acquireConversationTurnLease(params: {
  businessId: string;
  conversationId: string;
  requestId: string;
  ttlMs: number;
}): Promise<boolean> {
  const result = await postgresPool.query<{ request_id: string }>(
    `INSERT INTO conversation_turn_leases (conversation_id, business_id, request_id, expires_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP + ($4::integer * INTERVAL '1 millisecond'))
     ON CONFLICT (conversation_id) DO UPDATE
       SET request_id = EXCLUDED.request_id,
           acquired_at = CURRENT_TIMESTAMP,
           expires_at = EXCLUDED.expires_at
       WHERE conversation_turn_leases.expires_at <= CURRENT_TIMESTAMP
     RETURNING request_id`,
    [params.conversationId, params.businessId, params.requestId, params.ttlMs],
  );
  return result.rows[0]?.request_id === params.requestId;
}

export async function releaseConversationTurnLease(
  businessId: string,
  conversationId: string,
  requestId: string,
): Promise<boolean> {
  const result = await postgresPool.query<{ request_id: string }>(
    `DELETE FROM conversation_turn_leases
     WHERE business_id = $1 AND conversation_id = $2 AND request_id = $3
     RETURNING request_id`,
    [businessId, conversationId, requestId],
  );
  return Boolean(result.rows[0]);
}

export async function renewConversationTurnLease(params: {
  businessId: string;
  conversationId: string;
  requestId: string;
  ttlMs: number;
}): Promise<boolean> {
  const result = await postgresPool.query<{ request_id: string }>(
    `UPDATE conversation_turn_leases
     SET expires_at = CURRENT_TIMESTAMP + ($4::integer * INTERVAL '1 millisecond')
     WHERE business_id = $1
       AND conversation_id = $2
       AND request_id = $3
       AND expires_at > CURRENT_TIMESTAMP
     RETURNING request_id`,
    [params.businessId, params.conversationId, params.requestId, params.ttlMs],
  );
  return result.rows[0]?.request_id === params.requestId;
}

export async function verifyConversationTurnLease(params: {
  businessId: string;
  conversationId: string;
  requestId: string;
}): Promise<boolean> {
  const result = await postgresPool.query<{ active: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM conversation_turn_leases
       WHERE business_id = $1
         AND conversation_id = $2
         AND request_id = $3
         AND expires_at > CURRENT_TIMESTAMP
     ) AS active`,
    [params.businessId, params.conversationId, params.requestId],
  );
  return result.rows[0]?.active === true;
}

export interface CheckpointCleanupJob {
  id: string;
  businessId: string;
  conversationId: string;
  threadId: string;
  reason: 'soft_delete' | 'purge' | 'retention';
  status: 'pending' | 'completed' | 'failed';
  retryCount: number;
  maxRetries: number;
}

export async function enqueueCheckpointCleanupJob(params: {
  businessId: string;
  conversationId: string;
  reason: 'soft_delete' | 'purge' | 'retention';
}): Promise<CheckpointCleanupJob> {
  const threadId = `tenant:${params.businessId}:conv:${params.conversationId}`;
  const result = await postgresPool.query<{
    id: string;
    business_id: string;
    conversation_id: string;
    thread_id: string;
    reason: 'soft_delete' | 'purge' | 'retention';
    status: 'pending' | 'completed' | 'failed';
    retry_count: number;
    max_retries: number;
  }>(
    `INSERT INTO checkpoint_cleanup_jobs (business_id, conversation_id, thread_id, reason)
     VALUES ($1, $2, $3, $4)
     RETURNING id, business_id, conversation_id, thread_id, reason, status, retry_count, max_retries`,
    [params.businessId, params.conversationId, threadId, params.reason],
  );
  const row = result.rows[0];
  if (!row) {
    throw new HttpError(500, 'INTERNAL_ERROR', 'Failed to enqueue checkpoint cleanup job.');
  }
  return {
    id: row.id,
    businessId: row.business_id,
    conversationId: row.conversation_id,
    threadId: row.thread_id,
    reason: row.reason,
    status: row.status,
    retryCount: row.retry_count,
    maxRetries: row.max_retries,
  };
}

export async function markCheckpointCleanupCompleted(jobId: string): Promise<void> {
  await postgresPool.query(
    `UPDATE checkpoint_cleanup_jobs
     SET status = 'completed', completed_at = CURRENT_TIMESTAMP, last_error_code = NULL
     WHERE id = $1`,
    [jobId],
  );
}

export async function markCheckpointCleanupFailed(
  jobId: string,
  errorCode: string,
): Promise<void> {
  await postgresPool.query(
    `UPDATE checkpoint_cleanup_jobs
     SET
       retry_count = retry_count + 1,
       status = CASE WHEN retry_count + 1 >= max_retries THEN 'failed' ELSE 'pending' END,
       next_retry_at = CURRENT_TIMESTAMP + make_interval(secs => LEAST(60, (1 << LEAST(retry_count, 5)))),
       last_error_code = $2
     WHERE id = $1`,
    [jobId, errorCode.slice(0, 64)],
  );
}

export async function processPendingCheckpointCleanupJobs(
  deleteFn: (businessId: string, conversationId: string) => Promise<void>,
  limit = 10,
): Promise<{ processed: number; completed: number; failed: number }> {
  const claimed = await runInTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      business_id: string;
      conversation_id: string;
    }>(
      `SELECT id, business_id, conversation_id
       FROM checkpoint_cleanup_jobs
       WHERE status = 'pending' AND next_retry_at <= CURRENT_TIMESTAMP
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    return res.rows;
  });

  let completed = 0;
  let failed = 0;
  for (const job of claimed) {
    try {
      await deleteFn(job.business_id, job.conversation_id);
      await markCheckpointCleanupCompleted(job.id);
      completed += 1;
    } catch (error) {
      const code = error instanceof HttpError ? error.code : 'CHECKPOINT_CLEANUP_FAILED';
      await markCheckpointCleanupFailed(job.id, code);
      failed += 1;
    }
  }
  return { processed: claimed.length, completed, failed };
}

export async function purgeConversationForTenant(
  businessId: string,
  conversationId: string,
): Promise<boolean> {
  const result = await postgresPool.query<{ id: string }>(
    `DELETE FROM conversations
     WHERE business_id = $1 AND id = $2
     RETURNING id`,
    [businessId, conversationId],
  );

  return Boolean(result.rows[0]);
}

export function buildAssistantReplyIdempotencyKey(userIdempotencyKey: string): string {
  const digest = createHash('sha256').update(userIdempotencyKey, 'utf8').digest('hex');
  return `turn-reply:${digest}`;
}

async function lookupTurnPairByIdempotency(
  queryable: Pick<PoolClient, 'query'>,
  businessId: string,
  conversationId: string,
  userIdempotencyKey: string,
  expectedUserContent: string,
  expectedConsentHash?: string,
): Promise<{ userMessage: ConversationMessage; assistantMessage: ConversationMessage } | null> {
  const userResult = await queryable.query<ConversationMessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM conversation_messages
     WHERE business_id = $1 AND conversation_id = $2 AND idempotency_key = $3
     LIMIT 1`,
    [businessId, conversationId, userIdempotencyKey],
  );

  const userRow = userResult.rows[0];
  if (!userRow) {
    return null;
  }

  const storedConsentHash = typeof userRow.metadata?.idempotencyConsentHash === 'string'
    ? userRow.metadata.idempotencyConsentHash
    : null;
  if (
    userRow.role !== 'user' ||
    userRow.content !== expectedUserContent ||
    (storedConsentHash !== null && expectedConsentHash !== undefined && storedConsentHash !== expectedConsentHash)
  ) {
    throw new HttpError(
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
      'Idempotency key was already used with a different message payload.',
    );
  }

  const assistantKey = buildAssistantReplyIdempotencyKey(userIdempotencyKey);
  const assistantResult = await queryable.query<ConversationMessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM conversation_messages
     WHERE business_id = $1 AND conversation_id = $2 AND idempotency_key = $3
     LIMIT 1`,
    [businessId, conversationId, assistantKey],
  );

  const assistantRow = assistantResult.rows[0];
  if (!assistantRow) {
    throw new HttpError(
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
      'Idempotency key was already used for a standalone message.',
    );
  }

  return {
    userMessage: mapMessageRow(userRow),
    assistantMessage: mapMessageRow(assistantRow),
  };
}

export async function findTurnByIdempotencyKey(
  businessId: string,
  conversationId: string,
  userIdempotencyKey: string,
  expectedUserContent: string,
  expectedConsentHash?: string,
): Promise<{ userMessage: ConversationMessage; assistantMessage: ConversationMessage } | null> {
  return lookupTurnPairByIdempotency(
    postgresPool,
    businessId,
    conversationId,
    userIdempotencyKey,
    expectedUserContent,
    expectedConsentHash,
  );
}

export async function findRecentTurnContextMessages(
  businessId: string,
  conversationId: string,
  limit: number,
): Promise<ConversationMessage[]> {
  const result = await postgresPool.query<ConversationMessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     FROM conversation_messages
     WHERE business_id = $1 AND conversation_id = $2
     ORDER BY sequence_number DESC
     LIMIT $3`,
    [businessId, conversationId, limit],
  );

  return result.rows.reverse().map(mapMessageRow);
}

export async function persistConversationTurn(params: {
  businessId: string;
  conversationId: string;
  /** Channel the caller verified; the locked row must still match it. */
  channel: StoredConversationChannel;
  /** Staff author, or null for a visitor-authored user message. */
  authorUserId: string | null;
  userContent: string;
  userConsentHash?: string;
  assistantContent: string;
  assistantMetadata: MessageMetadata;
  idempotencyKey: string | null;
  allowPendingHuman?: boolean;
}): Promise<{
  userMessage: ConversationMessage;
  assistantMessage: ConversationMessage;
  created: boolean;
}> {
  try {
    return await runInTransaction(async (client) => {
      const convLock = await client.query<{
        id: string;
        channel: StoredConversationChannel;
        status: ConversationStatus;
      }>(
        `SELECT id, channel, status
         FROM conversations
         WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [params.businessId, params.conversationId],
      );

      const conv = convLock.rows[0];
      if (!conv) {
        throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      }

      if (conv.channel !== params.channel) {
        throw new HttpError(
          403,
          'FORBIDDEN_CONVERSATION_CHANNEL',
          'Conversation channel does not match this turn endpoint.',
        );
      }

      const allowedStatuses: ConversationStatus[] = params.allowPendingHuman
        ? ['active', 'pending_human']
        : ['active'];
      if (!allowedStatuses.includes(conv.status)) {
        throw new HttpError(
          409,
          'CONVERSATION_NOT_ACTIVE',
          'AI replies are disabled unless the conversation status is active.',
        );
      }

      if (params.idempotencyKey !== null) {
        const existingPair = await lookupTurnPairByIdempotency(
          client,
          params.businessId,
          params.conversationId,
          params.idempotencyKey,
          params.userContent,
          params.userConsentHash,
        );

        if (existingPair) {
          return { ...existingPair, created: false };
        }
      }

      const maxSeqResult = await client.query<{ next_seq: number }>(
        `SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next_seq
         FROM conversation_messages
         WHERE business_id = $1 AND conversation_id = $2`,
        [params.businessId, params.conversationId],
      );
      const nextSequence = maxSeqResult.rows[0]?.next_seq ?? 1;
      const assistantIdempotencyKey =
        params.idempotencyKey !== null
          ? buildAssistantReplyIdempotencyKey(params.idempotencyKey)
          : null;

      const userMetadata: MessageMetadata =
        params.idempotencyKey !== null && params.userConsentHash
          ? { idempotencyConsentHash: params.userConsentHash }
          : {};

      const insertedUser = await client.query<ConversationMessageRow>(
        `INSERT INTO conversation_messages (
           business_id, conversation_id, sequence_number, role,
           author_user_id, content, metadata, idempotency_key
         )
         VALUES ($1, $2, $3, 'user', $4, $5, $6::jsonb, $7)
         RETURNING ${MESSAGE_COLUMNS}`,
        [
          params.businessId,
          params.conversationId,
          nextSequence,
          params.authorUserId,
          params.userContent,
          JSON.stringify(userMetadata),
          params.idempotencyKey,
        ],
      );

      const insertedAssistant = await client.query<ConversationMessageRow>(
        `INSERT INTO conversation_messages (
           business_id, conversation_id, sequence_number, role,
           author_user_id, content, metadata, idempotency_key
         )
         VALUES ($1, $2, $3, 'assistant', NULL, $4, $5::jsonb, $6)
         RETURNING ${MESSAGE_COLUMNS}`,
        [
          params.businessId,
          params.conversationId,
          nextSequence + 1,
          params.assistantContent,
          JSON.stringify(params.assistantMetadata),
          assistantIdempotencyKey,
        ],
      );

      const userRow = insertedUser.rows[0];
      const assistantRow = insertedAssistant.rows[0];

      if (!userRow || !assistantRow) {
        throw new Error('Failed to insert conversation turn messages.');
      }

      await client.query(
        `UPDATE conversations
         SET
           message_count = message_count + 2,
           last_message_at = $3
         WHERE business_id = $1 AND id = $2`,
        [params.businessId, params.conversationId, assistantRow.created_at],
      );

      return {
        userMessage: mapMessageRow(userRow),
        assistantMessage: mapMessageRow(assistantRow),
        created: true,
      };
    });
  } catch (error) {
    if (isPgUniqueViolation(error, 'conversation_messages_idempotency_unique')) {
      throw new HttpError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'Concurrent request with the same idempotency key is already in progress or completed.',
      );
    }

    throw error;
  }
}

/**
 * Purges expired conversations in bounded batches and durably enqueues
 * LangGraph checkpoint cleanup jobs with reason `retention` in the same transaction.
 */
export async function purgeExpiredConversationsBatch(
  limit = 50,
): Promise<Array<{ businessId: string; conversationId: string }>> {
  return runInTransaction(async (client) => {
    const expired = await client.query<{ id: string; business_id: string }>(
      `SELECT id, business_id
       FROM conversations
       WHERE retain_until <= CURRENT_TIMESTAMP
       ORDER BY retain_until ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit],
    );

    const purged: Array<{ businessId: string; conversationId: string }> = [];
    for (const row of expired.rows) {
      const deleted = await client.query<{ id: string }>(
        `DELETE FROM conversations
         WHERE business_id = $1 AND id = $2
         RETURNING id`,
        [row.business_id, row.id],
      );
      if (deleted.rows[0]) {
        const threadId = `tenant:${row.business_id}:conv:${row.id}`;
        await client.query(
          `INSERT INTO checkpoint_cleanup_jobs (business_id, conversation_id, thread_id, reason)
           VALUES ($1, $2, $3, 'retention')`,
          [row.business_id, row.id, threadId],
        );
        purged.push({ businessId: row.business_id, conversationId: row.id });
      }
    }

    return purged;
  });
}

/**
 * Removes expired visitor sessions that no longer own any persisted conversations.
 */
export async function purgeExpiredVisitorSessions(limit = 100): Promise<number> {
  const result = await postgresPool.query<{ id: string }>(
    `DELETE FROM visitor_sessions
     WHERE id IN (
       SELECT vs.id
       FROM visitor_sessions vs
       WHERE vs.expires_at <= CURRENT_TIMESTAMP
         AND NOT EXISTS (
           SELECT 1 FROM conversations c
           WHERE c.business_id = vs.business_id AND c.visitor_session_id = vs.id
         )
       ORDER BY vs.expires_at ASC
       LIMIT $1
     )
     RETURNING id`,
    [limit],
  );
  return result.rows.length;
}

