import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { postgresPool, queryWithTenantScope } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import type { AssistantTone, KnowledgeScope } from '../assistants/assistants.types.js';
import type { WeeklyOpeningHours } from '../businesses/businesses.types.js';
import {
  assertTenantServiceAvailable,
  assertWidgetInstallationCapacity,
} from '../entitlements/entitlements.repository.js';
import type {
  ConversationStatus,
  MessageMetadata,
  MessageRole,
} from '../conversations/conversations.types.js';
import type {
  CreateWidgetInstallationInput,
  UpdateWidgetInstallationInput,
  VisitorMessagesQuery,
  WidgetAssistantProfile,
  WidgetBusinessHours,
  WidgetInstallation,
  WidgetInstallationStatus,
  WidgetTemplate,
} from './widget.types.js';

interface WidgetInstallationRow {
  id: string;
  business_id: string;
  assistant_id: string;
  name: string;
  allowed_origins: string[];
  template: WidgetTemplate;
  status: WidgetInstallationStatus;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const INSTALLATION_COLUMNS = `
  id, business_id, assistant_id, name, allowed_origins,
  COALESCE(to_jsonb(widget_installations)->>'template', 'system') AS template, status,
  created_by_user_id, created_at, updated_at
`;

function mapInstallationRow(row: WidgetInstallationRow): WidgetInstallation {
  return {
    id: row.id,
    businessId: row.business_id,
    assistantId: row.assistant_id,
    name: row.name,
    allowedOrigins: row.allowed_origins,
    template: row.template,
    status: row.status,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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

// Used for every visitor-facing "assistant cannot serve visitors" case, so the public API does
// not reveal whether the assistant is unpublished, staff-only, or bound to an archived location.
const ASSISTANT_UNAVAILABLE = () =>
  new HttpError(409, 'WIDGET_ASSISTANT_UNAVAILABLE', 'The assistant is not available.');

// ---------------------------------------------------------------------------------------------
// Staff installation configuration
// ---------------------------------------------------------------------------------------------

export async function listWidgetInstallationsForTenant(businessId: string): Promise<WidgetInstallation[]> {
  const result = await postgresPool.query<WidgetInstallationRow>(
    `SELECT ${INSTALLATION_COLUMNS}
     FROM widget_installations
     WHERE business_id = $1
     ORDER BY created_at DESC, id DESC`,
    [businessId],
  );

  return result.rows.map(mapInstallationRow);
}

export async function findWidgetInstallationForTenant(
  businessId: string,
  installationId: string,
): Promise<WidgetInstallation | null> {
  const result = await postgresPool.query<WidgetInstallationRow>(
    `SELECT ${INSTALLATION_COLUMNS}
     FROM widget_installations
     WHERE business_id = $1 AND id = $2
     LIMIT 1`,
    [businessId, installationId],
  );

  const row = result.rows[0];
  return row ? mapInstallationRow(row) : null;
}

export async function createWidgetInstallationForTenant(
  businessId: string,
  userId: string,
  input: CreateWidgetInstallationInput,
): Promise<WidgetInstallation> {
  // Tenant-scoped lookup first so a foreign assistant ID is a plain 404; the composite FK is
  // the database-level backstop.
  const assistant = await postgresPool.query<{ id: string }>(
    `SELECT id FROM assistants WHERE business_id = $1 AND id = $2 LIMIT 1`,
    [businessId, input.assistantId],
  );

  if (!assistant.rows[0]) {
    throw new HttpError(404, 'ASSISTANT_NOT_FOUND', 'Assistant not found.');
  }

  return runInTransaction(async (client) => {
    // Mobile 02: a new installation is active, so it must fit the plan's widget_limit.
    await assertWidgetInstallationCapacity(client, businessId, null);

    const result = await client.query<WidgetInstallationRow>(
      `INSERT INTO widget_installations (business_id, assistant_id, name, allowed_origins, created_by_user_id)
       VALUES ($1, $2, $3, $4::text[], $5)
       RETURNING ${INSTALLATION_COLUMNS}`,
      [businessId, input.assistantId, input.name, input.allowedOrigins, userId],
    );

    const row = result.rows[0];

    if (!row) {
      throw new Error('Failed to create widget installation.');
    }

    return mapInstallationRow(row);
  });
}

/**
 * Update an installation. Disabling it also revokes its live visitor sessions in the same
 * transaction, so re-enabling later does not resurrect old tokens.
 */
export async function updateWidgetInstallationForTenant(
  businessId: string,
  installationId: string,
  input: UpdateWidgetInstallationInput,
): Promise<WidgetInstallation | null> {
  return runInTransaction(async (client) => {
    if (input.template !== undefined) {
      const schema = await client.query<{ available: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'widget_installations' AND column_name = 'template'
         ) AS available`,
      );
      if (!schema.rows[0]?.available) {
        throw new HttpError(503, 'WIDGET_TEMPLATE_MIGRATION_REQUIRED', 'Widget template settings are not available until the database migration is applied.');
      }
    }

    const current = await client.query<{ status: WidgetInstallationStatus }>(
      `SELECT status FROM widget_installations WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, installationId],
    );

    if (!current.rows[0]) {
      return null;
    }

    // Mobile 02: re-enabling a disabled installation must fit the plan's widget_limit.
    if (input.status === 'active' && current.rows[0].status !== 'active') {
      await assertWidgetInstallationCapacity(client, businessId, installationId);
    }

    const templateSet = input.template === undefined ? '' : ', template = $6';
    const values: unknown[] = [
      businessId,
      installationId,
      input.name ?? null,
      input.allowedOrigins ?? null,
      input.status ?? null,
    ];
    if (input.template !== undefined) values.push(input.template);

    const result = await client.query<WidgetInstallationRow>(
      `UPDATE widget_installations
       SET name = COALESCE($3, name),
           allowed_origins = COALESCE($4::text[], allowed_origins),
           status = COALESCE($5, status)${templateSet}
       WHERE business_id = $1 AND id = $2
       RETURNING ${INSTALLATION_COLUMNS}`,
      values,
    );

    if (input.status === 'disabled' && current.rows[0].status !== 'disabled') {
      await client.query(
        `UPDATE visitor_sessions
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE business_id = $1 AND installation_id = $2
           AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP`,
        [businessId, installationId],
      );
    }

    const row = result.rows[0];
    return row ? mapInstallationRow(row) : null;
  });
}

// ---------------------------------------------------------------------------------------------
// Visitor sessions
// ---------------------------------------------------------------------------------------------

/**
 * Create a visitor session for an active installation and an allowed origin. The installation
 * row is locked so the rolling hourly session quota cannot be exceeded by concurrent requests.
 */
export async function createVisitorSession(params: {
  installationId: string;
  origin: string;
  tokenHash: string;
  ttlSeconds: number;
  maxSessionsPerHour: number;
}): Promise<{
  sessionId: string;
  businessId: string;
  expiresAt: Date;
  assistant: WidgetAssistantProfile;
  businessHours: WidgetBusinessHours;
  template: WidgetTemplate;
}> {
  return runInTransaction(async (client) => {
    const installationResult = await client.query<{
      business_id: string;
      assistant_id: string;
      allowed_origins: string[];
      template: WidgetTemplate;
      timezone: string | null;
      opening_hours: WeeklyOpeningHours | null;
    }>(
      `SELECT wi.business_id, wi.assistant_id, wi.allowed_origins,
              COALESCE(to_jsonb(wi)->>'template', 'system') AS template,
              b.timezone, b.opening_hours
       FROM widget_installations wi
       JOIN businesses b ON b.id = wi.business_id
       WHERE wi.id = $1 AND wi.status = 'active'
       FOR UPDATE`,
      [params.installationId],
    );

    const installation = installationResult.rows[0];

    // Unknown and disabled installations are indistinguishable to the public caller.
    if (!installation) {
      throw new HttpError(404, 'WIDGET_INSTALLATION_NOT_FOUND', 'Widget installation not found.');
    }

    if (!installation.allowed_origins.includes(params.origin)) {
      throw new HttpError(403, 'WIDGET_ORIGIN_DENIED', 'This website is not allowed to use the widget.');
    }

    // Mobile 02: suspended tenants and inactive subscriptions get no new visitor sessions.
    // Checked after the origin so only allowlisted sites learn the tenant's state.
    await assertTenantServiceAvailable(client, installation.business_id);

    const versionResult = await client.query<{
      display_name: string;
      description: string | null;
      welcome_message: string;
      language: string;
      tone: AssistantTone;
      allowed_knowledge_scopes: KnowledgeScope[];
    }>(
      `SELECT display_name, description, welcome_message, language, tone, allowed_knowledge_scopes
       FROM assistant_versions
       WHERE business_id = $1 AND assistant_id = $2 AND status = 'published'
       LIMIT 1`,
      [installation.business_id, installation.assistant_id],
    );

    const version = versionResult.rows[0];

    if (!version || !version.allowed_knowledge_scopes.includes('public')) {
      throw ASSISTANT_UNAVAILABLE();
    }

    const recent = await client.query<{ total: number }>(
      `SELECT count(*)::integer AS total
       FROM visitor_sessions
       WHERE installation_id = $1 AND created_at > CURRENT_TIMESTAMP - interval '1 hour'`,
      [params.installationId],
    );

    if ((recent.rows[0]?.total ?? 0) >= params.maxSessionsPerHour) {
      throw new HttpError(
        429,
        'WIDGET_SESSION_QUOTA_EXCEEDED',
        'Too many chat sessions were started recently. Please try again later.',
        { 'Retry-After': '60' },
      );
    }

    const inserted = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO visitor_sessions (business_id, installation_id, token_hash, origin, expires_at)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + ($5 * interval '1 second'))
       RETURNING id, expires_at`,
      [installation.business_id, params.installationId, params.tokenHash, params.origin, params.ttlSeconds],
    );

    const session = inserted.rows[0];

    if (!session) {
      throw new Error('Failed to create visitor session.');
    }

    return {
      sessionId: session.id,
      businessId: installation.business_id,
      expiresAt: session.expires_at,
      assistant: {
        displayName: version.display_name,
        description: version.description,
        welcomeMessage: version.welcome_message,
        language: version.language,
        tone: version.tone,
      },
      businessHours: {
        timezone: installation.timezone,
        openingHours: installation.opening_hours,
      },
      template: installation.template,
    };
  });
}

export interface VisitorSessionLookup {
  sessionId: string;
  businessId: string;
  installationId: string;
  assistantId: string;
  origin: string;
  expiresAt: Date;
  expired: boolean;
  revoked: boolean;
  installationActive: boolean;
  allowedOrigins: string[];
  businessActive: boolean;
}

/** Look a session up by token hash. Expiry is evaluated by the database clock. */
export async function findVisitorSessionByTokenHash(tokenHash: string): Promise<VisitorSessionLookup | null> {
  const result = await postgresPool.query<{
    id: string;
    business_id: string;
    installation_id: string;
    assistant_id: string;
    origin: string;
    expires_at: Date;
    expired: boolean;
    revoked: boolean;
    installation_status: WidgetInstallationStatus;
    allowed_origins: string[];
    business_status: string;
  }>(
    `SELECT vs.id, vs.business_id, vs.installation_id, wi.assistant_id, vs.origin, vs.expires_at,
            vs.expires_at <= CURRENT_TIMESTAMP AS expired,
            vs.revoked_at IS NOT NULL AS revoked,
            wi.status AS installation_status, wi.allowed_origins, b.status AS business_status
     FROM visitor_sessions vs
     JOIN widget_installations wi
       ON wi.business_id = vs.business_id AND wi.id = vs.installation_id
     JOIN businesses b ON b.id = vs.business_id
     WHERE vs.token_hash = $1
     LIMIT 1`,
    [tokenHash],
  );

  const row = result.rows[0];

  if (!row) {
    return null;
  }

  return {
    sessionId: row.id,
    businessId: row.business_id,
    installationId: row.installation_id,
    assistantId: row.assistant_id,
    origin: row.origin,
    expiresAt: row.expires_at,
    expired: row.expired,
    revoked: row.revoked,
    installationActive: row.installation_status === 'active',
    allowedOrigins: row.allowed_origins,
    businessActive: row.business_status === 'active',
  };
}

/** Atomically count one AI turn against the session quota; false when the quota is used up. */
export async function consumeVisitorTurnQuota(
  businessId: string,
  sessionId: string,
  maxTurns: number,
): Promise<boolean> {
  const result = await postgresPool.query(
    `UPDATE visitor_sessions
     SET turn_count = turn_count + 1
     WHERE business_id = $1 AND id = $2 AND turn_count < $3`,
    [businessId, sessionId, maxTurns],
  );

  return result.rowCount === 1;
}

// ---------------------------------------------------------------------------------------------
// Visitor conversations and messages
// ---------------------------------------------------------------------------------------------

export interface VisitorConversationRecord {
  id: string;
  status: ConversationStatus;
  createdAt: Date;
  lastMessageAt: Date | null;
}

interface VisitorConversationRow {
  id: string;
  status: ConversationStatus;
  created_at: Date;
  last_message_at: Date | null;
}

function mapVisitorConversationRow(row: VisitorConversationRow): VisitorConversationRecord {
  return {
    id: row.id,
    status: row.status,
    createdAt: row.created_at,
    lastMessageAt: row.last_message_at,
  };
}

/**
 * Create a visitor conversation owned by the session. The session's conversation counter is
 * incremented in the same transaction, so a failure does not consume quota.
 */
export async function createVisitorConversation(params: {
  businessId: string;
  sessionId: string;
  installationId: string;
  maxConversations: number;
}): Promise<VisitorConversationRecord> {
  return runInTransaction(async (client) => {
    const quota = await client.query(
      `UPDATE visitor_sessions
       SET conversation_count = conversation_count + 1
       WHERE business_id = $1 AND id = $2 AND conversation_count < $3`,
      [params.businessId, params.sessionId, params.maxConversations],
    );

    if (quota.rowCount !== 1) {
      throw new HttpError(
        429,
        'VISITOR_CONVERSATION_QUOTA_EXCEEDED',
        'This chat session cannot start more conversations.',
      );
    }

    const assistantResult = await client.query<{
      assistant_id: string;
      location_id: string | null;
      location_archived: boolean;
      retention_days: number | null;
    }>(
      `SELECT a.id AS assistant_id, a.location_id,
              (bl.archived_at IS NOT NULL) AS location_archived,
              b.retention_days
       FROM widget_installations wi
       JOIN assistants a ON a.business_id = wi.business_id AND a.id = wi.assistant_id
       JOIN businesses b ON b.id = wi.business_id
       LEFT JOIN business_locations bl ON bl.business_id = a.business_id AND bl.id = a.location_id
       WHERE wi.business_id = $1 AND wi.id = $2 AND wi.status = 'active'
       LIMIT 1`,
      [params.businessId, params.installationId],
    );

    const assistant = assistantResult.rows[0];

    if (!assistant || assistant.location_archived) {
      throw ASSISTANT_UNAVAILABLE();
    }

    const versionResult = await client.query<{ id: string; allowed_knowledge_scopes: KnowledgeScope[] }>(
      `SELECT id, allowed_knowledge_scopes
       FROM assistant_versions
       WHERE business_id = $1 AND assistant_id = $2 AND status = 'published'
       LIMIT 1`,
      [params.businessId, assistant.assistant_id],
    );

    const version = versionResult.rows[0];

    if (!version || !version.allowed_knowledge_scopes.includes('public')) {
      throw ASSISTANT_UNAVAILABLE();
    }

    const inserted = await client.query<VisitorConversationRow>(
      `INSERT INTO conversations (
         business_id, location_id, assistant_id, assistant_version_id,
         channel, status, created_by_user_id, visitor_session_id, retain_until
       )
       VALUES (
         $1, $2, $3, $4,
         'visitor', 'active', NULL, $5,
         CURRENT_TIMESTAMP + ($6 * interval '1 day')
       )
       RETURNING id, status, created_at, last_message_at`,
      [
        params.businessId,
        assistant.location_id,
        assistant.assistant_id,
        version.id,
        params.sessionId,
        assistant.retention_days ?? env.conversationRetentionDays,
      ],
    );

    const row = inserted.rows[0];

    if (!row) {
      throw new Error('Failed to create visitor conversation.');
    }

    return mapVisitorConversationRow(row);
  });
}

/**
 * Ownership check: the conversation must be a live visitor conversation created by this exact
 * session in this tenant. Anything else (another visitor, a playground conversation, another
 * tenant, a deleted conversation) is reported as not found.
 */
export async function findVisitorOwnedConversation(
  businessId: string,
  sessionId: string,
  conversationId: string,
): Promise<VisitorConversationRecord | null> {
  const result = await queryWithTenantScope<VisitorConversationRow>(
    businessId,
    `SELECT id, status, created_at, last_message_at
     FROM conversations
     WHERE business_id = $1 AND id = $2 AND visitor_session_id = $3
       AND channel = 'visitor' AND deleted_at IS NULL
     LIMIT 1`,
    [businessId, conversationId, sessionId],
  );

  const row = result.rows[0];
  return row ? mapVisitorConversationRow(row) : null;
}

export interface VisitorMessageRecord {
  id: string;
  sequenceNumber: number;
  role: MessageRole;
  content: string;
  metadata: MessageMetadata;
  createdAt: Date;
}

/** Visitor-visible messages only (no system messages), in order, after a sequence cursor. */
export async function listVisitorMessages(
  businessId: string,
  conversationId: string,
  query: VisitorMessagesQuery,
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
     WHERE business_id = $1 AND conversation_id = $2
       AND role IN ('user', 'assistant', 'operator')
       AND sequence_number > $3
     ORDER BY sequence_number ASC
     LIMIT $4`,
    [businessId, conversationId, query.afterSequence, query.limit + 1],
  );

  const rows = result.rows.slice(0, query.limit);

  return {
    messages: rows.map((row) => ({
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
 * A plain visitor message while a human handles the conversation (no AI call). One transaction:
 * lock the visitor-owned conversation, require `pending_human`/`human_active`, replay an earlier
 * message with the same Idempotency-Key (no quota used), otherwise consume one unit of the
 * session's message quota and append the message.
 */
export async function appendVisitorHandoffMessage(params: {
  businessId: string;
  sessionId: string;
  conversationId: string;
  content: string;
  idempotencyKey: string;
  maxTurns: number;
}): Promise<{ message: VisitorMessageRecord; created: boolean }> {
  try {
    return await runInTransaction(async (client) => {
      const conversation = await client.query<{ status: ConversationStatus }>(
        `SELECT status
         FROM conversations
         WHERE business_id = $1 AND id = $2 AND visitor_session_id = $3
           AND channel = 'visitor' AND deleted_at IS NULL
         FOR UPDATE`,
        [params.businessId, params.conversationId, params.sessionId],
      );

      const status = conversation.rows[0]?.status;

      if (status === undefined) {
        throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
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
        [params.businessId, params.conversationId, params.idempotencyKey],
      );

      const replay = existing.rows[0];

      if (replay) {
        if (replay.role !== 'user' || replay.content !== params.content) {
          throw new HttpError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency key was already used with a different message.',
          );
        }

        return {
          message: {
            id: replay.id,
            sequenceNumber: replay.sequence_number,
            role: replay.role,
            content: replay.content,
            metadata: replay.metadata,
            createdAt: replay.created_at,
          },
          created: false,
        };
      }

      if (status !== 'pending_human' && status !== 'human_active') {
        throw new HttpError(
          409,
          'CONVERSATION_NOT_IN_HANDOFF',
          'Messages without an AI reply are only accepted while a human is handling the conversation.',
        );
      }

      const quota = await client.query(
        `UPDATE visitor_sessions
         SET turn_count = turn_count + 1
         WHERE business_id = $1 AND id = $2 AND turn_count < $3`,
        [params.businessId, params.sessionId, params.maxTurns],
      );

      if (quota.rowCount !== 1) {
        throw new HttpError(
          429,
          'VISITOR_TURN_QUOTA_EXCEEDED',
          'This chat session has reached its message limit.',
        );
      }

      const inserted = await client.query<{
        id: string;
        sequence_number: number;
        role: MessageRole;
        content: string;
        metadata: MessageMetadata;
        created_at: Date;
      }>(
        `INSERT INTO conversation_messages (
           business_id, conversation_id, sequence_number, role,
           author_user_id, content, metadata, idempotency_key
         )
         SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, 'user', NULL, $3, '{}'::jsonb, $4
         FROM conversation_messages
         WHERE business_id = $1 AND conversation_id = $2
         RETURNING id, sequence_number, role, content, metadata, created_at`,
        [params.businessId, params.conversationId, params.content, params.idempotencyKey],
      );

      const row = inserted.rows[0];

      if (!row) {
        throw new Error('Failed to insert visitor message.');
      }

      await client.query(
        `UPDATE conversations
         SET message_count = message_count + 1, last_message_at = $3
         WHERE business_id = $1 AND id = $2`,
        [params.businessId, params.conversationId, row.created_at],
      );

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
  } catch (error) {
    const pgError = error as { code?: unknown; constraint?: unknown };

    if (pgError.code === '23505' && pgError.constraint === 'conversation_messages_idempotency_unique') {
      throw new HttpError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'A request with the same idempotency key is already in progress or completed.',
      );
    }

    throw error;
  }
}

/**
 * Let the owning visitor cancel a handoff that is still waiting for an operator. This uses the
 * same conversation-row lock order as operator acceptance so exactly one side wins the race.
 */
export async function returnVisitorConversationToAi(params: {
  businessId: string;
  sessionId: string;
  conversationId: string;
}): Promise<VisitorConversationRecord> {
  return runInTransaction(async (client) => {
    const conversationResult = await client.query<VisitorConversationRow>(
      `SELECT id, status, created_at, last_message_at
       FROM conversations
       WHERE business_id = $1 AND id = $2 AND visitor_session_id = $3
         AND channel = 'visitor' AND deleted_at IS NULL
       FOR UPDATE`,
      [params.businessId, params.conversationId, params.sessionId],
    );
    const conversation = conversationResult.rows[0];
    if (!conversation) {
      throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }
    if (conversation.status === 'active') return mapVisitorConversationRow(conversation);
    if (conversation.status === 'closed') {
      throw new HttpError(409, 'CONVERSATION_CLOSED', 'Closed conversations cannot return to AI.');
    }
    if (conversation.status === 'human_active') {
      throw new HttpError(409, 'HANDOFF_ALREADY_ACCEPTED', 'A team member has already joined this conversation.');
    }
    if (conversation.status !== 'pending_human') {
      throw new HttpError(409, 'HANDOFF_NOT_PENDING', 'This conversation is not waiting for a team member.');
    }

    const handoffResult = await client.query<{ status: 'pending' | 'accepted' }>(
      `SELECT status
       FROM conversation_handoffs
       WHERE business_id = $1 AND conversation_id = $2 AND status IN ('pending', 'accepted')
       FOR UPDATE`,
      [params.businessId, params.conversationId],
    );
    const handoff = handoffResult.rows[0];
    if (!handoff) {
      throw new HttpError(409, 'HANDOFF_NOT_PENDING', 'This conversation is no longer waiting for a team member.');
    }
    if (handoff.status === 'accepted') {
      throw new HttpError(409, 'HANDOFF_ALREADY_ACCEPTED', 'A team member has already joined this conversation.');
    }

    await client.query(
      `UPDATE conversation_handoffs
       SET status = 'cancelled', resolved_at = CURRENT_TIMESTAMP
       WHERE business_id = $1 AND conversation_id = $2 AND status = 'pending'`,
      [params.businessId, params.conversationId],
    );
    const updated = await client.query<VisitorConversationRow>(
      `UPDATE conversations
       SET status = 'active', assigned_operator_user_id = NULL, handoff_reason = NULL
       WHERE business_id = $1 AND id = $2
       RETURNING id, status, created_at, last_message_at`,
      [params.businessId, params.conversationId],
    );
    const row = updated.rows[0];
    if (!row) throw new Error('Failed to return visitor conversation to AI.');
    return mapVisitorConversationRow(row);
  });
}
