import { OnusSyncError } from '../errors';
import type { PushPreferences, PushRegistrationStatus } from '../push/types';
import type {
  ActionOutcome,
  Citation,
  Conversation,
  ConversationPage,
  ConversationStatus,
  DeviceSessionInfo,
  HandoffResult,
  IdentityLinkResult,
  Message,
  MessagePage,
  MessageRole,
  RemoteUiConfig,
} from '../types';

// Hand-written response validators. Every server response is treated as untrusted input: shapes,
// formats, and enums are checked before anything reaches app code, and a mismatch becomes an
// INVALID_RESPONSE error instead of an undefined-property crash later.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
export const ACCESS_TOKEN_PATTERN = /^oma_[A-Za-z0-9_-]{43}$/;
export const REFRESH_TOKEN_PATTERN = /^omr_[A-Za-z0-9_-]{43}$/;
const CONVERSATION_STATUSES: readonly string[] = ['active', 'pending_human', 'human_active', 'closed'];
const MESSAGE_ROLES: readonly string[] = ['user', 'assistant', 'operator', 'system'];

type Obj = Record<string, unknown>;

function fail(path: string, expectation: string): never {
  throw new OnusSyncError('INVALID_RESPONSE', `The server response was not valid (${path}: ${expectation}).`);
}

export function object(value: unknown, path: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'expected an object');
  return value as Obj;
}

function array(value: unknown, path: string, maxLength = 1000): unknown[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  if (value.length > maxLength) fail(path, 'array too long');
  return value;
}

function string(value: unknown, path: string, maxLength = 20_000): string {
  if (typeof value !== 'string' || value.length > maxLength) fail(path, 'expected a string');
  return value;
}

function nonEmpty(value: unknown, path: string, maxLength = 20_000): string {
  const result = string(value, path, maxLength);
  if (result.length === 0) fail(path, 'expected a non-empty string');
  return result;
}

function matching(value: unknown, path: string, pattern: RegExp): string {
  const result = string(value, path, 4096);
  if (!pattern.test(result)) fail(path, 'unexpected format');
  return result;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'expected a boolean');
  return value;
}

function integer(value: unknown, path: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) fail(path, 'expected an integer');
  return value;
}

function isoDate(value: unknown, path: string): string {
  const result = string(value, path, 64);
  if (Number.isNaN(Date.parse(result))) fail(path, 'expected an ISO date');
  return result;
}

const uuid = (value: unknown, path: string) => matching(value, path, UUID);

function oneOf<T extends string>(value: unknown, path: string, allowed: readonly string[]): T {
  if (typeof value !== 'string' || !allowed.includes(value)) fail(path, 'unexpected value');
  return value as T;
}

// ---- Installation (Mobile 05) --------------------------------------------------------------------

export interface InstallationChallenge {
  challengeId: string;
  challenge: string;
  signingMessage: string;
  integrityRequired: boolean;
}

export function parseInstallationChallenge(raw: unknown): InstallationChallenge {
  const body = object(raw, 'response');
  const signing = object(body.signing, 'signing');
  const integrity = object(body.integrity, 'integrity');

  return {
    challengeId: uuid(body.challengeId, 'challengeId'),
    challenge: matching(body.challenge, 'challenge', CHALLENGE),
    signingMessage: nonEmpty(signing.message, 'signing.message', 2048),
    integrityRequired: boolean(integrity.required, 'integrity.required'),
  };
}

export interface RegisteredDevice {
  deviceId: string;
  created: boolean;
  integrityStatus: string;
  integrityRequired: boolean;
}

export function parseInstallation(raw: unknown): RegisteredDevice {
  const device = object(object(raw, 'response').device, 'device');

  return {
    deviceId: uuid(device.deviceId, 'device.deviceId'),
    created: boolean(device.created, 'device.created'),
    integrityStatus: nonEmpty(device.integrityStatus, 'device.integrityStatus', 64),
    integrityRequired: boolean(device.integrityRequired, 'device.integrityRequired'),
  };
}

