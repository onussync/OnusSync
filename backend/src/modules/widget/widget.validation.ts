import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import type { CreateTurnInput } from '../conversations/conversations.types.js';
import { validateCreateTurnInput } from '../conversations/conversations.validation.js';
import {
  MAX_ALLOWED_ORIGINS,
  WIDGET_INSTALLATION_STATUSES,
  WIDGET_TEMPLATES,
  type CreateWidgetInstallationInput,
  type UpdateWidgetInstallationInput,
  type VisitorMessagesQuery,
  type WidgetInstallationStatus,
  type WidgetTemplate,
} from './widget.types.js';

const CREATE_INSTALLATION_FIELDS = new Set(['assistantId', 'name', 'allowedOrigins']);
const UPDATE_INSTALLATION_FIELDS = new Set(['name', 'allowedOrigins', 'status', 'template']);
const CREATE_SESSION_FIELDS = new Set(['installationId']);
const VISITOR_TURN_FIELDS = new Set(['content', 'consent']);
const VISITOR_MESSAGE_FIELDS = new Set(['content']);
const VISITOR_HANDOFF_FIELDS = new Set(['reason']);
const MAX_HANDOFF_REASON_LENGTH = 500;
const DEFAULT_HANDOFF_REASON = 'Visitor requested a human.';
const VISITOR_MESSAGES_QUERY_FIELDS = new Set(['afterSequence', 'limit']);
const MAX_ORIGIN_LENGTH = 255;
const MAX_NAME_LENGTH = 120;
// generateOpaqueToken(): 32 random bytes as base64url, always 43 characters.
const VISITOR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function assertPlainObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }

  return value as Record<string, unknown>;
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  message = 'Request body contains unsupported fields.',
): void {
  if (Object.keys(record).some((key) => !allowed.has(key))) {
    throw new HttpError(400, 'VALIDATION_ERROR', message);
  }
}

/**
 * Normalize a browser origin (`scheme://host[:port]`). Returns null for anything that is not a
 * plain HTTP(S) origin: paths, queries, fragments, credentials, wildcards, or the opaque `null`.
 */
export function normalizeOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ORIGIN_LENGTH) {
    return null;
  }

  if (value !== value.trim() || value.includes('*')) {
    return null;
  }

  try {
    const url = new URL(value);

    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      // Reject inputs such as "https://shop.example/x/.." that only normalize to "/".
      value.replace(/\/$/, '').toLowerCase() !== url.origin.toLowerCase()
    ) {
      return null;
    }

    return url.origin;
  } catch {
    return null;
  }
}

export function validateAllowedOrigins(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ALLOWED_ORIGINS) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      `allowedOrigins must be an array of 1 to ${MAX_ALLOWED_ORIGINS} origins.`,
    );
  }

  const origins: string[] = [];

  for (const entry of value) {
    const origin = normalizeOrigin(entry);

    if (origin === null) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'allowedOrigins must contain HTTP(S) origins without paths, queries, fragments, credentials, or wildcards.',
      );
    }

    if (!origins.includes(origin)) {
      origins.push(origin);
    }
  }

  return origins;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'name must be a string.');
  }

  const name = value.trim();

  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, 'VALIDATION_ERROR', `name must be between 1 and ${MAX_NAME_LENGTH} characters.`);
  }

  return name;
}

function validateStatus(value: unknown): WidgetInstallationStatus {
  if (typeof value !== 'string' || !WIDGET_INSTALLATION_STATUSES.includes(value as WidgetInstallationStatus)) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      `status must be one of: ${WIDGET_INSTALLATION_STATUSES.join(', ')}.`,
    );
  }

  return value as WidgetInstallationStatus;
}

function validateTemplate(value: unknown): WidgetTemplate {
  if (typeof value !== 'string' || !WIDGET_TEMPLATES.includes(value as WidgetTemplate)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'template must be a supported widget template.');
  }
  return value as WidgetTemplate;
}

export function validateCreateWidgetInstallationInput(body: unknown): CreateWidgetInstallationInput {
  const record = assertPlainObject(body);
  assertAllowedKeys(record, CREATE_INSTALLATION_FIELDS);

  return {
    assistantId: validateUuid(record.assistantId, 'assistantId'),
    name: validateName(record.name),
    allowedOrigins: validateAllowedOrigins(record.allowedOrigins),
  };
}

