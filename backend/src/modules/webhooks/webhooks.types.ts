import type { WebhookEventType } from './webhooks.contract.js';

export const WEBHOOK_ENDPOINT_STATUSES = ['active', 'disabled'] as const;
export type WebhookEndpointStatus = (typeof WEBHOOK_ENDPOINT_STATUSES)[number];

export const WEBHOOK_DELIVERY_STATUSES = ['queued', 'leased', 'succeeded', 'failed', 'cancelled'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export type AttemptOutcome = 'succeeded' | 'retryable_failure' | 'permanent_failure' | 'lease_expired';

export interface WebhookEndpointRecord {
  id: string;
  businessId: string;
  name: string;
  url: string;
  eventTypes: WebhookEventType[];
  contractVersion: string;
  status: WebhookEndpointStatus;
  createdAt: Date;
  updatedAt: Date;
  secrets: { id: string; status: string; expiresAt: Date | null; createdAt: Date }[];
}

export interface CreateEndpointInput {
  name: string;
  url: string;
  eventTypes: WebhookEventType[];
}

export interface UpdateEndpointInput {
  name?: string;
  url?: string;
  eventTypes?: WebhookEventType[];
  status?: WebhookEndpointStatus;
}

export interface ListDeliveriesQuery {
  status?: WebhookDeliveryStatus;
  endpointId?: string;
  limit: number;
  offset: number;
}

export interface WebhookDeliveryRecord {
  id: string;
  businessId: string;
  eventId: string;
  eventType: WebhookEventType;
  endpointId: string;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  totalAttempts: number;
  maxAttempts: number;
  manualRedeliveryCount: number;
  nextAttemptAt: Date;
  lastHttpStatus: number | null;
  lastErrorCode: string | null;
  succeededAt: Date | null;
  failedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookAttemptRecord {
  attemptNumber: number;
  trigger: 'automatic' | 'manual';
  outcome: AttemptOutcome | null;
  httpStatus: number | null;
  errorCode: string | null;
  durationMs: number | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export interface ClaimedDelivery {
  id: string;
  businessId: string;
  endpointId: string;
  leaseToken: string;
  attemptCount: number;
  maxAttempts: number;
  url: string;
  event: {
    id: string;
    eventType: WebhookEventType;
    occurredAt: Date;
    payload: Record<string, unknown>;
  };
}