// ---- Authentication (Mobile 06) ------------------------------------------------------------------

export interface AuthChallenge {
  challengeId: string;
  challenge: string;
  signingMessage: string;
}

export function parseAuthChallenge(raw: unknown): AuthChallenge {
  const body = object(raw, 'response');

  return {
    challengeId: uuid(body.challengeId, 'challengeId'),
    challenge: matching(body.challenge, 'challenge', CHALLENGE),
    signingMessage: nonEmpty(object(body.signing, 'signing').message, 'signing.message', 2048),
  };
}

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  refreshOperationId: string;
}

export function parseSession(raw: unknown): IssuedSession {
  const session = object(object(raw, 'response').session, 'session');

  if (session.tokenType !== 'Bearer') fail('session.tokenType', 'expected Bearer');

  return {
    sessionId: uuid(session.sessionId, 'session.sessionId'),
    accessToken: matching(session.accessToken, 'session.accessToken', ACCESS_TOKEN_PATTERN),
    accessTokenExpiresAt: Date.parse(isoDate(session.accessTokenExpiresAt, 'session.accessTokenExpiresAt')),
    refreshToken: matching(session.refreshToken, 'session.refreshToken', REFRESH_TOKEN_PATTERN),
    refreshTokenExpiresAt: Date.parse(isoDate(session.refreshTokenExpiresAt, 'session.refreshTokenExpiresAt')),
    refreshOperationId: uuid(session.refreshOperationId, 'session.refreshOperationId'),
  };
}

export function parseSessionList(raw: unknown): DeviceSessionInfo[] {
  return array(object(raw, 'response').sessions, 'sessions', 100).map((item, index) => {
    const entry = object(item, `sessions[${index}]`);

    return {
      sessionId: uuid(entry.sessionId, 'sessionId'),
      current: boolean(entry.current, 'current'),
      createdAt: isoDate(entry.createdAt, 'createdAt'),
      lastUsedAt: entry.lastUsedAt === null ? null : isoDate(entry.lastUsedAt, 'lastUsedAt'),
      expiresAt: isoDate(entry.expiresAt, 'expiresAt'),
    };
  });
}

export function parseLogoutAll(raw: unknown): { revokedSessions: number } {
  return { revokedSessions: integer(object(raw, 'response').revokedSessions, 'revokedSessions') };
}

// ---- Conversations (Mobile 07) -------------------------------------------------------------------

function conversation(raw: unknown, path: string): Conversation {
  const entry = object(raw, path);

  return {
    id: uuid(entry.id, `${path}.id`),
    status: oneOf<ConversationStatus>(entry.status, `${path}.status`, CONVERSATION_STATUSES),
    messageCount: integer(entry.messageCount, `${path}.messageCount`),
    createdAt: isoDate(entry.createdAt, `${path}.createdAt`),
    lastMessageAt: entry.lastMessageAt === null ? null : isoDate(entry.lastMessageAt, `${path}.lastMessageAt`),
  };
}

export const parseConversationEnvelope = (raw: unknown): Conversation =>
  conversation(object(raw, 'response').conversation, 'conversation');

export function parseConversationPage(raw: unknown): ConversationPage {
  const body = object(raw, 'response');
  const nextCursor = body.nextCursor === null ? null : nonEmpty(body.nextCursor, 'nextCursor', 200);

  return {
    conversations: array(body.conversations, 'conversations', 100).map((item, i) => conversation(item, `conversations[${i}]`)),
    nextCursor,
  };
}

export function parseMessage(raw: unknown, path = 'message'): Message {
  const entry = object(raw, path);
  const citations: Citation[] = array(entry.citations ?? [], `${path}.citations`, 50).map((item, i) => {
    const citation = object(item, `${path}.citations[${i}]`);
    return { sourceId: nonEmpty(citation.sourceId, 'sourceId', 200), title: string(citation.title, 'title', 500) };
  });

  return {
    id: uuid(entry.id, `${path}.id`),
    sequenceNumber: integer(entry.sequenceNumber, `${path}.sequenceNumber`),
    role: oneOf<MessageRole>(entry.role, `${path}.role`, MESSAGE_ROLES),
    content: string(entry.content, `${path}.content`, 20_000),
    citations,
    createdAt: isoDate(entry.createdAt, `${path}.createdAt`),
  };
}