export function validateUpdateWidgetInstallationInput(body: unknown): UpdateWidgetInstallationInput {
  const record = assertPlainObject(body);
  assertAllowedKeys(record, UPDATE_INSTALLATION_FIELDS);

  const input: UpdateWidgetInstallationInput = {};

  if (record.name !== undefined) {
    input.name = validateName(record.name);
  }

  if (record.allowedOrigins !== undefined) {
    input.allowedOrigins = validateAllowedOrigins(record.allowedOrigins);
  }

  if (record.status !== undefined) {
    input.status = validateStatus(record.status);
  }

  if (record.template !== undefined) {
    input.template = validateTemplate(record.template);
  }

  if (Object.keys(input).length === 0) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'At least one installation setting is required.');
  }

  return input;
}

export function validateCreateVisitorSessionInput(body: unknown): { installationId: string } {
  const record = assertPlainObject(body);
  assertAllowedKeys(record, CREATE_SESSION_FIELDS);

  return { installationId: validateUuid(record.installationId, 'installationId') };
}

/** Extract a well-formed visitor bearer token, or null when absent or malformed. */
export function parseVisitorBearerToken(header: string | undefined): string | null {
  if (typeof header !== 'string') {
    return null;
  }

  const match = /^Bearer ([^\s]+)$/.exec(header);
  const token = match?.[1];

  return token !== undefined && VISITOR_TOKEN_PATTERN.test(token) ? token : null;
}

/**
 * Visitors submit message text and, optionally, their own consent for lead capture or booking
 * (`{ granted, consentText, scope }`). Roles, metadata, and tool inputs are not accepted.
 */
export function validateVisitorTurnInput(
  body: unknown,
  idempotencyHeader: string | undefined,
): CreateTurnInput {
  const record = assertPlainObject(body);
  assertAllowedKeys(record, VISITOR_TURN_FIELDS);

  return validateCreateTurnInput(record, idempotencyHeader);
}

function parseIntQuery(raw: unknown, fieldName: string, defaultValue: number, min: number, max: number): number {
  if (raw === undefined) {
    return defaultValue;
  }

  const parsed = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;

  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${fieldName} must be an integer between ${min} and ${max}.`);
  }

  return parsed;
}

/**
 * A plain visitor message during a human handoff (no AI). An Idempotency-Key header is required,
 * so a retried send can never store the message twice.
 */
export function validateVisitorMessageInput(
  body: unknown,
  idempotencyHeader: string | undefined,
): { content: string; idempotencyKey: string } {
  const record = assertPlainObject(body);
  assertAllowedKeys(record, VISITOR_MESSAGE_FIELDS);
  const { content, idempotencyKey } = validateCreateTurnInput(record, idempotencyHeader);

  if (idempotencyKey === null) {
    throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required.');
  }

  return { content, idempotencyKey };
}

export function validateVisitorHandoffInput(body: unknown): { reason: string } {
  const record = assertPlainObject(body ?? {});
  assertAllowedKeys(record, VISITOR_HANDOFF_FIELDS);

  if (record.reason === undefined) {
    return { reason: DEFAULT_HANDOFF_REASON };
  }

  if (typeof record.reason !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'reason must be a string.');
  }

  const reason = record.reason.trim();

  if (reason.length < 1 || reason.length > MAX_HANDOFF_REASON_LENGTH) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      `reason must be between 1 and ${MAX_HANDOFF_REASON_LENGTH} characters.`,
    );
  }

  return { reason };
}

export function validateVisitorMessagesQuery(query: Record<string, unknown>): VisitorMessagesQuery {
  assertAllowedKeys(query, VISITOR_MESSAGES_QUERY_FIELDS, 'Query contains unsupported parameters.');

  return {
    afterSequence: parseIntQuery(query.afterSequence, 'afterSequence', 0, 0, 2_000_000_000),
    limit: parseIntQuery(query.limit, 'limit', 50, 1, 100),
  };
}
