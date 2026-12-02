import { OnusSyncError } from '../errors.js';
import type {
  ActionOutcome,
  AssistantProfile,
  Citation,
  Conversation,
  ConversationPage,
  ConversationStatus,
  HandoffResult,
  Message,
  MessagePage,
  MessageRole,
  RemoteUiConfig,
  SendMessageResult,
  WebAppConfig,
} from '../types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WEB_PUBLIC_APP_ID_PATTERN = /^wa_[A-Za-z0-9_-]{13,61}$/;
export const WEB_ACCESS_TOKEN_PATTERN = /^owa_[A-Za-z0-9_-]{43}$/;
export const WEB_REFRESH_TOKEN_PATTERN = /^owr_[A-Za-z0-9_-]{43}$/;
const CONVERSATION_STATUSES: readonly string[] = ['active', 'pending_human', 'human_active', 'closed'];
const MESSAGE_ROLES: readonly string[] = ['user', 'assistant', 'operator', 'system'];

type Obj = Record<string, unknown>;

function fail(path: string, expectation: string): never {
  throw new OnusSyncError('INVALID_RESPONSE', `The server response was not valid (${path}: ${expectation}).`);
}

function object(value: unknown, path: string): Obj {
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

// ---- Assistant & UI Config -----------------------------------------------------------------------

export function parseAssistantProfile(raw: unknown, path = 'assistant'): AssistantProfile {
  const obj = object(raw, path);
  return {
    name: string(obj.name, `${path}.name`, 200),
    personaName: string(obj.personaName, `${path}.personaName`, 200),
    greetingMessage: string(obj.greetingMessage, `${path}.greetingMessage`, 2000),
  };
}

export function parseRemoteUiConfig(raw: unknown, path = 'ui'): RemoteUiConfig {
  const ui = object(raw, path);
  const composer = object(ui.composer, `${path}.composer`);
  const questions = array(ui.suggestedQuestions, `${path}.suggestedQuestions`, 10).map((q, i) =>
    nonEmpty(q, `${path}.suggestedQuestions[${i}]`, 120),
  );

  return {
    mode: oneOf(ui.mode, `${path}.mode`, ['prebuilt', 'customizable', 'headless']),
    theme: oneOf(ui.theme, `${path}.theme`, ['light', 'dark']),
    primaryColor: nonEmpty(ui.primaryColor, `${path}.primaryColor`, 32),
    secondaryColor: nonEmpty(ui.secondaryColor, `${path}.secondaryColor`, 32),
    logoUrl: ui.logoUrl === null ? null : string(ui.logoUrl, `${path}.logoUrl`, 2048),
    headerTitle: string(ui.headerTitle, `${path}.headerTitle`, 120),
    welcomeMessage: string(ui.welcomeMessage, `${path}.welcomeMessage`, 500),
    language: oneOf(ui.language, `${path}.language`, ['en', 'ta']),
    showHandoff: boolean(ui.showHandoff, `${path}.showHandoff`),
    suggestedQuestions: questions,
    composer: {
      placeholder: string(composer.placeholder, `${path}.composer.placeholder`, 120),
      borderRadius: integer(composer.borderRadius, `${path}.composer.borderRadius`, 0),
    },
  };
}

export function parseWebAppConfig(raw: unknown): WebAppConfig {
  const body = object(raw, 'response');
  return {
    publicAppId: matching(body.publicAppId, 'publicAppId', WEB_PUBLIC_APP_ID_PATTERN),
    assistant: parseAssistantProfile(body.assistant),
    ui: parseRemoteUiConfig(body.ui),
  };
}

// ---- Sessions ------------------------------------------------------------------------------------

export interface RefreshedWebSession {
  sessionId: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  refreshOperationId: string;
}

export interface IssuedWebSession extends RefreshedWebSession {
  assistant: AssistantProfile;
  ui: RemoteUiConfig;
}

function parseTokenFields(body: Obj): RefreshedWebSession {
  if (body.tokenType !== 'Bearer') fail('tokenType', 'expected "Bearer"');
  return {
    sessionId: uuid(body.sessionId, 'sessionId'),
    accessToken: matching(body.accessToken, 'accessToken', WEB_ACCESS_TOKEN_PATTERN),
    accessTokenExpiresAt: Date.parse(isoDate(body.accessTokenExpiresAt, 'accessTokenExpiresAt')),
    refreshToken: matching(body.refreshToken, 'refreshToken', WEB_REFRESH_TOKEN_PATTERN),
    refreshTokenExpiresAt: Date.parse(isoDate(body.refreshTokenExpiresAt, 'refreshTokenExpiresAt')),
    refreshOperationId: uuid(body.refreshOperationId, 'refreshOperationId'),
  };
}

export function parseIssuedWebSession(raw: unknown): IssuedWebSession {
  const body = object(raw, 'response');
  return {
    ...parseTokenFields(body),
    assistant: parseAssistantProfile(body.assistant),
    ui: parseRemoteUiConfig(body.ui),
  };
}

export function parseRefreshedWebSession(raw: unknown): RefreshedWebSession {
  const body = object(raw, 'response');
  return parseTokenFields(body);
}

export function parseLogoutResponse(raw: unknown): boolean {
  const body = object(raw, 'response');
  return boolean(body.revoked, 'revoked');
}

// ---- Conversations & Messages --------------------------------------------------------------------

function parseConversation(raw: unknown, path: string): Conversation {
  const c = object(raw, path);
  return {
    id: uuid(c.id, `${path}.id`),
    status: oneOf<ConversationStatus>(c.status, `${path}.status`, CONVERSATION_STATUSES),
    messageCount: integer(c.messageCount, `${path}.messageCount`),
    createdAt: isoDate(c.createdAt, `${path}.createdAt`),
    lastMessageAt: c.lastMessageAt === null ? null : isoDate(c.lastMessageAt, `${path}.lastMessageAt`),
  };
}

function parseCitation(raw: unknown, path: string): Citation {
  const c = object(raw, path);
  return {
    sourceId: nonEmpty(c.sourceId, `${path}.sourceId`, 256),
    title: string(c.title, `${path}.title`, 500),
  };
}

function parseMessage(raw: unknown, path: string): Message {
  const m = object(raw, path);
  const citations = array(m.citations ?? [], `${path}.citations`, 50).map((c, i) =>
    parseCitation(c, `${path}.citations[${i}]`),
  );

  return {
    id: uuid(m.id, `${path}.id`),
    sequenceNumber: integer(m.sequenceNumber, `${path}.sequenceNumber`, 1),
    role: oneOf<MessageRole>(m.role, `${path}.role`, MESSAGE_ROLES),
    content: string(m.content, `${path}.content`, 50_000),
    citations,
    createdAt: isoDate(m.createdAt, `${path}.createdAt`),
  };
}

function parseAction(raw: unknown, path: string): ActionOutcome {
  const a = object(raw, path);
  return {
    toolName: nonEmpty(a.toolName, `${path}.toolName`, 128),
    status: nonEmpty(a.status, `${path}.status`, 64),
    ...(typeof a.code === 'string' ? { code: a.code } : {}),
    ...(typeof a.resourceType === 'string' ? { resourceType: a.resourceType } : {}),
    ...(typeof a.bookingStatus === 'string' ? { bookingStatus: a.bookingStatus } : {}),
  };
}

export function parseConversationEnvelope(raw: unknown): Conversation {
  const body = object(raw, 'response');
  return parseConversation(body.conversation, 'conversation');
}

export function parseCreatedConversation(raw: unknown): { conversation: Conversation; idempotentReplay: boolean } {
  const body = object(raw, 'response');
  return {
    conversation: parseConversation(body.conversation, 'conversation'),
    idempotentReplay: boolean(body.idempotentReplay, 'idempotentReplay'),
  };
}

export function parseConversationPage(raw: unknown): ConversationPage {
  const body = object(raw, 'response');
  const conversations = array(body.conversations, 'conversations', 100).map((c, i) =>
    parseConversation(c, `conversations[${i}]`),
  );
  return {
    conversations,
    nextCursor: body.nextCursor === null ? null : nonEmpty(body.nextCursor, 'nextCursor', 512),
  };
}

export function parseMessagePage(raw: unknown): MessagePage {
  const body = object(raw, 'response');
  const messages = array(body.messages, 'messages', 200).map((m, i) => parseMessage(m, `messages[${i}]`));
  return {
    conversationId: uuid(body.conversationId, 'conversationId'),
    messages,
    hasMore: boolean(body.hasMore, 'hasMore'),
    nextAfterSequence: body.nextAfterSequence === null ? null : integer(body.nextAfterSequence, 'nextAfterSequence', 1),
  };
}

export function parseSendMessageResult(raw: unknown, idempotencyKey: string): SendMessageResult {
  const body = object(raw, 'response');
  const mode = oneOf<'ai' | 'human'>(body.mode, 'mode', ['ai', 'human']);
  const actions = array(body.actions ?? [], 'actions', 50).map((a, i) => parseAction(a, `actions[${i}]`));

  let answer: { grounded: boolean; status: string } | null = null;
  if (body.answer !== null && body.answer !== undefined) {
    const a = object(body.answer, 'answer');
    answer = { grounded: boolean(a.grounded, 'answer.grounded'), status: nonEmpty(a.status, 'answer.status', 64) };
  }

  return {
    conversationId: uuid(body.conversationId, 'conversationId'),
    mode,
    userMessage: parseMessage(body.userMessage, 'userMessage'),
    assistantMessage: body.assistantMessage === null ? null : parseMessage(body.assistantMessage, 'assistantMessage'),
    answer,
    actions,
    idempotentReplay: boolean(body.idempotentReplay, 'idempotentReplay'),
    idempotencyKey,
  };
}

export function parseHandoffResult(raw: unknown): HandoffResult {
  const body = object(raw, 'response');
  const handoff = object(body.handoff, 'handoff');
  return {
    conversation: parseConversation(body.conversation, 'conversation'),
    handoff: {
      status: nonEmpty(handoff.status, 'handoff.status', 64),
      createdAt: isoDate(handoff.createdAt, 'handoff.createdAt'),
    },
    created: boolean(body.created, 'created'),
  };
}
