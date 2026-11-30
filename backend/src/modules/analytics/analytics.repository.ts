import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import type {
  AiUsageCounts,
  AnalyticsScope,
  AnalyticsSnapshot,
  ConversationCounts,
  FailureCounts,
  MessageCounts,
  OriginStatusCounts,
} from './analytics.types.js';

// Every query is bound to `business_id = $1` first, so tenant isolation does not depend on
// callers and each scan starts from a business-prefixed index. Windows are half-open:
// `created_at >= $2 AND created_at < $3`. No query selects message content, contact
// details, prompts, citations, or trace payloads; only counts and numeric usage fields.

type Params = [string, Date, Date, string[], boolean];

function paramsFor(scope: AnalyticsScope): Params {
  return [scope.businessId, scope.from, scope.to, scope.channels, scope.includePlayground];
}

/** pg returns bigint/numeric as strings; convert with an explicit null for "no data". */
function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function roundOrNull(value: unknown): number | null {
  const parsed = toNumberOrNull(value);
  return parsed === null ? null : Math.round(parsed);
}

async function queryConversations(client: PoolClient, params: Params): Promise<ConversationCounts> {
  const grouped = await client.query<{ channel: string; status: string; count: number }>(
    `SELECT channel, status, count(*)::int AS count
       FROM conversations
      WHERE business_id = $1
        AND created_at >= $2 AND created_at < $3
        AND deleted_at IS NULL
        AND channel = ANY($4::text[])
      GROUP BY channel, status`,
    params.slice(0, 4),
  );

  const handoffs = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM conversation_handoffs h
       JOIN conversations c ON c.business_id = h.business_id AND c.id = h.conversation_id
      WHERE h.business_id = $1
        AND h.created_at >= $2 AND h.created_at < $3
        AND c.deleted_at IS NULL
        AND c.channel = ANY($4::text[])`,
    params.slice(0, 4),
  );

  const result: ConversationCounts = {
    started: 0,
    byChannel: {},
    byStatus: { active: 0, pending_human: 0, human_active: 0, closed: 0 },
    handoffsRequested: handoffs.rows[0]?.count ?? 0,
  };
  for (const row of grouped.rows) {
    result.started += row.count;
    result.byChannel[row.channel] = (result.byChannel[row.channel] ?? 0) + row.count;
    result.byStatus[row.status] = (result.byStatus[row.status] ?? 0) + row.count;
  }
  return result;
}

// Messages (and the AI usage recorded on assistant messages) of non-deleted conversations in
// the selected channels. The time window applies to the message, not to the conversation.
const SCOPED_MESSAGES_CTE = `
  scoped_messages AS (
    SELECT m.role, m.metadata
      FROM conversation_messages m
      JOIN conversations c ON c.business_id = m.business_id AND c.id = m.conversation_id
     WHERE m.business_id = $1
       AND m.created_at >= $2 AND m.created_at < $3
       AND c.deleted_at IS NULL
       AND c.channel = ANY($4::text[])
  )`;

async function queryMessages(client: PoolClient, params: Params): Promise<MessageCounts> {
  const { rows } = await client.query<{ role: string; count: number }>(
    `WITH ${SCOPED_MESSAGES_CTE}
     SELECT role, count(*)::int AS count FROM scoped_messages GROUP BY role`,
    params.slice(0, 4),
  );
  const counts: MessageCounts = { user: 0, assistant: 0, operator: 0 };
  for (const row of rows) {
    if (row.role === 'user' || row.role === 'assistant' || row.role === 'operator') {
      counts[row.role] = row.count;
    }
  }
  return counts;
}

async function queryAiUsage(client: PoolClient, params: Params): Promise<AiUsageCounts> {
  // Numeric fields are read only when the stored JSON value is a number, so a malformed
  // or missing field is counted as "no usage recorded" instead of failing the query.
  // Latency is sampled only from live model calls (`mode = gemini`) that were not cache hits:
  // cache hits record 0 ms and mock mode is not model latency.
  const { rows } = await client.query(
    `WITH ${SCOPED_MESSAGES_CTE},
     assistant AS (
       SELECT metadata->>'aiStatus' AS ai_status,
              metadata->>'mode' AS mode,
              metadata->'grounded' = 'true'::jsonb AS grounded,
              metadata->>'cacheLayer' AS cache_layer,
              CASE WHEN jsonb_typeof(metadata->'inputTokens') = 'number'
                   THEN (metadata->>'inputTokens')::numeric END AS input_tokens,
              CASE WHEN jsonb_typeof(metadata->'outputTokens') = 'number'
                   THEN (metadata->>'outputTokens')::numeric END AS output_tokens,
              CASE WHEN jsonb_typeof(metadata->'totalTokens') = 'number'
                   THEN (metadata->>'totalTokens')::numeric END AS total_tokens,
              CASE WHEN jsonb_typeof(metadata->'latencyMs') = 'number'
                    AND metadata->>'mode' = 'gemini'
                    AND metadata->>'cacheLayer' IS NULL
                   THEN (metadata->>'latencyMs')::numeric END AS model_latency_ms
         FROM scoped_messages
        WHERE role = 'assistant'
     )
     SELECT count(*)::int AS responses,
            count(*) FILTER (WHERE ai_status = 'completed')::int AS completed,
            count(*) FILTER (WHERE ai_status = 'abstained')::int AS abstained,
            count(*) FILTER (WHERE grounded)::int AS grounded,
            count(*) FILTER (WHERE cache_layer = 'exact')::int AS exact_cache_hits,
            count(*) FILTER (WHERE cache_layer = 'semantic')::int AS semantic_cache_hits,
            count(*) FILTER (WHERE mode = 'gemini')::int AS gemini_responses,
            count(*) FILTER (WHERE mode = 'mock')::int AS mock_responses,
            count(total_tokens)::int AS responses_with_usage,
            COALESCE(sum(input_tokens), 0) AS input_tokens,
            COALESCE(sum(output_tokens), 0) AS output_tokens,
            COALESCE(sum(total_tokens), 0) AS total_tokens,
            count(model_latency_ms)::int AS latency_sample_size,
            avg(model_latency_ms) AS latency_avg_ms,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY model_latency_ms) AS latency_p50_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY model_latency_ms) AS latency_p95_ms,
            max(model_latency_ms) AS latency_max_ms
       FROM assistant`,
    params.slice(0, 4),
  );

  const row = rows[0];
  const responses: number = row.responses;
  const gemini: number = row.gemini_responses;
  const mock: number = row.mock_responses;
  return {
    responses,
    completed: row.completed,
    abstained: row.abstained,
    grounded: row.grounded,
    exactCacheHits: row.exact_cache_hits,
    semanticCacheHits: row.semantic_cache_hits,
    byMode: { gemini, mock, unrecorded: responses - gemini - mock },
    responsesWithUsage: row.responses_with_usage,
    inputTokens: toNumberOrNull(row.input_tokens) ?? 0,
    outputTokens: toNumberOrNull(row.output_tokens) ?? 0,
    totalTokens: toNumberOrNull(row.total_tokens) ?? 0,
    latencySampleSize: row.latency_sample_size,
    latencyAvgMs: roundOrNull(row.latency_avg_ms),
    latencyP50Ms: roundOrNull(row.latency_p50_ms),
    latencyP95Ms: roundOrNull(row.latency_p95_ms),
    latencyMaxMs: roundOrNull(row.latency_max_ms),
  };
}

function foldOriginStatus(rows: { origin: string; status: string; count: number }[], statuses: readonly string[]): OriginStatusCounts {
  const result: OriginStatusCounts = {
    total: 0,
    byOrigin: {},
    byStatus: Object.fromEntries(statuses.map((status) => [status, 0])),
  };
  for (const row of rows) {
    result.total += row.count;
    result.byOrigin[row.origin] = (result.byOrigin[row.origin] ?? 0) + row.count;
    result.byStatus[row.status] = (result.byStatus[row.status] ?? 0) + row.count;
  }
  return result;
}

async function queryLeads(client: PoolClient, params: Params): Promise<OriginStatusCounts> {
  // Origin: the linked conversation's channel; otherwise the declared source
  // (`visitor`/`playground`); otherwise `staff` (manual entry or unlinked record).
  const { rows } = await client.query<{ origin: string; status: string; count: number }>(
    `WITH scoped AS (
       SELECT l.status,
              CASE WHEN c.channel IS NOT NULL THEN c.channel
                   WHEN l.source IN ('visitor', 'playground') THEN l.source
                   ELSE 'staff' END AS origin
         FROM leads l
         LEFT JOIN conversations c ON c.business_id = l.business_id AND c.id = l.conversation_id
        WHERE l.business_id = $1
          AND l.created_at >= $2 AND l.created_at < $3
     )
     SELECT origin, status, count(*)::int AS count
       FROM scoped
      WHERE origin <> 'playground' OR $4::boolean
      GROUP BY origin, status`,
    [params[0], params[1], params[2], params[4]],
  );
  return foldOriginStatus(rows, ['new', 'contacted', 'qualified', 'archived']);
}

async function queryBookings(client: PoolClient, params: Params): Promise<OriginStatusCounts> {
  // Booking requests created in the window, grouped by their current status.
  const { rows } = await client.query<{ origin: string; status: string; count: number }>(
    `WITH scoped AS (
       SELECT b.status, COALESCE(c.channel, 'staff') AS origin
         FROM booking_requests b
         LEFT JOIN conversations c ON c.business_id = b.business_id AND c.id = b.conversation_id
        WHERE b.business_id = $1
          AND b.created_at >= $2 AND b.created_at < $3
     )
     SELECT origin, status, count(*)::int AS count
       FROM scoped
      WHERE origin <> 'playground' OR $4::boolean
      GROUP BY origin, status`,
    [params[0], params[1], params[2], params[4]],
  );
  return foldOriginStatus(rows, ['pending_approval', 'confirmed', 'denied', 'cancelled', 'expired']);
}

async function queryFailures(client: PoolClient, params: Params): Promise<FailureCounts> {
  // Tool executions are stored as a JSON string on assistant message metadata. Each step is
  // guarded (string -> valid JSON -> array) inside CASE, which PostgreSQL evaluates in order,
  // so one malformed row cannot fail the whole report.
  const tools = await client.query<{ count: number }>(
    `WITH ${SCOPED_MESSAGES_CTE},
     parsed AS (
       SELECT CASE WHEN jsonb_typeof(metadata->'toolExecutionsJson') = 'string'
                    AND pg_input_is_valid(metadata->>'toolExecutionsJson', 'jsonb')
                   THEN (metadata->>'toolExecutionsJson')::jsonb END AS executions
         FROM scoped_messages
        WHERE role = 'assistant'
     )
     SELECT count(*)::int AS count
       FROM parsed
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(executions) = 'array' THEN executions ELSE '[]'::jsonb END
      ) AS execution
      WHERE execution->>'status' IN ('rejected', 'failed')`,
    params.slice(0, 4),
  );

  // Tenant-wide operational failures (not tied to a conversation channel).
  const webhooks = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM webhook_deliveries
      WHERE business_id = $1 AND status = 'failed'
        AND failed_at >= $2 AND failed_at < $3`,
    params.slice(0, 3),
  );

  // Ingestion jobs have no dedicated failed_at column; a job's last update is the moment it
  // entered `failed` (a retry moves it out of that status).
  const ingestion = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM document_ingestion_jobs
      WHERE business_id = $1 AND status = 'failed'
        AND updated_at >= $2 AND updated_at < $3`,
    params.slice(0, 3),
  );

  return {
    toolActions: tools.rows[0]?.count ?? 0,
    webhookDeliveries: webhooks.rows[0]?.count ?? 0,
    documentIngestion: ingestion.rows[0]?.count ?? 0,
  };
}

/** Reads every section from one read-only snapshot so the totals are mutually consistent. */
export async function readAnalyticsSnapshot(scope: AnalyticsScope): Promise<AnalyticsSnapshot> {
  const params = paramsFor(scope);
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot: AnalyticsSnapshot = {
      conversations: await queryConversations(client, params),
      messages: await queryMessages(client, params),
      ai: await queryAiUsage(client, params),
      leads: await queryLeads(client, params),
      bookings: await queryBookings(client, params),
      failures: await queryFailures(client, params),
    };
    await client.query('COMMIT');
    return snapshot;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
