import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  computeCanonicalHash,
  resolveIdempotencyKey,
  validateOptionalContactEmail,
  validateOptionalContactPhone,
} from '../leads/leads.validation.js';
import {
  BOOKING_REQUEST_STATUSES,
  SLOT_STATUSES,
  type BookingRequestStatus,
  type CreateBookingRequestInput,
  type CreateResourceInput,
  type CreateSlotInput,
  type InternalAvailabilityQuery,
  type ListBookingsQuery,
  type ListSlotsQuery,
  type SlotStatus,
} from './appointments.types.js';

const CREATE_RESOURCE_FIELDS = new Set(['locationId', 'name', 'serviceType']);
const CREATE_SLOT_FIELDS = new Set(['resourceId', 'startsAt', 'endsAt', 'capacity']);
const CREATE_BOOKING_FIELDS = new Set([
  'slotId',
  'leadId',
  'conversationId',
  'customerName',
  'customerEmail',
  'customerPhone',
  'notes',
  'consentGranted',
  'idempotencyKey',
]);

const INTERNAL_AVAILABILITY_FIELDS = new Set([
  'businessId',
  'locationId',
  'resourceId',
  'serviceType',
  'from',
  'to',
  'limit',
]);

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

function parseIsoTimestamp(value: unknown, field: string): Date {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be an ISO-8601 timestamp.`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a valid timestamp.`);
  }
  return date;
}

export function validateCreateResourceInput(body: unknown): CreateResourceInput {
  const obj = assertPlainObject(body, 'Resource payload must be a JSON object.');
  rejectUnexpectedKeys(obj, CREATE_RESOURCE_FIELDS);

  if (typeof obj.name !== 'string' || obj.name.trim().length === 0 || obj.name.trim().length > 120) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'name must be 1 to 120 characters.');
  }
  if (
    typeof obj.serviceType !== 'string' ||
    obj.serviceType.trim().length === 0 ||
    obj.serviceType.trim().length > 80
  ) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'serviceType must be 1 to 80 characters.');
  }

  const locationId =
    obj.locationId === undefined || obj.locationId === null
      ? null
      : validateUuid(obj.locationId, 'locationId');

  return {
    locationId,
    name: obj.name.trim(),
    serviceType: obj.serviceType.trim(),
  };
}

export function validateCreateSlotInput(body: unknown): CreateSlotInput {
  const obj = assertPlainObject(body, 'Slot payload must be a JSON object.');
  rejectUnexpectedKeys(obj, CREATE_SLOT_FIELDS);

  const resourceId = validateUuid(obj.resourceId, 'resourceId');
  const startsAt = parseIsoTimestamp(obj.startsAt, 'startsAt');
  const endsAt = parseIsoTimestamp(obj.endsAt, 'endsAt');

  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'endsAt must be strictly after startsAt.');
  }

  let capacity = 1;
  if (obj.capacity !== undefined) {
    if (typeof obj.capacity !== 'number' || !Number.isInteger(obj.capacity) || obj.capacity < 1 || obj.capacity > 100) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'capacity must be an integer between 1 and 100.');
    }
    capacity = obj.capacity;
  }

  return { resourceId, startsAt, endsAt, capacity };
}

export function validateListSlotsQuery(query: Record<string, unknown>): ListSlotsQuery {
  const resourceId =
    query.resourceId !== undefined ? validateUuid(query.resourceId, 'resourceId') : undefined;
  const locationId =
    query.locationId !== undefined ? validateUuid(query.locationId, 'locationId') : undefined;

  let status: SlotStatus | undefined;
  if (query.status !== undefined) {
    if (typeof query.status !== 'string' || !(SLOT_STATUSES as readonly string[]).includes(query.status)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'status filter is invalid.');
    }
    status = query.status as SlotStatus;
  }

  const from = query.from !== undefined ? parseIsoTimestamp(query.from, 'from') : undefined;
  const to = query.to !== undefined ? parseIsoTimestamp(query.to, 'to') : undefined;

  return { resourceId, locationId, status, from, to };
}

