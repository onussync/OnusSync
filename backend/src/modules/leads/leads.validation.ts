import { createHash } from 'node:crypto';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  LEAD_SOURCES,
  LEAD_STATUSES,
  type CreateLeadInput,
  type LeadSource,
  type LeadStatus,
  type ListLeadsQuery,
  type UpdateLeadInput,
} from './leads.types.js';

const CREATE_LEAD_FIELDS = new Set([
  'locationId',
  'conversationId',
  'contactName',
  'contactEmail',
  'contactPhone',
  'notes',
  'consentGranted',
  'consentText',
  'source',
  'idempotencyKey',
]);

const UPDATE_LEAD_FIELDS = new Set(['status', 'notes']);

function assertPlainObject(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'VALIDATION_ERROR', message);
  }
  return value as Record<string, unknown>;
}

function rejectUnexpectedKeys(obj: Record<string, unknown>, allowed: Set<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, 'VALIDATION_ERROR', `Unexpected field "${key}".`);
    }
  }
}

export function validateOptionalContactEmail(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'contactEmail must be a string.');
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (trimmed.length < 3 || trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'contactEmail must be a valid email address.');
  }
  return trimmed;
}

export function validateOptionalContactPhone(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'contactPhone must be a string.');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length < 5 || trimmed.length > 32 || !/^[+0-9().\-\s]+$/.test(trimmed)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'contactPhone must be a valid phone number.');
  }
  return trimmed;
}

export function resolveIdempotencyKey(bodyKey: unknown, headerValue: string | string[] | undefined): string | null {
  const headerStr = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const candidate = headerStr !== undefined ? headerStr : bodyKey;
  if (candidate === undefined || candidate === null) return null;
  if (typeof candidate !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', 'idempotencyKey must be a string.');
  }
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.length > 128 || /\s/.test(trimmed)) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'idempotencyKey must be 1 to 128 non-whitespace characters.',
    );
  }
  return trimmed;
}

export function computeCanonicalHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function validateCreateLeadInput(
  body: unknown,
  idempotencyHeader: string | string[] | undefined,
): CreateLeadInput {
  const obj = assertPlainObject(body, 'Lead payload must be a JSON object.');
  rejectUnexpectedKeys(obj, CREATE_LEAD_FIELDS);

  if (obj.consentGranted !== true) {
    throw new HttpError(
      400,
      'CONSENT_REQUIRED',
      'Explicit customer consent (consentGranted: true) is required to capture a lead.',
    );
  }

  if (typeof obj.consentText !== 'string' || obj.consentText.trim().length === 0 || obj.consentText.trim().length > 500) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'consentText must be 1 to 500 characters.');
  }

  if (typeof obj.contactName !== 'string' || obj.contactName.trim().length === 0 || obj.contactName.trim().length > 120) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'contactName must be 1 to 120 characters.');
  }

  const contactName = obj.contactName.trim();
  const consentText = obj.consentText.trim();
  const contactEmail = validateOptionalContactEmail(obj.contactEmail);
  const contactPhone = validateOptionalContactPhone(obj.contactPhone);

  if (contactEmail === null && contactPhone === null) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'At least one of contactEmail or contactPhone is required.',
    );
  }

  const locationId =
    obj.locationId === undefined || obj.locationId === null
      ? null
      : validateUuid(obj.locationId, 'locationId');
  const conversationId =
    obj.conversationId === undefined || obj.conversationId === null
      ? null
      : validateUuid(obj.conversationId, 'conversationId');

  let notes: string | null = null;
  if (obj.notes !== undefined && obj.notes !== null) {
    if (typeof obj.notes !== 'string') {
      throw new HttpError(400, 'VALIDATION_ERROR', 'notes must be a string.');
    }
    const trimmedNotes = obj.notes.trim();
    if (trimmedNotes.length > 2000) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'notes must not exceed 2000 characters.');
    }
    notes = trimmedNotes.length > 0 ? trimmedNotes : null;
  }

  let source: LeadSource = 'staff';
  if (obj.source !== undefined) {
    if (typeof obj.source !== 'string' || !(LEAD_SOURCES as readonly string[]).includes(obj.source)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'source is invalid.');
    }
    source = obj.source as LeadSource;
  }

  const idempotencyKey = resolveIdempotencyKey(obj.idempotencyKey, idempotencyHeader);
  const requestHash = computeCanonicalHash({
    locationId,
    conversationId,
    contactName,
    contactEmail,
    contactPhone,
    notes,
    consentGranted: true,
    consentText,
    source,
  });

  return {
    locationId,
    conversationId,
    contactName,
    contactEmail,
    contactPhone,
    notes,
    consentGranted: true,
    consentText,
    source,
    idempotencyKey,
    requestHash,
  };
}

export function validateUpdateLeadInput(body: unknown): UpdateLeadInput {
  const obj = assertPlainObject(body, 'Lead update payload must be a JSON object.');
  rejectUnexpectedKeys(obj, UPDATE_LEAD_FIELDS);

  const update: UpdateLeadInput = {};
  if (obj.status !== undefined) {
    if (typeof obj.status !== 'string' || !(LEAD_STATUSES as readonly string[]).includes(obj.status)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'status is invalid.');
    }
    update.status = obj.status as LeadStatus;
  }

  if (obj.notes !== undefined) {
    if (obj.notes === null) {
      update.notes = null;
    } else if (typeof obj.notes === 'string') {
      const trimmed = obj.notes.trim();
      if (trimmed.length > 2000) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'notes must not exceed 2000 characters.');
      }
      update.notes = trimmed.length > 0 ? trimmed : null;
    } else {
      throw new HttpError(400, 'VALIDATION_ERROR', 'notes must be a string or null.');
    }
  }

  if (update.status === undefined && update.notes === undefined) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'At least one field must be provided.');
  }

  return update;
}

export function validateListLeadsQuery(query: Record<string, unknown>): ListLeadsQuery {
  let status: LeadStatus | undefined;
  if (query.status !== undefined) {
    if (typeof query.status !== 'string' || !(LEAD_STATUSES as readonly string[]).includes(query.status)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'status filter is invalid.');
    }
    status = query.status as LeadStatus;
  }

  const locationId =
    query.locationId !== undefined ? validateUuid(query.locationId, 'locationId') : undefined;

  let limit = 25;
  if (query.limit !== undefined) {
    const parsed = Number(query.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 100.');
    }
    limit = parsed;
  }

  let offset = 0;
  if (query.offset !== undefined) {
    const parsed = Number(query.offset);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be a non-negative integer.');
    }
    offset = parsed;
  }

  return { status, locationId, limit, offset };
}

