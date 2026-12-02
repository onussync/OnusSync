import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import type { CreateTurnInput } from '../conversations/conversations.types.js';
import { validateCreateTurnInput } from '../conversations/conversations.validation.js';
import { WEB_REFRESH_TOKEN_PATTERN } from './web.crypto.js';
import type { ListWebConversationsQuery } from './web.types.js';

export const WEB_PUBLIC_APP_ID_PATTERN = /^wa_[A-Za-z0-9_-]{13,61}$/;
const CREATE_SESSION_FIELDS = new Set(['publicAppId']);
const REFRESH_SESSION_FIELDS = new Set(['publicAppId', 'refreshToken']);
const MESSAGE_FIELDS = new Set(['content', 'consent']);
const HANDOFF_FIELDS = new Set(['reason']);
const LIST_QUERY_FIELDS = new Set(['limit', 'cursor']);
const MESSAGES_QUERY_FIELDS = new Set(['afterSequence', 'limit']);
const MAX_HANDOFF_REASON_LENGTH = 500;
const DEFAULT_HANDOFF_REASON = 'Web visitor requested a human.';
const MAX_CURSOR_LENGTH = 200;
const MICROSECOND_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const bad = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message);

function plainObject(value: unknown, label = 'Request body'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bad(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function onlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>, message = 'Request body contains unsupported fields.'): void {
  if (Object.keys(record).some((key) => !allowed.has(key))) {
    throw bad(message);
  }
}

function boundedInt(raw: unknown, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const parsed = typeof raw === 'string' && /^\d{1,10}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw bad(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function validateWebPublicAppId(value: unknown): string {
  if (typeof value !== 'string' || !WEB_PUBLIC_APP_ID_PATTERN.test(value)) {
    throw bad('publicAppId is not valid.');
  }
  return value;
}

export function validateCreateWebSessionInput(body: unknown): { publicAppId: string } {
  const record = plainObject(body);
  onlyKeys(record, CREATE_SESSION_FIELDS);
  return { publicAppId: validateWebPublicAppId(record.publicAppId) };
}

export function validateRefreshWebSessionInput(body: unknown): { publicAppId: string; refreshToken: string } {
  const record = plainObject(body);
  onlyKeys(record, REFRESH_SESSION_FIELDS);
  if (typeof record.refreshToken !== 'string' || !WEB_REFRESH_TOKEN_PATTERN.test(record.refreshToken)) {
    throw bad('refreshToken is not valid.');
  }
  return {
    publicAppId: validateWebPublicAppId(record.publicAppId),
    refreshToken: record.refreshToken,
  };
}

export function validateRefreshOperationId(value: unknown): string | null {
  if (value === undefined) return null;
  return validateUuid(value, 'X-Refresh-Operation-Id');
}

export const validateConversationId = (value: unknown): string => validateUuid(value, 'conversationId');

export function validateConversationCreateIdempotencyKey(value: string | undefined): string {
  if (value === undefined || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) {
    throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required.');
  }
  return value;
}

export function validateCreateConversationBody(body: unknown): void {
  const record = plainObject(body ?? {});
  onlyKeys(record, new Set(), 'Request body must be empty.');
}

export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt, i: id }), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): { createdAt: string; id: string } {
  const invalid = () => bad('cursor is not valid.');
  if (raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) throw invalid();
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { t?: unknown; i?: unknown };
    if (typeof parsed.t !== 'string' || !MICROSECOND_TIMESTAMP.test(parsed.t)) throw invalid();
    return { createdAt: parsed.t, id: validateUuid(parsed.i, 'cursor') };
  } catch {
    throw invalid();
  }
}

export function validateListConversationsQuery(query: Record<string, unknown>): ListWebConversationsQuery {
  onlyKeys(query, LIST_QUERY_FIELDS, 'Query contains unsupported parameters.');
  let after: ListWebConversationsQuery['after'] = null;
  if (query.cursor !== undefined) {
    if (typeof query.cursor !== 'string') throw bad('cursor is not valid.');
    after = decodeCursor(query.cursor);
  }
  return { limit: boundedInt(query.limit, 'limit', 20, 1, 50), after };
}

export function validateMessagesQuery(query: Record<string, unknown>): { afterSequence: number; limit: number } {
  onlyKeys(query, MESSAGES_QUERY_FIELDS, 'Query contains unsupported parameters.');
  return {
    afterSequence: boundedInt(query.afterSequence, 'afterSequence', 0, 0, 2_000_000_000),
    limit: boundedInt(query.limit, 'limit', 50, 1, 100),
  };
}

export function validateMessageInput(
  body: unknown,
  idempotencyHeader: string | undefined,
): CreateTurnInput & { idempotencyKey: string } {
  const record = plainObject(body);
  onlyKeys(record, MESSAGE_FIELDS);
  const input = validateCreateTurnInput(record, idempotencyHeader);

  if (input.idempotencyKey === null) {
    throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required.');
  }

  return { ...input, idempotencyKey: input.idempotencyKey };
}

export function validateHandoffInput(body: unknown): { reason: string } {
  const record = plainObject(body ?? {});
  onlyKeys(record, HANDOFF_FIELDS);

  if (record.reason === undefined) return { reason: DEFAULT_HANDOFF_REASON };
  if (typeof record.reason !== 'string') throw bad('reason must be a string.');

  const reason = record.reason.trim();
  if (reason.length < 1 || reason.length > MAX_HANDOFF_REASON_LENGTH) {
    throw bad(`reason must be between 1 and ${MAX_HANDOFF_REASON_LENGTH} characters.`);
  }
  return { reason };
}
