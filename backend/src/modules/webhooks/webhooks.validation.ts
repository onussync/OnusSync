import { env } from '../../config/env.js';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from './webhooks.contract.js';
import { DestinationError, parseWebhookUrl } from './webhooks.transport.js';
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  type CreateEndpointInput,
  type ListDeliveriesQuery,
  type UpdateEndpointInput,
  type WebhookDeliveryStatus,
  type WebhookEndpointStatus,
} from './webhooks.types.js';

function invalid(message: string): never {
  throw new HttpError(400, 'VALIDATION_ERROR', message);
}

function plainObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid('Request body must be a JSON object.');
  }
  return value as Record<string, unknown>;
}

function rejectUnexpectedKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) invalid(`Unexpected field "${key}".`);
  }
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') invalid('name must be a string.');
  const name = value.trim();
  if (name.length < 1 || name.length > 120) invalid('name must be 1-120 characters.');
  return name;
}

// Static SSRF checks at registration; DNS is resolved and re-checked on every attempt.
function validateUrl(value: unknown): string {
  if (typeof value !== 'string') invalid('url must be a string.');
  try {
    return parseWebhookUrl(value, { allowLoopback: env.webhookAllowLoopbackTargets }).toString();
  } catch (error) {
    if (error instanceof DestinationError && error.code === 'blocked_destination') {
      throw new HttpError(400, 'WEBHOOK_DESTINATION_BLOCKED', 'url must target a public HTTPS destination.');
    }
    invalid('url must be a valid HTTPS URL without credentials or fragments.');
  }
}

function validateEventTypes(value: unknown): WebhookEventType[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > WEBHOOK_EVENT_TYPES.length) {
    invalid('eventTypes must be a non-empty array.');
  }
  const unique = new Set<WebhookEventType>();
  for (const item of value) {
    if (typeof item !== 'string' || !(WEBHOOK_EVENT_TYPES as readonly string[]).includes(item)) {
      invalid(`eventTypes must contain only: ${WEBHOOK_EVENT_TYPES.join(', ')}.`);
    }
    unique.add(item as WebhookEventType);
  }
  return [...unique];
}

export function validateCreateEndpointInput(body: unknown): CreateEndpointInput {
  const obj = plainObject(body);
  rejectUnexpectedKeys(obj, ['name', 'url', 'eventTypes']);
  return {
    name: validateName(obj.name),
    url: validateUrl(obj.url),
    eventTypes: validateEventTypes(obj.eventTypes),
  };
}

export function validateUpdateEndpointInput(body: unknown): UpdateEndpointInput {
  const obj = plainObject(body);
  rejectUnexpectedKeys(obj, ['name', 'url', 'eventTypes', 'status']);
  const input: UpdateEndpointInput = {};
  if (obj.name !== undefined) input.name = validateName(obj.name);
  if (obj.url !== undefined) input.url = validateUrl(obj.url);
  if (obj.eventTypes !== undefined) input.eventTypes = validateEventTypes(obj.eventTypes);
  if (obj.status !== undefined) {
    if (!(WEBHOOK_ENDPOINT_STATUSES as readonly unknown[]).includes(obj.status)) {
      invalid(`status must be one of: ${WEBHOOK_ENDPOINT_STATUSES.join(', ')}.`);
    }
    input.status = obj.status as WebhookEndpointStatus;
  }
  if (Object.keys(input).length === 0) invalid('At least one field must be provided.');
  return input;
}

export function validateRotateSecretInput(body: unknown): { graceSeconds: number } {
  if (body === undefined || body === null) return { graceSeconds: env.webhookSecretRotationGraceSeconds };
  const obj = plainObject(body);
  rejectUnexpectedKeys(obj, ['graceSeconds']);
  if (obj.graceSeconds === undefined) return { graceSeconds: env.webhookSecretRotationGraceSeconds };
  const grace = obj.graceSeconds;
  if (typeof grace !== 'number' || !Number.isInteger(grace) || grace < 0 || grace > 604_800) {
    invalid('graceSeconds must be an integer between 0 and 604800.');
  }
  return { graceSeconds: grace };
}

function boundedQueryInt(value: unknown, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) invalid(`${name} must be an integer.`);
  const parsed = Number(value);
  if (parsed < min || parsed > max) invalid(`${name} must be between ${min} and ${max}.`);
  return parsed;
}

export function validateListDeliveriesQuery(query: Record<string, unknown>): ListDeliveriesQuery {
  rejectUnexpectedKeys(query, ['status', 'endpointId', 'limit', 'offset']);
  const result: ListDeliveriesQuery = {
    limit: boundedQueryInt(query.limit, 'limit', 25, 1, 100),
    offset: boundedQueryInt(query.offset, 'offset', 0, 0, 100_000),
  };
  if (query.status !== undefined) {
    if (!(WEBHOOK_DELIVERY_STATUSES as readonly unknown[]).includes(query.status)) {
      invalid(`status must be one of: ${WEBHOOK_DELIVERY_STATUSES.join(', ')}.`);
    }
    result.status = query.status as WebhookDeliveryStatus;
  }
  if (query.endpointId !== undefined) result.endpointId = validateUuid(query.endpointId, 'endpointId');
  return result;
}
