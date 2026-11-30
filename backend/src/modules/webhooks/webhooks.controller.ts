import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { describeWebhookContract } from './webhooks.contract.js';
import {
  createEndpoint,
  getDelivery,
  getEndpoint,
  listDeliveries,
  listEndpoints,
  redeliver,
  rotateEndpointSecret,
  updateEndpoint,
} from './webhooks.repository.js';
import type { WebhookAttemptRecord, WebhookDeliveryRecord, WebhookEndpointRecord } from './webhooks.types.js';
import {
  validateCreateEndpointInput,
  validateListDeliveriesQuery,
  validateRotateSecretInput,
  validateUpdateEndpointInput,
} from './webhooks.validation.js';

function requireTenant(req: Request) {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }
  return req.tenant;
}

function requireUserId(req: Request): string {
  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }
  return req.auth.user.id;
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

// Secrets are never serialized here; only metadata about which secrets are valid.
function serializeEndpoint(endpoint: WebhookEndpointRecord) {
  return {
    id: endpoint.id,
    businessId: endpoint.businessId,
    name: endpoint.name,
    url: endpoint.url,
    eventTypes: endpoint.eventTypes,
    contractVersion: endpoint.contractVersion,
    status: endpoint.status,
    secrets: endpoint.secrets.map((s) => ({
      id: s.id,
      status: s.status,
      expiresAt: iso(s.expiresAt),
      createdAt: s.createdAt.toISOString(),
    })),
    createdAt: endpoint.createdAt.toISOString(),
    updatedAt: endpoint.updatedAt.toISOString(),
  };
}

function serializeDelivery(delivery: WebhookDeliveryRecord) {
  return {
    id: delivery.id,
    eventId: delivery.eventId,
    eventType: delivery.eventType,
    endpointId: delivery.endpointId,
    status: delivery.status,
    attemptCount: delivery.attemptCount,
    totalAttempts: delivery.totalAttempts,
    maxAttempts: delivery.maxAttempts,
    manualRedeliveryCount: delivery.manualRedeliveryCount,
    nextAttemptAt: delivery.nextAttemptAt.toISOString(),
    lastHttpStatus: delivery.lastHttpStatus,
    lastErrorCode: delivery.lastErrorCode,
    succeededAt: iso(delivery.succeededAt),
    failedAt: iso(delivery.failedAt),
    createdAt: delivery.createdAt.toISOString(),
    updatedAt: delivery.updatedAt.toISOString(),
  };
}

function serializeAttempt(attempt: WebhookAttemptRecord) {
  return {
    attemptNumber: attempt.attemptNumber,
    trigger: attempt.trigger,
    outcome: attempt.outcome,
    httpStatus: attempt.httpStatus,
    errorCode: attempt.errorCode,
    durationMs: attempt.durationMs,
    startedAt: attempt.startedAt.toISOString(),
    finishedAt: iso(attempt.finishedAt),
  };
}

export function handleGetContract(_req: Request, res: Response): void {
  res.status(200).json({ contract: describeWebhookContract() });
}

export async function handleCreateEndpoint(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const input = validateCreateEndpointInput(req.body);
  const { endpoint, secret } = await createEndpoint(tenant.businessId, requireUserId(req), input);
  res.setHeader('Cache-Control', 'no-store');
  // The plaintext signing secret is shown exactly once.
  res.status(201).json({ endpoint: serializeEndpoint(endpoint), signingSecret: secret });
}

export async function handleListEndpoints(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const endpoints = await listEndpoints(tenant.businessId);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ endpoints: endpoints.map(serializeEndpoint) });
}

export async function handleGetEndpoint(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const endpoint = await getEndpoint(tenant.businessId, validateUuid(req.params.endpointId, 'endpointId'));
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ endpoint: serializeEndpoint(endpoint) });
}

export async function handleUpdateEndpoint(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const endpointId = validateUuid(req.params.endpointId, 'endpointId');
  const endpoint = await updateEndpoint(tenant.businessId, endpointId, validateUpdateEndpointInput(req.body));
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ endpoint: serializeEndpoint(endpoint) });
}

export async function handleRotateSecret(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const endpointId = validateUuid(req.params.endpointId, 'endpointId');
  const { graceSeconds } = validateRotateSecretInput(req.body);
  const { endpoint, secret } = await rotateEndpointSecret(tenant.businessId, endpointId, graceSeconds);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ endpoint: serializeEndpoint(endpoint), signingSecret: secret });
}

export async function handleListDeliveries(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const query = validateListDeliveriesQuery(req.query as Record<string, unknown>);
  const result = await listDeliveries(tenant.businessId, query);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    deliveries: result.deliveries.map(serializeDelivery),
    pagination: { total: result.total, limit: query.limit, offset: query.offset },
  });
}

export async function handleGetDelivery(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const { delivery, attempts } = await getDelivery(
    tenant.businessId,
    validateUuid(req.params.deliveryId, 'deliveryId'),
  );
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ delivery: serializeDelivery(delivery), attempts: attempts.map(serializeAttempt) });
}

export async function handleRedeliver(req: Request, res: Response): Promise<void> {
  const tenant = requireTenant(req);
  const delivery = await redeliver(tenant.businessId, validateUuid(req.params.deliveryId, 'deliveryId'));
  res.setHeader('Cache-Control', 'no-store');
  res.status(202).json({ delivery: serializeDelivery(delivery) });
}