export function validateCreateBookingRequestInput(
  body: unknown,
  idempotencyHeader: string | string[] | undefined,
): CreateBookingRequestInput {
  const obj = assertPlainObject(body, 'Booking request payload must be a JSON object.');
  rejectUnexpectedKeys(obj, CREATE_BOOKING_FIELDS);

  if (obj.consentGranted !== true) {
    throw new HttpError(
      400,
      'CONSENT_REQUIRED',
      'Explicit customer consent (consentGranted: true) is required for a booking request.',
    );
  }

  const slotId = validateUuid(obj.slotId, 'slotId');
  const leadId =
    obj.leadId === undefined || obj.leadId === null ? null : validateUuid(obj.leadId, 'leadId');
  const conversationId =
    obj.conversationId === undefined || obj.conversationId === null
      ? null
      : validateUuid(obj.conversationId, 'conversationId');

  if (
    typeof obj.customerName !== 'string' ||
    obj.customerName.trim().length === 0 ||
    obj.customerName.trim().length > 120
  ) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'customerName must be 1 to 120 characters.');
  }
  const customerName = obj.customerName.trim();
  const customerEmail = validateOptionalContactEmail(obj.customerEmail);
  const customerPhone = validateOptionalContactPhone(obj.customerPhone);

  if (customerEmail === null && customerPhone === null) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'At least one of customerEmail or customerPhone is required.',
    );
  }

  let notes: string | null = null;
  if (obj.notes !== undefined && obj.notes !== null) {
    if (typeof obj.notes !== 'string') {
      throw new HttpError(400, 'VALIDATION_ERROR', 'notes must be a string.');
    }
    const trimmed = obj.notes.trim();
    if (trimmed.length > 2000) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'notes must not exceed 2000 characters.');
    }
    notes = trimmed.length > 0 ? trimmed : null;
  }

  const idempotencyKey = resolveIdempotencyKey(obj.idempotencyKey, idempotencyHeader);
  const requestHash = computeCanonicalHash({
    slotId,
    leadId,
    conversationId,
    customerName,
    customerEmail,
    customerPhone,
    notes,
    consentGranted: true,
  });

  return {
    slotId,
    leadId,
    conversationId,
    customerName,
    customerEmail,
    customerPhone,
    notes,
    consentGranted: true,
    idempotencyKey,
    requestHash,
  };
}

export function validateListBookingsQuery(query: Record<string, unknown>): ListBookingsQuery {
  let status: BookingRequestStatus | undefined;
  if (query.status !== undefined) {
    if (
      typeof query.status !== 'string' ||
      !(BOOKING_REQUEST_STATUSES as readonly string[]).includes(query.status)
    ) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'status filter is invalid.');
    }
    status = query.status as BookingRequestStatus;
  }

  const slotId = query.slotId !== undefined ? validateUuid(query.slotId, 'slotId') : undefined;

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

  return { status, slotId, limit, offset };
}

export function validateInternalAvailabilityQuery(body: unknown): InternalAvailabilityQuery {
  const obj = assertPlainObject(body, 'Availability query must be a JSON object.');
  rejectUnexpectedKeys(obj, INTERNAL_AVAILABILITY_FIELDS);

  const businessId = validateUuid(obj.businessId, 'businessId');
  const locationId =
    obj.locationId === undefined || obj.locationId === null
      ? undefined
      : validateUuid(obj.locationId, 'locationId');
  const resourceId =
    obj.resourceId === undefined || obj.resourceId === null
      ? undefined
      : validateUuid(obj.resourceId, 'resourceId');

  let serviceType: string | undefined;
  if (obj.serviceType !== undefined && obj.serviceType !== null) {
    if (typeof obj.serviceType !== 'string' || obj.serviceType.trim().length === 0 || obj.serviceType.trim().length > 80) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'serviceType must be 1 to 80 characters.');
    }
    serviceType = obj.serviceType.trim();
  }

  const from =
    obj.from === undefined || obj.from === null ? undefined : parseIsoTimestamp(obj.from, 'from');
  const to = obj.to === undefined || obj.to === null ? undefined : parseIsoTimestamp(obj.to, 'to');

  let limit = 5;
  if (obj.limit !== undefined && obj.limit !== null) {
    if (typeof obj.limit !== 'number' || !Number.isInteger(obj.limit) || obj.limit < 1 || obj.limit > 20) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 20.');
    }
    limit = obj.limit;
  }

  return { businessId, locationId, resourceId, serviceType, from, to, limit };
}

