import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

// Known fixture window: 2026-10-01T00:00Z (inclusive) .. 2026-11-01T00:00Z (exclusive).
const FROM = '2026-10-01T00:00:00Z';
const TO_EXCLUSIVE = '2026-11-01T00:00:00Z';
const IN_RANGE = '2026-10-10T12:00:00Z';
const BEFORE_RANGE = '2026-09-15T12:00:00Z';

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const sep = pair.indexOf('=');
    if (sep > 0) cookies[pair.slice(0, sep)] = pair.slice(sep + 1);
  }
  return cookies;
}

test('tenant analytics summary matches a known fixture dataset and isolates tenants', {
  skip: !databaseUrl,
  timeout: 45_000,
}, async (t) => {
  const schema = `onussync_analytics_test_${randomUUID().replaceAll('-', '')}`;
  const observer = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 2000,
    query_timeout: 5000,
    statement_timeout: 5000,
  });
  let closeDatabasePool;
  let schemaCreated = false;

  t.after(async () => {
    try {
      if (closeDatabasePool) await closeDatabasePool();
      if (schemaCreated) await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await observer.end();
    }
  });

  await observer.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;

  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema},public`);
  process.env.DATABASE_URL = scopedUrl.toString();
  process.env.NODE_ENV = 'test';
  process.env.AI_INTERNAL_AUTH_SECRET = 'test-internal-auth-secret-at-least-32-chars';

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { closeDatabasePool: closePool, postgresPool } = await import('../dist/integrations/database/postgres.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');

  closeDatabasePool = closePool;
  await runMigrations();
  const db = (sql, params = []) => postgresPool.query(sql, params);
  const one = async (sql, params) => (await db(sql, params)).rows[0].id;

  // ---------- users and tenants ----------
  const passwordHash = await hashPassword('StrongPass123!');
  async function createUser(email) {
    const id = await one(`INSERT INTO users (email, display_name) VALUES ($1, 'Test User') RETURNING id`, [email]);
    await db(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`, [id, passwordHash]);
    return id;
  }
  const ownerA = await createUser('owner-a@analytics.test');
  const operatorA = await createUser('operator-a@analytics.test');
  const ownerB = await createUser('owner-b@analytics.test');
  const bizA = await one(`INSERT INTO businesses (name) VALUES ('Analytics Biz A') RETURNING id`);
  const bizB = await one(`INSERT INTO businesses (name) VALUES ('Analytics Biz B') RETURNING id`);
  await db(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`, [bizA, ownerA]);
  await db(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'operator')`, [bizA, operatorA]);
  await db(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`, [bizB, ownerB]);

  // ---------- fixture helpers ----------
  async function createAssistant(bizId) {
    const assistantId = await one(`INSERT INTO assistants (business_id) VALUES ($1) RETURNING id`, [bizId]);
    const versionId = await one(
      `INSERT INTO assistant_versions (
         business_id, assistant_id, version_number, status, display_name, welcome_message,
         system_instructions, fallback_message, language, tone, model_settings, allowed_tools,
         allowed_knowledge_scopes, knowledge_location_scope, published_at
       ) VALUES (
         $1, $2, 1, 'published', 'Concierge', 'Hello', 'Help guests.', 'Fallback', 'en', 'professional',
         '{"temperature":0.2,"maxOutputTokens":512,"maxContextMessages":10}'::jsonb,
         ARRAY[]::text[], ARRAY['public']::text[], 'business_wide', CURRENT_TIMESTAMP
       ) RETURNING id`,
      [bizId, assistantId],
    );
    return { assistantId, versionId };
  }

  async function createConversation(bizId, assistant, { channel, status = 'active', createdAt, deleted = false }) {
    return one(
      `INSERT INTO conversations (
         business_id, assistant_id, assistant_version_id, channel, status, created_at,
         retain_until, deleted_at
       ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz + interval '1 year', $7)
       RETURNING id`,
      [bizId, assistant.assistantId, assistant.versionId, channel, status, createdAt, deleted ? createdAt : null],
    );
  }

  const sequence = new Map();
  async function addMessage(bizId, conversationId, role, metadata = {}, createdAt = IN_RANGE) {
    const next = (sequence.get(conversationId) ?? 0) + 1;
    sequence.set(conversationId, next);
    await db(
      `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [bizId, conversationId, next, role, `Private ${role} message text`, JSON.stringify(metadata), createdAt],
    );
  }

  function aiMeta({ mode = 'gemini', status = 'completed', grounded = false, input = 0, output = 0, latency = 0, cacheLayer = null, tools = null }) {
    return {
      mode,
      model: mode === 'mock' ? 'mock' : 'gemini-3.5-flash-lite',
      promptVersion: 'respond-v1',
      grounded,
      aiStatus: status,
      requestId: randomUUID(),
      inputTokens: input,
      outputTokens: output,
      totalTokens: input + output,
      latencyMs: latency,
      cacheHit: cacheLayer !== null,
      cacheLayer,
      citationsJson: null,
      toolExecutionsJson: tools === null ? null : typeof tools === 'string' ? tools : JSON.stringify(tools),
    };
  }

  async function createLead(bizId, { source, conversationId = null, status = 'new', createdAt = IN_RANGE }) {
    return one(
      `INSERT INTO leads (business_id, conversation_id, contact_name, contact_email, consent_granted,
                          consent_text, source, status, created_at)
       VALUES ($1, $2, 'Priya Secret', 'priya.secret@example.com', true, 'Consent text.', $3, $4, $5)
       RETURNING id`,
      [bizId, conversationId, source, status, createdAt],
    );
  }

  async function createSlot(bizId) {
    const resourceId = await one(
      `INSERT INTO appointment_resources (business_id, name, service_type) VALUES ($1, 'Desk', 'Tour') RETURNING id`,
      [bizId],
    );
    const slotId = await one(
      `INSERT INTO appointment_slots (business_id, resource_id, starts_at, ends_at, capacity)
       VALUES ($1, $2, NOW() + interval '1 day', NOW() + interval '1 day 30 minutes', 10) RETURNING id`,
      [bizId, resourceId],
    );
    return { resourceId, slotId };
  }

  async function createBooking(bizId, slot, { conversationId = null, status = 'pending_approval', createdAt = IN_RANGE }) {
    await db(
      `INSERT INTO booking_requests (business_id, resource_id, slot_id, conversation_id, customer_name,
                                     customer_email, consent_granted, status, created_at)
       VALUES ($1, $2, $3, $4, 'Arun Secret', 'arun.secret@example.com', true, $5, $6)`,
      [bizId, slot.resourceId, slot.slotId, conversationId, status, createdAt],
    );
  }

  async function createWebhookDelivery(bizId, { status, at }) {
    const endpointId = await one(
      `INSERT INTO webhook_endpoints (business_id, name, url, event_types)
       VALUES ($1, $2, 'https://receiver.example.test/hook', ARRAY['lead.created']) RETURNING id`,
      [bizId, `Endpoint ${randomUUID()}`],
    );
    const eventId = await one(
      `INSERT INTO webhook_events (business_id, event_type, aggregate_type, aggregate_id, payload_json)
       VALUES ($1, 'lead.created', 'lead', $2, '{}'::jsonb) RETURNING id`,
      [bizId, randomUUID()],
    );
    await db(
      `INSERT INTO webhook_deliveries (business_id, event_id, endpoint_id, status, failed_at, succeeded_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [bizId, eventId, endpointId, status, status === 'failed' ? at : null, status === 'succeeded' ? at : null],
    );
  }

  async function createIngestionJob(bizId, { status, at }) {
    const documentId = await one(
      `INSERT INTO documents (business_id, title, visibility, status) VALUES ($1, 'Doc', 'public', 'uploaded') RETURNING id`,
      [bizId],
    );
    const versionId = await one(
      `INSERT INTO document_versions (document_id, business_id, version_number, source_filename, mime_type,
                                      source_type, byte_size, char_count, content_sha256, content_text)
       VALUES ($1, $2, 1, 'doc.txt', 'text/plain', 'txt', 4, 4, $3, 'text') RETURNING id`,
      [documentId, bizId, 'a'.repeat(64)],
    );
    await db(
      `INSERT INTO document_ingestion_jobs (business_id, document_id, document_version_id, status,
                                            last_error, completed_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [bizId, documentId, versionId, status, status === 'failed' ? 'Synthetic failure.' : null, status === 'completed' ? at : null, at],
    );
  }

  // ---------- Business A fixture (expected values are derived in the comments) ----------
  const assistantA = await createAssistant(bizA);
  const v1 = await createConversation(bizA, assistantA, { channel: 'visitor', status: 'active', createdAt: IN_RANGE });
  const v2 = await createConversation(bizA, assistantA, { channel: 'visitor', status: 'closed', createdAt: IN_RANGE });
  const v3 = await createConversation(bizA, assistantA, { channel: 'visitor', status: 'pending_human', createdAt: IN_RANGE });
  const v4 = await createConversation(bizA, assistantA, { channel: 'visitor', createdAt: BEFORE_RANGE });
  const v5Deleted = await createConversation(bizA, assistantA, { channel: 'visitor', createdAt: IN_RANGE, deleted: true });
  const p1 = await createConversation(bizA, assistantA, { channel: 'playground', createdAt: IN_RANGE });

  // V1: grounded live answer with one executed and one rejected tool, then an exact-cache abstention.
  await addMessage(bizA, v1, 'user');
  await addMessage(bizA, v1, 'assistant', aiMeta({
    grounded: true, input: 100, output: 20, latency: 400,
    tools: [{ toolName: 'request_lead_capture', status: 'executed' }, { toolName: 'request_appointment_booking', status: 'rejected', code: 'SLOT_UNAVAILABLE' }],
  }));
  await addMessage(bizA, v1, 'user');
  await addMessage(bizA, v1, 'assistant', aiMeta({ status: 'abstained', cacheLayer: 'exact' }));
  // V2: mock answer with malformed tool JSON, an operator reply, and an assistant row with no AI metadata.
  await addMessage(bizA, v2, 'user');
  await addMessage(bizA, v2, 'assistant', aiMeta({ mode: 'mock', latency: 5, tools: 'not-json' }));
  await addMessage(bizA, v2, 'operator');
  await addMessage(bizA, v2, 'assistant', {});
  // V3: grounded live answer with a failed tool; handoff requested.
  await addMessage(bizA, v3, 'user');
  await addMessage(bizA, v3, 'assistant', aiMeta({
    grounded: true, input: 200, output: 40, latency: 1000,
    tools: [{ toolName: 'request_human_handoff', status: 'failed' }],
  }));
  await db(
    `INSERT INTO conversation_handoffs (business_id, conversation_id, requested_by_actor_type, reason, created_at)
     VALUES ($1, $2, 'ai', 'Guest asked for a person.', $3)`,
    [bizA, v3, IN_RANGE],
  );
  // V4 started before the window, but one of its messages is inside the window; another is outside.
  await addMessage(bizA, v4, 'user', {}, IN_RANGE);
  await addMessage(bizA, v4, 'assistant', aiMeta({ input: 5000, output: 5000, latency: 9000 }), BEFORE_RANGE);
  // Soft-deleted conversation: everything about it is excluded.
  await addMessage(bizA, v5Deleted, 'user');
  await addMessage(bizA, v5Deleted, 'assistant', aiMeta({ input: 7000, output: 7000, latency: 7000, tools: [{ toolName: 'x', status: 'failed' }] }));
  await db(
    `INSERT INTO conversation_handoffs (business_id, conversation_id, requested_by_actor_type, reason, created_at)
     VALUES ($1, $2, 'visitor', 'Deleted conversation handoff.', $3)`,
    [bizA, v5Deleted, IN_RANGE],
  );
  // Playground: only counted with includePlayground=true.
  await addMessage(bizA, p1, 'user');
  await addMessage(bizA, p1, 'assistant', aiMeta({
    input: 50, output: 10, latency: 900, tools: [{ toolName: 'request_lead_capture', status: 'failed' }],
  }));

  await createLead(bizA, { source: 'tool_proposal', conversationId: v1, status: 'new' }); // visitor
  await createLead(bizA, { source: 'staff', status: 'contacted', createdAt: FROM }); // staff, at inclusive lower bound
  await createLead(bizA, { source: 'tool_proposal', conversationId: p1 }); // playground (via conversation)
  await createLead(bizA, { source: 'playground' }); // playground (declared source)
  await createLead(bizA, { source: 'staff', createdAt: TO_EXCLUSIVE }); // at exclusive upper bound

  const slotA = await createSlot(bizA);
  await createBooking(bizA, slotA, { conversationId: v1, status: 'confirmed' }); // visitor
  await createBooking(bizA, slotA, { status: 'pending_approval' }); // staff
  await createBooking(bizA, slotA, { conversationId: p1 }); // playground
  await createBooking(bizA, slotA, { createdAt: BEFORE_RANGE }); // outside

  await createWebhookDelivery(bizA, { status: 'failed', at: IN_RANGE });
  await createWebhookDelivery(bizA, { status: 'failed', at: BEFORE_RANGE });
  await createWebhookDelivery(bizA, { status: 'succeeded', at: IN_RANGE });
  await createIngestionJob(bizA, { status: 'failed', at: IN_RANGE });
  await createIngestionJob(bizA, { status: 'completed', at: IN_RANGE });

  // ---------- Business B fixture (must never appear in A's numbers) ----------
  const assistantB = await createAssistant(bizB);
  const b1 = await createConversation(bizB, assistantB, { channel: 'visitor', createdAt: IN_RANGE });
  await addMessage(bizB, b1, 'user');
  await addMessage(bizB, b1, 'assistant', aiMeta({ input: 900, output: 99, latency: 3000, tools: [{ toolName: 'x', status: 'rejected' }] }));
  await createLead(bizB, { source: 'visitor', conversationId: b1 });
  await createBooking(bizB, await createSlot(bizB), { conversationId: b1 });
  await createWebhookDelivery(bizB, { status: 'failed', at: IN_RANGE });

  // ---------- HTTP ----------
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function login(email) {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'StrongPass123!' }),
    });
    assert.equal(res.status, 200);
    const cookies = extractCookies(res);
    return `onussync_session=${cookies.onussync_session}; onussync_csrf=${cookies.onussync_csrf}`;
  }
  const ownerACookie = await login('owner-a@analytics.test');
  const operatorACookie = await login('operator-a@analytics.test');
  const ownerBCookie = await login('owner-b@analytics.test');

  const summary = (bizId, cookie, query = `from=${FROM}&to=${TO_EXCLUSIVE}`) =>
    fetch(`${baseUrl}/businesses/${bizId}/analytics/summary?${query.replaceAll('+', '%2B')}`, {
      headers: cookie ? { Cookie: cookie } : {},
    });

  await t.test('default summary excludes playground and matches the fixture', async () => {
    const res = await summary(bizA, ownerACookie);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const { analytics } = await res.json();

    assert.equal(analytics.metricsVersion, 'analytics-v1');
    assert.equal(analytics.businessId, bizA);
    assert.deepEqual(analytics.range, { from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z', timezone: 'UTC' });
    assert.deepEqual(analytics.filters, { includePlayground: false, channels: ['visitor'] });

    assert.deepEqual(analytics.conversations, {
      started: 3,
      byChannel: { visitor: 3 },
      byStatus: { active: 1, pending_human: 1, human_active: 0, closed: 1 },
      handoffsRequested: 1,
    });
    assert.deepEqual(analytics.messages, { user: 5, assistant: 5, operator: 1 });

    const ai = analytics.ai;
    assert.equal(ai.responses, 5);
    assert.deepEqual(ai.byStatus, { completed: 3, abstained: 1 });
    assert.equal(ai.grounded, 2);
    assert.deepEqual(ai.cacheHits, { exact: 1, semantic: 0 });
    assert.deepEqual(ai.byMode, { gemini: 3, mock: 1, unrecorded: 1 });
    assert.deepEqual(ai.tokens, { input: 300, output: 60, total: 360, responsesWithUsage: 4 });
    // Live, uncached samples only: 400 ms and 1000 ms (cache hit, mock, and missing rows excluded).
    assert.deepEqual(ai.latencyMs, { sampleSize: 2, avg: 700, p50: 700, p95: 970, max: 1000 });
    assert.equal(ai.estimatedCostUsd.available, false);
    assert.equal(ai.estimatedCostUsd.value, null);

    assert.deepEqual(analytics.leads, {
      total: 2,
      byOrigin: { visitor: 1, staff: 1 },
      byStatus: { new: 1, contacted: 1, qualified: 0, archived: 0 },
    });
    assert.deepEqual(analytics.bookings, {
      total: 2,
      byOrigin: { visitor: 1, staff: 1 },
      byStatus: { pending_approval: 1, confirmed: 1, denied: 0, cancelled: 0, expired: 0 },
    });
    assert.equal(analytics.failures.toolActions, 2);
    assert.equal(analytics.failures.webhookDeliveries, 1);
    assert.equal(analytics.failures.documentIngestion, 1);
    assert.deepEqual(
      { available: analytics.failures.aiRequests.available, value: analytics.failures.aiRequests.value },
      { available: false, value: null },
    );
  });

  await t.test('includePlayground=true adds playground activity only', async () => {
    const res = await summary(bizA, operatorACookie, `from=${FROM}&to=${TO_EXCLUSIVE}&includePlayground=true`);
    assert.equal(res.status, 200);
    const { analytics } = await res.json();
    assert.deepEqual(analytics.filters.channels, ['visitor', 'playground']);
    assert.equal(analytics.conversations.started, 4);
    assert.deepEqual(analytics.conversations.byChannel, { visitor: 3, playground: 1 });
    assert.deepEqual(analytics.messages, { user: 6, assistant: 6, operator: 1 });
    assert.deepEqual(analytics.ai.tokens, { input: 350, output: 70, total: 420, responsesWithUsage: 5 });
    assert.deepEqual(analytics.ai.latencyMs, { sampleSize: 3, avg: 767, p50: 900, p95: 990, max: 1000 });
    assert.equal(analytics.leads.total, 4);
    assert.deepEqual(analytics.leads.byOrigin, { visitor: 1, staff: 1, playground: 2 });
    assert.equal(analytics.bookings.total, 3);
    assert.equal(analytics.bookings.byOrigin.playground, 1);
    assert.equal(analytics.failures.toolActions, 3);
  });

  await t.test('tenant B sees only its own records', async () => {
    const res = await summary(bizB, ownerBCookie);
    assert.equal(res.status, 200);
    const { analytics } = await res.json();
    assert.equal(analytics.conversations.started, 1);
    assert.deepEqual(analytics.ai.tokens, { input: 900, output: 99, total: 999, responsesWithUsage: 1 });
    assert.equal(analytics.leads.total, 1);
    assert.equal(analytics.bookings.total, 1);
    assert.equal(analytics.failures.toolActions, 1);
    assert.equal(analytics.failures.webhookDeliveries, 1);
    assert.equal(analytics.failures.documentIngestion, 0);
  });

  await t.test('an empty window returns zeros and null latency, not invented values', async () => {
    const res = await summary(bizA, ownerACookie, 'from=2025-01-01&to=2025-01-31&includePlayground=true');
    assert.equal(res.status, 200);
    const { analytics } = await res.json();
    assert.equal(analytics.conversations.started, 0);
    assert.deepEqual(analytics.conversations.byChannel, {});
    assert.deepEqual(analytics.messages, { user: 0, assistant: 0, operator: 0 });
    assert.equal(analytics.ai.responses, 0);
    assert.deepEqual(analytics.ai.tokens, { input: 0, output: 0, total: 0, responsesWithUsage: 0 });
    assert.deepEqual(analytics.ai.latencyMs, { sampleSize: 0, avg: null, p50: null, p95: null, max: null });
    assert.equal(analytics.leads.total, 0);
    assert.deepEqual(analytics.leads.byOrigin, {});
    assert.equal(analytics.bookings.total, 0);
    assert.deepEqual(
      [analytics.failures.toolActions, analytics.failures.webhookDeliveries, analytics.failures.documentIngestion],
      [0, 0, 0],
    );
  });

  await t.test('the response exposes no contact details, message text, or trace identifiers', async () => {
    const res = await summary(bizA, ownerACookie, `from=${FROM}&to=${TO_EXCLUSIVE}&includePlayground=true`);
    const raw = await res.text();
    for (const secret of ['Priya Secret', 'priya.secret@', 'Arun Secret', 'Private user message', 'requestId', 'toolExecutionsJson', 'SLOT_UNAVAILABLE', 'Guest asked']) {
      assert.equal(raw.includes(secret), false, `response leaked "${secret}"`);
    }
  });

  await t.test('authentication and tenant authorization are enforced', async () => {
    const anonymous = await summary(bizA, null);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, 'AUTHENTICATION_REQUIRED');

    const crossTenant = await summary(bizB, ownerACookie);
    assert.equal(crossTenant.status, 403);
    assert.equal((await crossTenant.json()).error.code, 'TENANT_ACCESS_DENIED');

    const unknownBusiness = await summary(randomUUID(), ownerACookie);
    assert.equal(unknownBusiness.status, 403);

    const malformedBusiness = await summary('not-a-uuid', ownerACookie);
    assert.equal(malformedBusiness.status, 400);
  });

  await t.test('invalid query parameters return safe 400 errors', async () => {
    const cases = [
      ['from=2026-10-31&to=2026-10-01', 'INVALID_DATE_RANGE'],
      ['from=2024-01-01&to=2026-10-01', 'INVALID_DATE_RANGE'],
      ['from=2026-02-30', 'VALIDATION_ERROR'],
      ['from=2026-10-01&from=2026-10-02', 'VALIDATION_ERROR'],
      ['includePlayground=1', 'VALIDATION_ERROR'],
      [`businessId=${bizB}`, 'VALIDATION_ERROR'],
    ];
    for (const [query, code] of cases) {
      const res = await summary(bizA, ownerACookie, query);
      assert.equal(res.status, 400, query);
      const body = await res.json();
      assert.equal(body.error.code, code, query);
      assert.equal(JSON.stringify(body).includes('SELECT'), false);
    }
  });
});
