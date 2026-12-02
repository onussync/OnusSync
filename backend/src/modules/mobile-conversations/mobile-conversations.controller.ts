import type { Request, Response } from 'express';
import { requireSessionContext } from '../mobile-auth/mobile-auth.middleware.js';
import { serializeVisitorMessage, toVisitorActions } from '../widget/widget.service.js';
import {
  getConversation,
  getConversationMessages,
  listConversations,
  requestHandoff,
  returnToAi,
  sendMessage,
  startConversation,
} from './mobile-conversations.service.js';
import type { MobileConversationRecord } from './mobile-conversations.types.js';
import {
  validateConversationId,
  validateCreateConversationBody,
  validateConversationCreateIdempotencyKey,
  validateHandoffInput,
  validateListConversationsQuery,
  validateMessageInput,
  validateMessagesQuery,
} from './mobile-conversations.validation.js';

// Only fields the SDK needs are returned. Model, prompt version, token usage, tool results,
// internal request IDs, and ownership identifiers stay server-side.
function serializeConversation(conversation: MobileConversationRecord) {
  return {
    id: conversation.id,
    status: conversation.status,
    messageCount: conversation.messageCount,
    createdAt: conversation.createdAt.toISOString(),
    lastMessageAt: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
  };
}

const requestIdOf = (req: Request): string | null => req.requestId ?? null;

export async function handleCreateConversation(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  validateCreateConversationBody(req.body);
  const idempotencyKey = validateConversationCreateIdempotencyKey(req.header('idempotency-key'));
  const result = await startConversation(session, requestIdOf(req), idempotencyKey);

  res.status(result.created ? 201 : 200).json({
    conversation: serializeConversation(result.conversation),
    idempotentReplay: !result.created,
  });
}

export async function handleListConversations(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const query = validateListConversationsQuery(req.query as Record<string, unknown>);
  const result = await listConversations(session, query);

  res.status(200).json({
    conversations: result.conversations.map(serializeConversation),
    nextCursor: result.nextCursor,
  });
}

export async function handleGetConversation(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const conversation = await getConversation(session, conversationId, requestIdOf(req));

  res.status(200).json({ conversation: serializeConversation(conversation) });
}

export async function handleListMessages(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const query = validateMessagesQuery(req.query as Record<string, unknown>);
  const result = await getConversationMessages(session, conversationId, query, requestIdOf(req));
  const last = result.messages.at(-1);

  res.status(200).json({
    conversationId,
    messages: result.messages.map(serializeVisitorMessage),
    hasMore: result.hasMore,
    nextAfterSequence: result.hasMore && last ? last.sequenceNumber : null,
  });
}

export async function handleSendMessage(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const input = validateMessageInput(req.body, req.header('idempotency-key'));
  const outcome = await sendMessage(session, conversationId, input, requestIdOf(req));

  if (outcome.mode === 'human') {
    res.status(outcome.created ? 201 : 200).json({
      conversationId,
      mode: 'human',
      userMessage: serializeVisitorMessage(outcome.message),
      assistantMessage: null,
      answer: null,
      actions: [],
      idempotentReplay: !outcome.created,
    });
    return;
  }

  const { turn } = outcome;
  res.status(turn.created ? 201 : 200).json({
    conversationId: turn.conversationId,
    mode: 'ai',
    userMessage: serializeVisitorMessage(turn.userMessage),
    assistantMessage: serializeVisitorMessage(turn.assistantMessage),
    answer: { grounded: turn.ai.grounded, status: turn.ai.status },
    actions: toVisitorActions(turn.toolExecutions),
    idempotentReplay: !turn.created,
  });
}

export async function handleRequestHandoff(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const { reason } = validateHandoffInput(req.body);
  const result = await requestHandoff(session, conversationId, reason, requestIdOf(req));

  res.status(result.created ? 201 : 200).json({
    conversation: serializeConversation(result.conversation),
    handoff: { status: result.handoff.status, createdAt: result.handoff.createdAt.toISOString() },
    created: result.created,
  });
}

export async function handleReturnToAi(req: Request, res: Response): Promise<void> {
  const session = requireSessionContext(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const conversation = await returnToAi(session, conversationId);

  res.status(200).json({ conversation: serializeConversation(conversation) });
}
