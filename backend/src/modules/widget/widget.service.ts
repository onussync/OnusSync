import { env } from '../../config/env.js';
import type { AuthContext, TenantContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { generateOpaqueToken, hashToken } from '../../utils/tokens.js';
import {
  createConversationHandoff,
  findActiveConversationForTenant,
  findTurnByIdempotencyKey,
} from '../conversations/conversations.repository.js';
import { runConversationTurn } from '../conversations/conversations.service.js';
import type {
  ConversationTurnResult,
  CreateTurnInput,
  MessageMetadata,
} from '../conversations/conversations.types.js';
import type { ToolProposalExecutionResult } from '../conversations/tool-proposal-executor.js';
import {
  appendVisitorHandoffMessage,
  consumeVisitorTurnQuota,
  createVisitorConversation,
  createVisitorSession,
  createWidgetInstallationForTenant,
  findVisitorOwnedConversation,
  findWidgetInstallationForTenant,
  listVisitorMessages,
  listWidgetInstallationsForTenant,
  returnVisitorConversationToAi,
  updateWidgetInstallationForTenant,
  type VisitorConversationRecord,
  type VisitorMessageRecord,
} from './widget.repository.js';
import type {
  CreateWidgetInstallationInput,
  UpdateWidgetInstallationInput,
  VisitorContext,
  VisitorMessagesQuery,
  VisitorSessionBootstrap,
  WidgetInstallation,
} from './widget.types.js';

const MAX_VISITOR_CITATIONS = 10;

// ---------------------------------------------------------------------------------------------
// Staff installation configuration
// ---------------------------------------------------------------------------------------------

export function getTenantWidgetInstallations(tenant: TenantContext): Promise<WidgetInstallation[]> {
  return listWidgetInstallationsForTenant(tenant.businessId);
}

export async function getTenantWidgetInstallation(
  tenant: TenantContext,
  installationId: string,
): Promise<WidgetInstallation> {
  const installation = await findWidgetInstallationForTenant(tenant.businessId, installationId);

  if (!installation) {
    throw new HttpError(404, 'WIDGET_INSTALLATION_NOT_FOUND', 'Widget installation not found.');
  }

  return installation;
}

export function createTenantWidgetInstallation(
  tenant: TenantContext,
  auth: AuthContext,
  input: CreateWidgetInstallationInput,
): Promise<WidgetInstallation> {
  return createWidgetInstallationForTenant(tenant.businessId, auth.user.id, input);
}

export async function updateTenantWidgetInstallation(
  tenant: TenantContext,
  installationId: string,
  input: UpdateWidgetInstallationInput,
): Promise<WidgetInstallation> {
  const installation = await updateWidgetInstallationForTenant(tenant.businessId, installationId, input);

  if (!installation) {
    throw new HttpError(404, 'WIDGET_INSTALLATION_NOT_FOUND', 'Widget installation not found.');
  }

  return installation;
}

// ---------------------------------------------------------------------------------------------
// Public visitor API
// ---------------------------------------------------------------------------------------------

/**
 * Exchange a public installation ID (plus the browser origin) for a short-lived visitor token.
 * The raw token is returned once; only its SHA-256 hash is stored.
 */
export async function bootstrapVisitorSession(
  installationId: string,
  origin: string,
): Promise<VisitorSessionBootstrap> {
  const token = generateOpaqueToken();
  const session = await createVisitorSession({
    installationId,
    origin,
    tokenHash: hashToken(token),
    ttlSeconds: env.widgetSessionTtlSeconds,
    maxSessionsPerHour: env.widgetSessionsPerInstallationPerHour,
  });

  return {
    token,
    expiresAt: session.expiresAt,
    installationId,
    assistant: session.assistant,
    businessHours: session.businessHours,
    template: session.template,
    limits: {
      maxConversations: env.widgetSessionMaxConversations,
      maxTurns: env.widgetSessionMaxTurns,
    },
  };
}

export function startVisitorConversation(visitor: VisitorContext): Promise<VisitorConversationRecord> {
  return createVisitorConversation({
    businessId: visitor.businessId,
    sessionId: visitor.sessionId,
    installationId: visitor.installationId,
    maxConversations: env.widgetSessionMaxConversations,
  });
}

export async function getVisitorConversation(
  visitor: VisitorContext,
  conversationId: string,
): Promise<VisitorConversationRecord> {
  const conversation = await findVisitorOwnedConversation(
    visitor.businessId,
    visitor.sessionId,
    conversationId,
  );

  if (!conversation) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  return conversation;
}

export async function getVisitorConversationMessages(
  visitor: VisitorContext,
  conversationId: string,
  query: VisitorMessagesQuery,
): Promise<{ messages: VisitorMessageRecord[]; hasMore: boolean }> {
  await getVisitorConversation(visitor, conversationId);
  return listVisitorMessages(visitor.businessId, conversationId, query);
}

/**
 * Visitor AI turn. Ownership is verified first; an idempotent replay does not consume quota;
 * the shared turn core then applies the visitor policy (public knowledge only, no tools).
 */
export async function executeVisitorTurn(
  visitor: VisitorContext,
  conversationId: string,
  input: CreateTurnInput,
  requestId?: string,
): Promise<ConversationTurnResult> {
  await getVisitorConversation(visitor, conversationId);

  const conversation = await findActiveConversationForTenant(visitor.businessId, conversationId);

  if (!conversation || conversation.channel !== 'visitor') {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  if (conversation.status !== 'active') {
    throw new HttpError(
      409,
      'CONVERSATION_NOT_ACTIVE',
      'AI replies are paused for this conversation.',
    );
  }

  const replay =
    input.idempotencyKey !== null
      ? await findTurnByIdempotencyKey(visitor.businessId, conversation.id, input.idempotencyKey, input.content)
      : null;

  if (!replay) {
    const allowed = await consumeVisitorTurnQuota(
      visitor.businessId,
      visitor.sessionId,
      env.widgetSessionMaxTurns,
    );

    if (!allowed) {
      throw new HttpError(
        429,
        'VISITOR_TURN_QUOTA_EXCEEDED',
        'This chat session has reached its message limit.',
      );
    }
  }

  return runConversationTurn({
    businessId: visitor.businessId,
    conversation,
    actor: { type: 'visitor', sessionId: visitor.sessionId },
    input,
    ...(requestId !== undefined ? { requestId } : {}),
  });
}

/**
 * Visitor-initiated human handoff (Step 12.01b). Reuses the staff handoff transaction with
 * `requested_by_actor_type = 'visitor'` and no user ID. Idempotent: while a handoff is open the
 * existing one is returned. A closed conversation is refused (409 CONVERSATION_CLOSED).
 */
export async function requestVisitorHandoff(
  visitor: VisitorContext,
  conversationId: string,
  reason: string,
): Promise<{
  conversation: VisitorConversationRecord;
  handoff: { status: string; createdAt: Date };
  created: boolean;
}> {
  await getVisitorConversation(visitor, conversationId);
  const conversation = await findActiveConversationForTenant(visitor.businessId, conversationId);

  if (!conversation || conversation.channel !== 'visitor') {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  const { handoff, created } = await createConversationHandoff({
    businessId: visitor.businessId,
    locationId: conversation.locationId,
    conversationId,
    requestedByActorType: 'visitor',
    requestedByUserId: null,
    reason,
  });

  return {
    conversation: await getVisitorConversation(visitor, conversationId),
    handoff: { status: handoff.status, createdAt: handoff.createdAt },
    created,
  };
}

/** Return a visitor-owned conversation to AI only while its handoff is still pending. */
export function returnVisitorHandoffToAi(
  visitor: VisitorContext,
  conversationId: string,
): Promise<VisitorConversationRecord> {
  return returnVisitorConversationToAi({
    businessId: visitor.businessId,
    sessionId: visitor.sessionId,
    conversationId,
  });
}

/** Plain visitor message during a handoff; see `appendVisitorHandoffMessage`. */
export function postVisitorHandoffMessage(
  visitor: VisitorContext,
  conversationId: string,
  input: { content: string; idempotencyKey: string },
): Promise<{ message: VisitorMessageRecord; created: boolean }> {
  return appendVisitorHandoffMessage({
    businessId: visitor.businessId,
    sessionId: visitor.sessionId,
    conversationId,
    content: input.content,
    idempotencyKey: input.idempotencyKey,
    maxTurns: env.widgetSessionMaxTurns,
  });
}

// ---------------------------------------------------------------------------------------------
// Visitor-safe projections
// ---------------------------------------------------------------------------------------------

export interface VisitorCitation {
  sourceId: string;
  title: string;
}

/**
 * Parse stored citations defensively and keep only the source ID and title (no chunk IDs,
 * scores, or internal metadata). Malformed metadata yields no citations rather than an error.
 */
export function toVisitorCitations(metadata: MessageMetadata): VisitorCitation[] {
  const raw = metadata.citationsJson;

  if (typeof raw !== 'string') {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const citations: VisitorCitation[] = [];
  const seen = new Set<string>();

  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }

    const { sourceId, title } = item as { sourceId?: unknown; title?: unknown };

    if (typeof sourceId !== 'string' || typeof title !== 'string' || seen.has(sourceId)) {
      continue;
    }

    seen.add(sourceId);
    citations.push({ sourceId, title });

    if (citations.length >= MAX_VISITOR_CITATIONS) {
      break;
    }
  }

  return citations;
}

export function serializeVisitorMessage(message: VisitorMessageRecord) {
  return {
    id: message.id,
    sequenceNumber: message.sequenceNumber,
    role: message.role,
    content: message.content,
    citations: message.role === 'assistant' ? toVisitorCitations(message.metadata) : [],
    createdAt: message.createdAt.toISOString(),
  };
}

/**
 * Action outcomes a visitor may see: what was attempted and its state, plus a stable error code
 * (for example CONSENT_REQUIRED) so the widget can ask for consent. Internal resource IDs and
 * free-text server messages are not returned.
 */
export function toVisitorActions(executions: ToolProposalExecutionResult[]) {
  return executions.map((item) => ({
    toolName: item.toolName,
    status: item.status,
    ...(item.code !== undefined ? { code: item.code } : {}),
    ...(item.resourceType !== undefined ? { resourceType: item.resourceType } : {}),
    ...(item.bookingStatus !== undefined ? { bookingStatus: item.bookingStatus } : {}),
  }));
}

export function serializeVisitorConversation(conversation: VisitorConversationRecord) {
  return {
    id: conversation.id,
    status: conversation.status,
    createdAt: conversation.createdAt.toISOString(),
    lastMessageAt: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
  };
}