export function parseMessagePage(raw: unknown, expectedConversationId: string): MessagePage {
  const body = object(raw, 'response');
  const conversationId = uuid(body.conversationId, 'conversationId');

  // A response for a different conversation is never shown, whatever the cause.
  if (conversationId.toLowerCase() !== expectedConversationId.toLowerCase()) {
    fail('conversationId', 'does not match the request');
  }

  return {
    conversationId,
    messages: array(body.messages, 'messages', 200).map((item, i) => parseMessage(item, `messages[${i}]`)),
    hasMore: boolean(body.hasMore, 'hasMore'),
    nextAfterSequence: body.nextAfterSequence === null ? null : integer(body.nextAfterSequence, 'nextAfterSequence'),
  };
}

export interface ParsedSendResult {
  conversationId: string;
  mode: 'ai' | 'human';
  userMessage: Message;
  assistantMessage: Message | null;
  answer: { grounded: boolean; status: string } | null;
  actions: ActionOutcome[];
  idempotentReplay: boolean;
}

export function parseSendResult(raw: unknown, expectedConversationId: string): ParsedSendResult {
  const body = object(raw, 'response');
  const conversationId = uuid(body.conversationId, 'conversationId');

  if (conversationId.toLowerCase() !== expectedConversationId.toLowerCase()) {
    fail('conversationId', 'does not match the request');
  }

  const mode = oneOf<'ai' | 'human'>(body.mode, 'mode', ['ai', 'human']);
  const assistantMessage = body.assistantMessage === null ? null : parseMessage(body.assistantMessage, 'assistantMessage');

  if (mode === 'ai' && assistantMessage === null) fail('assistantMessage', 'missing in ai mode');

  const answer = body.answer === null ? null : object(body.answer, 'answer');

  return {
    conversationId,
    mode,
    userMessage: parseMessage(body.userMessage, 'userMessage'),
    assistantMessage,
    answer: answer ? { grounded: boolean(answer.grounded, 'answer.grounded'), status: nonEmpty(answer.status, 'answer.status', 64) } : null,
    actions: array(body.actions ?? [], 'actions', 50).map((item, i) => {
      const action = object(item, `actions[${i}]`);
      return {
        toolName: nonEmpty(action.toolName, 'toolName', 100),
        status: nonEmpty(action.status, 'status', 64),
        ...(typeof action.code === 'string' ? { code: action.code.slice(0, 100) } : {}),
        ...(typeof action.resourceType === 'string' ? { resourceType: action.resourceType.slice(0, 100) } : {}),
        ...(typeof action.bookingStatus === 'string' ? { bookingStatus: action.bookingStatus.slice(0, 100) } : {}),
      };
    }),
    idempotentReplay: boolean(body.idempotentReplay, 'idempotentReplay'),
  };
}

export function parseHandoff(raw: unknown): HandoffResult {
  const body = object(raw, 'response');
  const handoff = object(body.handoff, 'handoff');

  return {
    conversation: conversation(body.conversation, 'conversation'),
    handoff: { status: nonEmpty(handoff.status, 'handoff.status', 64), createdAt: isoDate(handoff.createdAt, 'handoff.createdAt') },
    created: boolean(body.created, 'created'),
  };
}

// ---- Identity (Mobile 08) ------------------------------------------------------------------------

export const parseIdentityStatus = (raw: unknown): { identified: boolean } => ({
  identified: boolean(object(raw, 'response').identified, 'identified'),
});

export function parseNonce(raw: unknown): { nonce: string; expiresAt: string } {
  const body = object(raw, 'response');
  return { nonce: nonEmpty(body.nonce, 'nonce', 256), expiresAt: isoDate(body.expiresAt, 'expiresAt') };
}

