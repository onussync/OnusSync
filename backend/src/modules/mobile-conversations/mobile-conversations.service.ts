import { env } from '../../config/env.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import type { MobileSessionContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import {
  createConversationHandoff,
  findActiveConversationForTenant,
  findTurnByIdempotencyKey,
} from '../conversations/conversations.repository.js';
import { runConversationTurn } from '../conversations/conversations.service.js';
import type { ConversationTurnResult, CreateTurnInput } from '../conversations/conversations.types.js';
import {
  appendMobileHandoffMessage,
  createMobileConversation,
  findOwnedMobileConversation,
  listMobileMessages,
  listOwnedMobileConversations,
  returnMobileConversationToAi,
  type MobileMessageRecord,
} from './mobile-conversations.repository.js';
import type {
  ListMobileConversationsQuery,
  MobileConversationList,
  MobileConversationRecord,
  MobileScope,
} from './mobile-conversations.types.js';

/** The tenant, app and owner all come from the verified session, never from the request. */
export function scopeOf(session: MobileSessionContext): MobileScope {
  return {
    businessId: session.businessId,
    mobileAppId: session.mobileAppId,
    mobileEndUserId: session.mobileEndUserId,
  };
}

/**
 * Load a conversation owned by the session's end user. Anything else (another user's, another
 * tenant's, a playground or visitor conversation, a deleted one) is the same 404, so an ID never
 * reveals whether it exists. Probing is logged for the security monitor.
 */
async function requireOwned(
  session: MobileSessionContext,
  conversationId: string,
  requestId: string | null,
): Promise<MobileConversationRecord> {
  const conversation = await findOwnedMobileConversation(scopeOf(session), conversationId);

  if (!conversation) {
    logSecurityEvent({
      eventType: 'mobile.conversation_denied',
      severity: 'warning',
      businessId: session.businessId,
      requestId,
      metadata: { errorCode: 'CONVERSATION_NOT_FOUND' },
    });
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  return conversation;
}

export async function startConversation(
  session: MobileSessionContext,
  requestId: string | null,
  idempotencyKey: string,
): Promise<{ conversation: MobileConversationRecord; created: boolean }> {
  const result = await createMobileConversation(scopeOf(session), {
    maxConversationsPerUser: env.mobileMaxConversationsPerUser,
    defaultRetentionDays: env.conversationRetentionDays,
  }, idempotencyKey);

  if (result.created) {
    logSecurityEvent({
      eventType: 'mobile.conversation_created',
      severity: 'info',
      businessId: session.businessId,
      requestId,
      metadata: {},
    });
  }

  return result;
}

export function listConversations(
  session: MobileSessionContext,
  query: ListMobileConversationsQuery,
): Promise<MobileConversationList> {
  return listOwnedMobileConversations(scopeOf(session), query);
}

export function getConversation(
  session: MobileSessionContext,
  conversationId: string,
  requestId: string | null,
): Promise<MobileConversationRecord> {
  return requireOwned(session, conversationId, requestId);
}

export async function getConversationMessages(
  session: MobileSessionContext,
  conversationId: string,
  query: { afterSequence: number; limit: number },
  requestId: string | null,
): Promise<{ messages: MobileMessageRecord[]; hasMore: boolean }> {
  await requireOwned(session, conversationId, requestId);
  return listMobileMessages(session.businessId, conversationId, query);
}

export type MobileMessageOutcome =
  | { mode: 'ai'; turn: ConversationTurnResult }
  | { mode: 'human'; message: MobileMessageRecord; created: boolean };

const MESSAGE_LIMIT_ERROR = () =>
  new HttpError(429, 'CONVERSATION_MESSAGE_LIMIT_REACHED', 'This conversation has reached its message limit.');

/**
 * Send a user message. Active conversations run one AI turn through the shared turn core
 * (`runConversationTurn`, the same engine as the widget and playground) with the mobile customer
 * policy: public knowledge only, customer tools only, consented actions only, bookings still
 * needing staff approval. While a human handles the conversation the message is stored without an
 * AI call. The mandatory Idempotency-Key makes retries safe: a replay returns the stored result
 * without calling the AI, consuming plan quota, or counting against the conversation cap.
 */
export async function sendMessage(
  session: MobileSessionContext,
  conversationId: string,
  input: CreateTurnInput & { idempotencyKey: string },
  requestId: string | null,
): Promise<MobileMessageOutcome> {
  const owned = await requireOwned(session, conversationId, requestId);

  try {
    if (owned.status === 'pending_human' || owned.status === 'human_active') {
      const result = await appendMobileHandoffMessage({
        scope: scopeOf(session),
        conversationId,
        content: input.content,
        idempotencyKey: input.idempotencyKey,
        maxMessages: env.mobileMaxMessagesPerConversation,
      });
      return { mode: 'human', ...result };
    }

    if (owned.status === 'closed') {
      throw new HttpError(409, 'CONVERSATION_CLOSED', 'This conversation is closed.');
    }

    // Defense in depth: the shared turn core is handed the full row only after the ownership
    // check above, and only if it is genuinely this user's mobile conversation.
    const conversation = await findActiveConversationForTenant(session.businessId, conversationId);

    if (
      !conversation ||
      conversation.channel !== 'mobile' ||
      conversation.mobileEndUserId !== session.mobileEndUserId
    ) {
      throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }

    const replay = await findTurnByIdempotencyKey(
      session.businessId,
      conversationId,
      input.idempotencyKey,
      input.content,
    );

    // A replay stores nothing new, so only a genuinely new turn is held to the message cap.
    if (!replay && conversation.messageCount + 2 > env.mobileMaxMessagesPerConversation) {
      throw MESSAGE_LIMIT_ERROR();
    }

    const turn = await runConversationTurn({
      businessId: session.businessId,
      conversation,
      actor: { type: 'mobile', endUserId: session.mobileEndUserId },
      input,
      ...(requestId !== null ? { requestId } : {}),
    });

    return { mode: 'ai', turn };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      logSecurityEvent({
        eventType: 'mobile.message_rejected',
        severity: 'info',
        businessId: session.businessId,
        requestId,
        metadata: { errorCode: error.code },
      });
    }

    throw error;
  }
}

/**
 * Ask for a human. Reuses the shared handoff transaction (idempotent while a handoff is open,
 * refused on a closed conversation); the mobile end user is an end customer, so the request is
 * recorded with the customer actor type and no staff identity.
 */
export async function requestHandoff(
  session: MobileSessionContext,
  conversationId: string,
  reason: string,
  requestId: string | null,
): Promise<{ conversation: MobileConversationRecord; handoff: { status: string; createdAt: Date }; created: boolean }> {
  await requireOwned(session, conversationId, requestId);
  const full = await findActiveConversationForTenant(session.businessId, conversationId);

  if (!full || full.channel !== 'mobile' || full.mobileEndUserId !== session.mobileEndUserId) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  const { handoff, created } = await createConversationHandoff({
    businessId: session.businessId,
    locationId: full.locationId,
    conversationId,
    requestedByActorType: 'visitor',
    requestedByUserId: null,
    reason,
  });

  if (created) {
    logSecurityEvent({
      eventType: 'mobile.handoff_requested',
      severity: 'info',
      businessId: session.businessId,
      requestId,
      metadata: {},
    });
  }

  return {
    conversation: await requireOwned(session, conversationId, requestId),
    handoff: { status: handoff.status, createdAt: handoff.createdAt },
    created,
  };
}

export async function returnToAi(
  session: MobileSessionContext,
  conversationId: string,
): Promise<MobileConversationRecord> {
  return returnMobileConversationToAi(scopeOf(session), conversationId);
}
