import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { logSecurityEvent } from '../../middlewares/error-handler.js';
import type { WebSessionContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import {
  createConversationHandoff,
  findActiveConversationForTenant,
  findTurnByIdempotencyKey,
} from '../conversations/conversations.repository.js';
import { runConversationTurn } from '../conversations/conversations.service.js';
import type { ConversationTurnResult, CreateTurnInput } from '../conversations/conversations.types.js';
import { tenantSuspendedError } from '../entitlements/entitlements.policy.js';
import { normalizeStoredConfig, resolveMobileUiConfig } from '../mobile-apps/mobile-apps.validation.js';
import { getMobileUiPlatformDefaults } from '../platform-admin/settings.service.js';
import { hashToken } from '../../utils/tokens.js';
import type { VisitorMessageRecord } from '../widget/widget.repository.js';
import { deriveWebRefreshReplayKey, generateWebTokenPair } from './web.crypto.js';
import {
  appendWebHandoffMessage,
  createWebConversation,
  createWebSessionRecord,
  findOwnedWebConversation,
  findWebAppByPublicId,
  listOwnedWebConversations,
  listWebMessages,
  returnWebConversationToAi,
  revokeWebSessionFamily,
  rotateWebRefreshToken,
} from './web.repository.js';
import type {
  IssuedWebSession,
  ListWebConversationsQuery,
  RefreshedWebSession,
  ResolvedWebApp,
  WebConfigResponse,
  WebConversationList,
  WebConversationRecord,
  WebScope,
} from './web.types.js';

const originDenied = () => new HttpError(403, 'WEB_ORIGIN_DENIED', 'This website is not allowed to use the Web SDK.');
const appDisabled = () => new HttpError(403, 'WEB_APP_DISABLED', 'This Web SDK application is disabled.');
const refreshTokenInvalid = () => new HttpError(401, 'WEB_REFRESH_TOKEN_INVALID', 'The refresh token is not valid.');
const messageLimitError = () =>
  new HttpError(429, 'CONVERSATION_MESSAGE_LIMIT_REACHED', 'This conversation has reached its message limit.');

export function scopeOf(session: WebSessionContext): WebScope {
  return {
    businessId: session.businessId,
    webAppId: session.webAppId,
    webEndUserId: session.webEndUserId,
  };
}

async function requireUsableWebApp(publicAppId: string, origin: string, requestId: string | null): Promise<ResolvedWebApp> {
  const app = await findWebAppByPublicId(publicAppId);
  if (!app) {
    throw new HttpError(404, 'WEB_APP_NOT_FOUND', 'Web SDK application not found.');
  }
  if (!app.businessActive) {
    throw tenantSuspendedError();
  }
  if (app.status !== 'active') {
    throw appDisabled();
  }
  if (!app.allowedOrigins.includes(origin)) {
    logSecurityEvent({
      eventType: 'web.origin_denied',
      severity: 'warning',
      businessId: app.businessId,
      requestId,
      metadata: { errorCode: 'WEB_ORIGIN_DENIED' },
    });
    throw originDenied();
  }
  return app;
}

export async function getWebConfig(publicAppId: string, origin: string, requestId: string | null): Promise<WebConfigResponse> {
  const app = await requireUsableWebApp(publicAppId, origin, requestId);
  const platformDefaults = await getMobileUiPlatformDefaults();
  const storedConfig = normalizeStoredConfig(app.config);
  const ui = resolveMobileUiConfig(platformDefaults, storedConfig.ui);

  return {
    publicAppId: app.publicAppId,
    assistant: app.assistant,
    ui,
  };
}

export async function createWebSession(
  publicAppId: string,
  origin: string,
  requestId: string | null,
): Promise<IssuedWebSession> {
  const app = await requireUsableWebApp(publicAppId, origin, requestId);
  const platformDefaults = await getMobileUiPlatformDefaults();
  const storedConfig = normalizeStoredConfig(app.config);
  const ui = resolveMobileUiConfig(platformDefaults, storedConfig.ui);

  const tokens = generateWebTokenPair();
  const session = await createWebSessionRecord({
    app,
    origin,
    accessTokenHash: tokens.accessTokenHash,
    refreshTokenHash: tokens.refreshTokenHash,
    accessTtlSeconds: env.mobileAccessTokenTtlSeconds,
    refreshTtlSeconds: env.mobileRefreshTokenTtlSeconds,
    hourlyAppCap: env.widgetSessionsPerInstallationPerHour,
  });

  if (!session) {
    throw new HttpError(429, 'RATE_LIMIT_EXCEEDED', 'Too many requests. Please retry later.', { 'Retry-After': '300' });
  }

  logSecurityEvent({
    eventType: 'web.session_created',
    severity: 'info',
    businessId: app.businessId,
    requestId,
    metadata: {},
  });

  return {
    sessionId: session.sessionId,
    tokenType: 'Bearer',
    accessToken: tokens.accessToken,
    accessTokenExpiresAt: session.accessExpiresAt,
    refreshToken: tokens.refreshToken,
    refreshTokenExpiresAt: session.refreshExpiresAt,
    refreshOperationId: session.refreshOperationId,
    assistant: app.assistant,
    ui,
  };
}

export async function refreshWebSession(
  input: { publicAppId: string; refreshToken: string },
  origin: string,
  refreshOperationId: string | null,
  requestId: string | null,
): Promise<RefreshedWebSession> {
  const tokens = generateWebTokenPair();
  const nextOperationId = randomUUID();
  const result = await rotateWebRefreshToken({
    publicAppId: input.publicAppId,
    origin,
    refreshTokenHash: hashToken(input.refreshToken),
    refreshOperationId,
    newAccessTokenHash: tokens.accessTokenHash,
    newRefreshTokenHash: tokens.refreshTokenHash,
    newRefreshOperationId: nextOperationId,
    newAccessToken: tokens.accessToken,
    newRefreshToken: tokens.refreshToken,
    accessTtlSeconds: env.mobileAccessTokenTtlSeconds,
    replayEncryptionKey: deriveWebRefreshReplayKey(env.aiInternalAuthSecret),
  });

  switch (result.kind) {
    case 'rotated':
      logSecurityEvent({
        eventType: 'web.session_refreshed',
        severity: 'info',
        businessId: result.businessId,
        requestId,
        metadata: {},
      });
      return {
        sessionId: result.sessionId,
        tokenType: 'Bearer',
        accessToken: tokens.accessToken,
        accessTokenExpiresAt: result.accessExpiresAt,
        refreshToken: tokens.refreshToken,
        refreshTokenExpiresAt: result.refreshExpiresAt,
        refreshOperationId: result.refreshOperationId,
      };
    case 'replayed':
      logSecurityEvent({
        eventType: 'web.session_refreshed',
        severity: 'info',
        businessId: result.businessId,
        requestId,
        metadata: { replayed: true },
      });
      return {
        sessionId: result.session.sessionId,
        tokenType: result.session.tokenType,
        accessToken: result.session.accessToken,
        accessTokenExpiresAt: new Date(result.session.accessTokenExpiresAt),
        refreshToken: result.session.refreshToken,
        refreshTokenExpiresAt: new Date(result.session.refreshTokenExpiresAt),
        refreshOperationId: result.session.refreshOperationId,
      };
    case 'reuse':
      logSecurityEvent({
        eventType: 'web.refresh_reuse_detected',
        severity: 'critical',
        businessId: result.businessId,
        requestId,
        metadata: {},
      });
      throw refreshTokenInvalid();
    case 'tenant_suspended':
      throw tenantSuspendedError();
    case 'app_disabled':
      throw appDisabled();
    case 'origin_denied':
      throw originDenied();
    case 'invalid':
      throw refreshTokenInvalid();
  }
}

export async function logoutWebSession(session: WebSessionContext, requestId: string | null): Promise<void> {
  await revokeWebSessionFamily(session.sessionId, session.businessId);
  logSecurityEvent({
    eventType: 'web.session_logged_out',
    severity: 'info',
    businessId: session.businessId,
    requestId,
    metadata: {},
  });
}

// ---------------------------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------------------------

async function requireOwned(
  session: WebSessionContext,
  conversationId: string,
  requestId: string | null,
): Promise<WebConversationRecord> {
  const conversation = await findOwnedWebConversation(scopeOf(session), conversationId);
  if (!conversation) {
    logSecurityEvent({
      eventType: 'web.conversation_denied',
      severity: 'warning',
      businessId: session.businessId,
      requestId,
      metadata: { errorCode: 'CONVERSATION_NOT_FOUND' },
    });
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }
  return conversation;
}

export async function startWebConversation(
  session: WebSessionContext,
  requestId: string | null,
  idempotencyKey: string,
): Promise<{ conversation: WebConversationRecord; created: boolean }> {
  const result = await createWebConversation(
    scopeOf(session),
    {
      maxConversationsPerUser: env.mobileMaxConversationsPerUser,
      defaultRetentionDays: env.conversationRetentionDays,
    },
    idempotencyKey,
  );

  if (result.created) {
    logSecurityEvent({
      eventType: 'web.conversation_created',
      severity: 'info',
      businessId: session.businessId,
      requestId,
      metadata: {},
    });
  }
  return result;
}

export function listWebConversations(
  session: WebSessionContext,
  query: ListWebConversationsQuery,
): Promise<WebConversationList> {
  return listOwnedWebConversations(scopeOf(session), query);
}

export function getWebConversation(
  session: WebSessionContext,
  conversationId: string,
  requestId: string | null,
): Promise<WebConversationRecord> {
  return requireOwned(session, conversationId, requestId);
}

export async function getWebConversationMessages(
  session: WebSessionContext,
  conversationId: string,
  query: { afterSequence: number; limit: number },
  requestId: string | null,
): Promise<{ messages: VisitorMessageRecord[]; hasMore: boolean }> {
  await requireOwned(session, conversationId, requestId);
  return listWebMessages(session.businessId, conversationId, query);
}

export type WebMessageOutcome =
  | { mode: 'ai'; turn: ConversationTurnResult }
  | { mode: 'human'; message: VisitorMessageRecord; created: boolean };

export async function sendWebMessage(
  session: WebSessionContext,
  conversationId: string,
  input: CreateTurnInput & { idempotencyKey: string },
  requestId: string | null,
): Promise<WebMessageOutcome> {
  const owned = await requireOwned(session, conversationId, requestId);

  if (owned.status === 'pending_human' || owned.status === 'human_active') {
    const result = await appendWebHandoffMessage({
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

  const conversation = await findActiveConversationForTenant(session.businessId, conversationId);
  if (!conversation || conversation.channel !== 'web' || conversation.webEndUserId !== session.webEndUserId) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  const replay = await findTurnByIdempotencyKey(
    session.businessId,
    conversationId,
    input.idempotencyKey,
    input.content,
  );

  if (!replay && conversation.messageCount + 2 > env.mobileMaxMessagesPerConversation) {
    throw messageLimitError();
  }

  const turn = await runConversationTurn({
    businessId: session.businessId,
    conversation,
    actor: { type: 'web', endUserId: session.webEndUserId },
    input,
    ...(requestId !== null ? { requestId } : {}),
  });

  return { mode: 'ai', turn };
}

export async function requestWebHandoff(
  session: WebSessionContext,
  conversationId: string,
  reason: string,
  requestId: string | null,
): Promise<{ conversation: WebConversationRecord; handoff: { status: string; createdAt: Date }; created: boolean }> {
  await requireOwned(session, conversationId, requestId);
  const full = await findActiveConversationForTenant(session.businessId, conversationId);
  if (!full || full.channel !== 'web' || full.webEndUserId !== session.webEndUserId) {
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

  return {
    conversation: await requireOwned(session, conversationId, requestId),
    handoff: { status: handoff.status, createdAt: handoff.createdAt },
    created,
  };
}

export async function returnWebHandoffToAi(
  session: WebSessionContext,
  conversationId: string,
  requestId: string | null,
): Promise<WebConversationRecord> {
  await requireOwned(session, conversationId, requestId);
  return returnWebConversationToAi(scopeOf(session), conversationId);
}
