import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  APPROVAL_STATUSES,
  type ApprovalStatus,
  type DecideApprovalInput,
  type ListApprovalsQuery,
} from './approvals.types.js';

const STATUS_SET = new Set<string>(APPROVAL_STATUSES);

export function validateListApprovalsQuery(query: Record<string, unknown>): ListApprovalsQuery {
  let status: ApprovalStatus | undefined;
  if (query.status !== undefined) {
    if (typeof query.status !== 'string' || !STATUS_SET.has(query.status)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid approval status filter.');
    }
    status = query.status as ApprovalStatus;
  }

  let locationId: string | undefined;
  if (query.locationId !== undefined) {
    if (typeof query.locationId !== 'string') {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid locationId filter.');
    }
    locationId = validateUuid(query.locationId, 'locationId');
  }

  const rawLimit = query.limit !== undefined ? Number(query.limit) : 20;
  const rawOffset = query.offset !== undefined ? Number(query.offset) : 0;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 100.');
  }
  if (!Number.isInteger(rawOffset) || rawOffset < 0) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be a non-negative integer.');
  }

  return { status, locationId, limit: rawLimit, offset: rawOffset };
}

export function validateDecideApprovalInput(
  body: unknown,
  headerIdempotencyKey?: string,
): DecideApprovalInput {
  if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body))) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }

  const record = (body ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'reason') {
      throw new HttpError(400, 'VALIDATION_ERROR', `Unexpected field "${key}".`);
    }
  }

  let reason: string | undefined;
  if (record.reason !== undefined && record.reason !== null) {
    if (typeof record.reason !== 'string' || record.reason.trim().length === 0 || record.reason.length > 1000) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'reason must be 1 to 1000 characters.');
    }
    reason = record.reason.trim();
  }

  let idempotencyKey: string | null = null;
  if (headerIdempotencyKey !== undefined) {
    const trimmed = headerIdempotencyKey.trim();
    if (!trimmed || trimmed.length > 128 || /\s/.test(trimmed)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid Idempotency-Key header.');
    }
    idempotencyKey = trimmed;
  }

  return { reason, idempotencyKey };
}

