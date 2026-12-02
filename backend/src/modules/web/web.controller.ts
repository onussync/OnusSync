import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import type { WebSessionContext } from '../../types/express.js';
import { serializeVisitorMessage, toVisitorActions } from '../widget/widget.service.js';
import { requireWebOrigin } from './web.middleware.js';
import {
  createWebSession,
  getWebConfig,
  getWebConversation,
  getWebConversationMessages,
  listWebConversations,
  logoutWebSession,
  refreshWebSession,
  requestWebHandoff,
  returnWebHandoffToAi,
  sendWebMessage,
  startWebConversation,
} from './web.service.js';
import type { WebConversationRecord } from './web.types.js';
import {
  validateConversationCreateIdempotencyKey,
  validateConversationId,
  validateCreateConversationBody,
  validateCreateWebSessionInput,
  validateHandoffInput,
  validateListConversationsQuery,
  validateMessageInput,
  validateMessagesQuery,
  validateRefreshOperationId,
  validateRefreshWebSessionInput,
  validateWebPublicAppId,
} from './web.validation.js';

function requireSession(req: Request): WebSessionContext {
  if (!req.webSession) {
    throw new HttpError(401, 'WEB_SESSION_REQUIRED', 'A Web SDK session token is required.');
  }
  return req.webSession;
}

function serializeConversation(conversation: WebConversationRecord) {
  return {
    id: conversation.id,
    status: conversation.status,
    messageCount: conversation.messageCount,
    createdAt: conversation.createdAt.toISOString(),
    lastMessageAt: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
  };
}

const requestIdOf = (req: Request): string | null => req.requestId ?? null;

export async function handleGetWebConfig(req: Request, res: Response): Promise<void> {
  const origin = requireWebOrigin(req);
  const publicAppId = validateWebPublicAppId(req.query.publicAppId);
  const config = await getWebConfig(publicAppId, origin, requestIdOf(req));
  res.status(200).json(config);
}

export async function handleCreateWebSession(req: Request, res: Response): Promise<void> {
  const origin = requireWebOrigin(req);
  const { publicAppId } = validateCreateWebSessionInput(req.body);
  const session = await createWebSession(publicAppId, origin, requestIdOf(req));

  res.status(201).json({
    sessionId: session.sessionId,
    tokenType: session.tokenType,
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
    refreshToken: session.refreshToken,
    refreshTokenExpiresAt: session.refreshTokenExpiresAt.toISOString(),
    refreshOperationId: session.refreshOperationId,
    assistant: session.assistant,
    ui: session.ui,
  });
}

export async function handleRefreshWebSession(req: Request, res: Response): Promise<void> {
  const origin = requireWebOrigin(req);
  const input = validateRefreshWebSessionInput(req.body);
  const refreshOperationId = validateRefreshOperationId(req.header('x-refresh-operation-id'));
  const session = await refreshWebSession(input, origin, refreshOperationId, requestIdOf(req));

  res.status(200).json({
    sessionId: session.sessionId,
    tokenType: session.tokenType,
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
    refreshToken: session.refreshToken,
    refreshTokenExpiresAt: session.refreshTokenExpiresAt.toISOString(),
    refreshOperationId: session.refreshOperationId,
  });
}

export async function handleLogoutWebSession(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  await logoutWebSession(session, requestIdOf(req));
  res.status(200).json({ revoked: true });
}

export async function handleCreateWebConversation(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  validateCreateConversationBody(req.body);
  const idempotencyKey = validateConversationCreateIdempotencyKey(req.header('idempotency-key'));
  const result = await startWebConversation(session, requestIdOf(req), idempotencyKey);

  res.status(result.created ? 201 : 200).json({
    conversation: serializeConversation(result.conversation),
    idempotentReplay: !result.created,
  });
}

export async function handleListWebConversations(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  const query = validateListConversationsQuery(req.query as Record<string, unknown>);
  const result = await listWebConversations(session, query);

  res.status(200).json({
    conversations: result.conversations.map(serializeConversation),
    nextCursor: result.nextCursor,
  });
}

export async function handleGetWebConversation(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const conversation = await getWebConversation(session, conversationId, requestIdOf(req));
  res.status(200).json({ conversation: serializeConversation(conversation) });
}

export async function handleListWebMessages(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const query = validateMessagesQuery(req.query as Record<string, unknown>);
  const result = await getWebConversationMessages(session, conversationId, query, requestIdOf(req));
  const last = result.messages.at(-1);

  res.status(200).json({
    conversationId,
    messages: result.messages.map(serializeVisitorMessage),
    hasMore: result.hasMore,
    nextAfterSequence: result.hasMore && last ? last.sequenceNumber : null,
  });
}

export async function handleSendWebMessage(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const input = validateMessageInput(req.body, req.header('idempotency-key'));
  const outcome = await sendWebMessage(session, conversationId, input, requestIdOf(req));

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
    answer: {
      grounded: turn.ai.grounded,
      status: turn.ai.status,
    },
    actions: toVisitorActions(turn.toolExecutions),
    idempotentReplay: !turn.created,
  });
}

export async function handleRequestWebHandoff(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const { reason } = validateHandoffInput(req.body);
  const result = await requestWebHandoff(session, conversationId, reason, requestIdOf(req));

  res.status(result.created ? 201 : 200).json({
    conversation: serializeConversation(result.conversation),
    handoff: {
      status: result.handoff.status,
      createdAt: result.handoff.createdAt.toISOString(),
    },
    created: result.created,
  });
}

export async function handleReturnWebToAi(req: Request, res: Response): Promise<void> {
  const session = requireSession(req);
  const conversationId = validateConversationId(req.params.conversationId);
  const conversation = await returnWebHandoffToAi(session, conversationId, requestIdOf(req));
  res.status(200).json({ conversation: serializeConversation(conversation) });
}
