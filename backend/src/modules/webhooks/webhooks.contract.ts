// Versioned outbound integration contract (v1).
// Envelope and headers follow the Standard Webhooks conventions so receivers can use
// off-the-shelf verifiers: `webhook-id` (stable delivery ID, reused on every retry and
// manual redelivery), `webhook-timestamp` (fresh per attempt), and `webhook-signature`.
export const WEBHOOK_CONTRACT_VERSION = 'v1' as const;

export const WEBHOOK_EVENT_TYPES = ['lead.created', 'booking.confirmed'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_HEADERS = {
  id: 'webhook-id',
  timestamp: 'webhook-timestamp',
  signature: 'webhook-signature',
  contractVersion: 'webhook-contract-version',
  eventType: 'webhook-event-type',
} as const;

// Thin events: identifiers and state only, no contact PII. Receivers fetch details through
// the authenticated REST API, so retries, attempt logs, and receiver logs never copy PII.
export interface WebhookEventPayloads {
  'lead.created': {
    leadId: string;
    locationId: string | null;
    conversationId: string | null;
    source: string;
    status: string;
  };
  'booking.confirmed': {
    bookingId: string;
    slotId: string;
    approvalId: string;
  };
}

export interface WebhookEnvelope {
  id: string;
  type: WebhookEventType;
  contractVersion: typeof WEBHOOK_CONTRACT_VERSION;
  businessId: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

export function buildWebhookEnvelope(event: {
  id: string;
  eventType: WebhookEventType;
  businessId: string;
  occurredAt: Date;
  payload: Record<string, unknown>;
}): WebhookEnvelope {
  return {
    id: event.id,
    type: event.eventType,
    contractVersion: WEBHOOK_CONTRACT_VERSION,
    businessId: event.businessId,
    occurredAt: event.occurredAt.toISOString(),
    data: event.payload,
  };
}

export function describeWebhookContract() {
  return {
    contractVersion: WEBHOOK_CONTRACT_VERSION,
    deliverySemantics: 'at-least-once',
    signature: {
      scheme: 'v1 = base64(HMAC-SHA256(secretBytes, `${webhook-id}.${webhook-timestamp}.${rawBody}`))',
      secretFormat: 'whsec_<base64>',
      headers: WEBHOOK_HEADERS,
      recommendedToleranceSeconds: 300,
      notes: 'During secret rotation the header carries one signature per valid secret, space-separated.',
    },
    deduplication: 'Receivers must deduplicate on webhook-id; the same delivery may arrive more than once.',
    successStatus: '2xx within the delivery timeout. Redirects are not followed.',
    retryableStatuses: [408, 425, 429, '5xx', 'network error', 'timeout'],
    eventTypes: WEBHOOK_EVENT_TYPES,
  };
}