export function parseLinkResult(raw: unknown): IdentityLinkResult {
  const body = object(raw, 'response');

  if (body.identified !== true) fail('identified', 'expected true');

  return {
    identified: true,
    mergedWithExistingCustomer: boolean(body.mergedWithExistingCustomer, 'mergedWithExistingCustomer'),
    movedConversations: integer(body.movedConversations, 'movedConversations'),
    alreadyLinked: boolean(body.alreadyLinked, 'alreadyLinked'),
  };
}

export function parseUnlinkResult(raw: unknown): { unlinked: boolean } {
  const body = object(raw, 'response');

  if (body.identified !== false) fail('identified', 'expected false');

  return { unlinked: boolean(body.unlinked, 'unlinked') };
}

// ---- Push (Mobile 11) --------------------------------------------------------------------------

export function parsePushPreferences(raw: unknown, path = 'preferences'): PushPreferences {
  const body = path === 'preferences' && 'preferences' in object(raw, 'response') ? object((raw as Obj).preferences, path) : object(raw, path);

  return {
    handoffReplies: boolean(body.handoffReplies, 'handoffReplies'),
    handoffStatus: boolean(body.handoffStatus, 'handoffStatus'),
    conversationUpdates: boolean(body.conversationUpdates, 'conversationUpdates'),
  };
}

export function parseRegisterResult(raw: unknown): { status: 'registered' | 'rotated' | 'updated'; preferences: PushPreferences } {
  const body = object(raw, 'response');

  return {
    status: oneOf<'registered' | 'rotated' | 'updated'>(body.status, 'status', ['registered', 'rotated', 'updated']),
    preferences: parsePushPreferences(body.preferences, 'preferences'),
  };
}

export function parsePushRegistration(raw: unknown): PushRegistrationStatus {
  const body = object(raw, 'response');

  return {
    registered: boolean(body.registered, 'registered'),
    preferences: parsePushPreferences(body.preferences, 'preferences'),
    lastRegisteredAt: body.lastRegisteredAt === null ? null : isoDate(body.lastRegisteredAt, 'lastRegisteredAt'),
  };
}

// ---- Remote UI Config ----------------------------------------------------------------------------

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export function parseRemoteUiConfig(raw: unknown): RemoteUiConfig {
  const body = object(raw, 'response');
  const ui = object(body.ui, 'ui');
  const composer = object(ui.composer ?? {}, 'ui.composer');

  const logoUrl = ui.logoUrl === null || ui.logoUrl === undefined ? null : string(ui.logoUrl, 'ui.logoUrl', 500);
  const borderRadiusRaw = composer.borderRadius ?? 12;
  const borderRadius = integer(borderRadiusRaw, 'ui.composer.borderRadius', 0);

  return {
    mode: oneOf<'prebuilt' | 'customizable' | 'headless'>(ui.mode, 'ui.mode', ['prebuilt', 'customizable', 'headless']),
    theme: oneOf<'light' | 'dark'>(ui.theme, 'ui.theme', ['light', 'dark']),
    primaryColor: matching(ui.primaryColor, 'ui.primaryColor', HEX_COLOR),
    secondaryColor: matching(ui.secondaryColor, 'ui.secondaryColor', HEX_COLOR),
    logoUrl,
    headerTitle: nonEmpty(ui.headerTitle, 'ui.headerTitle', 80),
    welcomeMessage: string(ui.welcomeMessage ?? '', 'ui.welcomeMessage', 500),
    language: oneOf<'en' | 'ta'>(ui.language, 'ui.language', ['en', 'ta']),
    showHandoff: boolean(ui.showHandoff, 'ui.showHandoff'),
    suggestedQuestions: array(ui.suggestedQuestions ?? [], 'ui.suggestedQuestions', 6).map((q, i) =>
      nonEmpty(q, `ui.suggestedQuestions[${i}]`, 120),
    ),
    composer: {
      placeholder: string(composer.placeholder ?? '', 'ui.composer.placeholder', 120),
      borderRadius: Math.min(32, borderRadius),
    },
  };
}
