import type { PoolClient } from 'pg';
import { env } from '../../config/env.js';
import type { WebhookEventPayloads, WebhookEventType } from './webhooks.contract.js';

const AGGREGATE_TYPES: Record<WebhookEventType, 'lead' | 'booking_request'> = {
  'lead.created': 'lead',
  'booking.confirmed': 'booking_request',
};

// Transactional outbox write. MUST be called with the same client/transaction as the business
// change: the event and its per-endpoint deliveries commit or roll back together with it.
// Events are stored only when at least one active endpoint subscribes; the unique fact index
// makes a retried producer transaction a no-op.
export async function enqueueWebhookEvent<T extends WebhookEventType>(
  client: Pick<PoolClient, 'query'>,
  params: {
    businessId: string;
    eventType: T;
    aggregateId: string;
    payload: WebhookEventPayloads[T];
  },
): Promise<number> {
  const result = await client.query(
    `WITH subscribers AS (
       SELECT id FROM webhook_endpoints
       WHERE business_id = $1 AND status = 'active' AND $2 = ANY (event_types)
     ),
     event AS (
       INSERT INTO webhook_events (business_id, event_type, aggregate_type, aggregate_id, payload_json)
       SELECT $1, $2, $3, $4, $5::jsonb
       WHERE EXISTS (SELECT 1 FROM subscribers)
       ON CONFLICT (business_id, event_type, aggregate_id) DO NOTHING
       RETURNING id
     )
     INSERT INTO webhook_deliveries (business_id, event_id, endpoint_id, max_attempts)
     SELECT $1, event.id, subscribers.id, $6
     FROM event CROSS JOIN subscribers
     RETURNING id`,
    [
      params.businessId,
      params.eventType,
      AGGREGATE_TYPES[params.eventType],
      params.aggregateId,
      JSON.stringify(params.payload),
      env.webhookMaxAttempts,
    ],
  );
  return result.rowCount ?? 0;
}
