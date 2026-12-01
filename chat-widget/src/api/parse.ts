import type {
  AssistantProfile,
  BusinessHoursInfo,
  Citation,
  ConversationInfo,
  ConversationStatus,
  MessagePage,
  SessionInfo,
  TurnResult,
  VisitorAction,
  VisitorMessage,
  WidgetTemplate,
} from './types.ts';

// Defensive parsers for API responses. Anything unexpected throws `InvalidResponseError`, which
// the client reports as a retryable failure instead of rendering half-valid data.

export class InvalidResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidResponseError';
  }
}

const STATUSES: readonly ConversationStatus[] = ['active', 'pending_human', 'human_active', 'closed'];
const ROLES: readonly VisitorMessage['role'][] = ['user', 'assistant', 'operator'];
const WIDGET_TEMPLATES: readonly WidgetTemplate[] = ['system', 'professional-dark', 'professional-light', 'minimal'];
const MAX_CITATIONS = 10;
const MAX_ACTIONS = 5;

type Json = Record<string, unknown>;

function object(value: unknown, label: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidResponseError(`${label} must be an object.`);
  }
  return value as Json;
}

function string(value: unknown, label: string, maxLength = 10_000): string {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new InvalidResponseError(`${label} must be a string.`);
  }
  return value;
}

function optionalString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : string(value, label, 200);
}

function integer(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new InvalidResponseError(`${label} must be a non-negative integer.`);
  }
  return value;
}

function citations(value: unknown): Citation[] {
  if (!Array.isArray(value)) {
    throw new InvalidResponseError('citations must be an array.');
  }
  return value.slice(0, MAX_CITATIONS).map((item, index) => {
    const record = object(item, `citations[${index}]`);
    return { sourceId: string(record.sourceId, 'sourceId', 200), title: string(record.title, 'title', 300) };
  });
}

export function parseStatus(value: unknown): ConversationStatus {
  if (typeof value !== 'string' || !STATUSES.includes(value as ConversationStatus)) {
    throw new InvalidResponseError('Unknown conversation status.');
  }
  return value as ConversationStatus;
}

export function parseMessage(value: unknown): VisitorMessage {
  const record = object(value, 'message');
  if (typeof record.role !== 'string' || !ROLES.includes(record.role as VisitorMessage['role'])) {
    throw new InvalidResponseError('Unknown message role.');
  }
  return {
    id: string(record.id, 'id', 100),
    sequenceNumber: integer(record.sequenceNumber, 'sequenceNumber'),
    role: record.role as VisitorMessage['role'],
    content: string(record.content, 'content'),
    citations: record.citations === undefined ? [] : citations(record.citations),
    createdAt: string(record.createdAt, 'createdAt', 64),
  };
}

function parseAssistant(value: unknown): AssistantProfile {
  const record = object(value, 'assistant');
  return {
    displayName: string(record.displayName, 'displayName', 200),
    description: record.description === null ? null : string(record.description, 'description', 2000),
    welcomeMessage: string(record.welcomeMessage, 'welcomeMessage', 2000),
    language: string(record.language, 'language', 32),
    tone: string(record.tone, 'tone', 32),
  };
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function parseBusinessHours(value: unknown): BusinessHoursInfo | null {
  if (value === undefined || value === null) return null;
  const record = object(value, 'businessHours');
  const timezone = record.timezone === null ? null : string(record.timezone, 'timezone', 100);
  if (record.openingHours === null) return { timezone, openingHours: null };

  const hours = object(record.openingHours, 'openingHours');
  const openingHours = Object.fromEntries(WEEKDAYS.map((day) => {
    const entry = object(hours[day], `openingHours.${day}`);
    if (entry.closed === true) return [day, { closed: true as const }];
    if (entry.closed !== false || typeof entry.open !== 'string' || !TIME_PATTERN.test(entry.open)
      || typeof entry.close !== 'string' || !TIME_PATTERN.test(entry.close) || entry.open >= entry.close) {
      throw new InvalidResponseError(`openingHours.${day} is invalid.`);
    }
    return [day, { closed: false as const, open: entry.open, close: entry.close }];
  })) as NonNullable<BusinessHoursInfo['openingHours']>;

  return { timezone, openingHours };
}

export function parseSession(value: unknown): SessionInfo {
  const record = object(value, 'response');
  const session = object(record.session, 'session');
  const limits = object(record.limits, 'limits');
  const expiresAt = string(session.expiresAt, 'expiresAt', 64);

  if (Number.isNaN(Date.parse(expiresAt))) {
    throw new InvalidResponseError('expiresAt must be a timestamp.');
  }

  return {
    token: string(session.token, 'token', 200),
    expiresAt,
    assistant: parseAssistant(record.assistant),
    businessHours: parseBusinessHours(record.businessHours),
    template: record.template === undefined
      ? 'system'
      : typeof record.template === 'string' && WIDGET_TEMPLATES.includes(record.template as WidgetTemplate)
        ? record.template as WidgetTemplate
        : (() => { throw new InvalidResponseError('Unknown widget template.'); })(),
    limits: {
      maxConversations: integer(limits.maxConversations, 'maxConversations'),
      maxTurns: integer(limits.maxTurns, 'maxTurns'),
    },
  };
}

export function parseConversation(value: unknown): ConversationInfo {
  const conversation = object(object(value, 'response').conversation, 'conversation');
  return { id: string(conversation.id, 'id', 100), status: parseStatus(conversation.status) };
}

function parseAction(value: unknown): VisitorAction {
  const record = object(value, 'action');
  const action: VisitorAction = {
    toolName: string(record.toolName, 'toolName', 100),
    status: string(record.status, 'status', 50),
  };
  const code = optionalString(record.code, 'code');
  const resourceType = optionalString(record.resourceType, 'resourceType');
  const bookingStatus = optionalString(record.bookingStatus, 'bookingStatus');
  if (code !== undefined) action.code = code;
  if (resourceType !== undefined) action.resourceType = resourceType;
  if (bookingStatus !== undefined) action.bookingStatus = bookingStatus;
  return action;
}

export function parseTurn(value: unknown): TurnResult {
  const record = object(value, 'response');
  const answer = object(record.answer, 'answer');
  const actions = record.actions === undefined ? [] : record.actions;

  if (!Array.isArray(actions)) {
    throw new InvalidResponseError('actions must be an array.');
  }

  return {
    userMessage: parseMessage(record.userMessage),
    assistantMessage: parseMessage(record.assistantMessage),
    grounded: answer.grounded === true,
    actions: actions.slice(0, MAX_ACTIONS).map(parseAction),
    idempotentReplay: record.idempotentReplay === true,
  };
}

export function parseSentMessage(value: unknown): VisitorMessage {
  return parseMessage(object(value, 'response').message);
}

export function parseMessagePage(value: unknown): MessagePage {
  const record = object(value, 'response');
  if (!Array.isArray(record.messages)) {
    throw new InvalidResponseError('messages must be an array.');
  }
  return { messages: record.messages.map(parseMessage), hasMore: record.hasMore === true };
}

export function parseHandoff(value: unknown): ConversationInfo {
  return parseConversation(value);
}
