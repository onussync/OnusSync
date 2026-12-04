import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const sep = pair.indexOf('=');
    if (sep > 0) cookies[pair.slice(0, sep)] = pair.slice(sep + 1);
  }
  return cookies;
}

test('live tool proposal execution: consented lead, pending booking, consent guard, idempotency, and cross-location rejection', {
  skip: !databaseUrl,
  timeout: 45_000,
}, async (t) => {
  const schema = `onussync_prop_test_${randomUUID().replaceAll('-', '')}`;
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

  let nextProposals = [];
  const fakeAiServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (req.url === '/api/v1/internal/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', subject: 'onussync-backend' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        contractVersion: '1.0',
        requestId: body.requestId,
        mode: 'gemini',
        model: 'gemini-3.5-flash-lite',
        promptVersion: 'tools-v1',
        grounded: true,
        status: 'completed',
        answer: 'I have submitted your request.',
        citations: [],
        toolProposals: nextProposals,
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, latencyMs: 5 },
      }),
    );
  });
  fakeAiServer.listen(0, '127.0.0.1');
  await once(fakeAiServer, 'listening');
  t.after(() => new Promise((resolve) => fakeAiServer.close(resolve)));

  const aiPort = fakeAiServer.address().port;
  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema},public`);
  process.env.DATABASE_URL = scopedUrl.toString();
  process.env.NODE_ENV = 'test';
  process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiPort}`;
  process.env.AI_INTERNAL_AUTH_SECRET = 'test-internal-auth-secret-at-least-32-chars';

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { closeDatabasePool: closePool, postgresPool } = await import('../dist/integrations/database/postgres.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');

  closeDatabasePool = closePool;
  await runMigrations();
  await useLegacyTenantDefaults();

  const passwordHash = await hashPassword('StrongPass123!');
  const userId = (
    await postgresPool.query(
      `INSERT INTO users (email, display_name) VALUES ('prop-owner@test.local', 'Prop Owner') RETURNING id`,
    )
  ).rows[0].id;
  await postgresPool.query(
    `INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`,
    [userId, passwordHash],
  );
  const bizId = (
    await postgresPool.query(`INSERT INTO businesses (name) VALUES ('Prop Biz') RETURNING id`)
  ).rows[0].id;
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [bizId, userId],
  );
  const locA = (
    await postgresPool.query(
      `INSERT INTO business_locations (business_id, name, timezone) VALUES ($1, 'Loc A', 'UTC') RETURNING id`,
      [bizId],
    )
  ).rows[0].id;
  const locB = (
    await postgresPool.query(
      `INSERT INTO business_locations (business_id, name, timezone) VALUES ($1, 'Loc B', 'UTC') RETURNING id`,
      [bizId],
    )
  ).rows[0].id;

  const assistantId = (
    await postgresPool.query(
      `INSERT INTO assistants (business_id, location_id) VALUES ($1, $2) RETURNING id`,
      [bizId, locA],
    )
  ).rows[0].id;
  await postgresPool.query(
    `INSERT INTO assistant_versions (
       business_id, assistant_id, version_number, status,
       display_name, welcome_message, system_instructions, fallback_message,
       language, tone, model_settings, allowed_tools,
       allowed_knowledge_scopes, knowledge_location_scope, published_at
     ) VALUES (
       $1, $2, 1, 'published',
       'Concierge', 'Hello', 'Help guests.', 'Fallback',
       'en', 'professional', '{"temperature":0.2,"maxOutputTokens":512,"maxContextMessages":10}'::jsonb,
       ARRAY['request_lead_capture','request_appointment_booking']::text[],
       ARRAY['public']::text[], 'assigned_location', CURRENT_TIMESTAMP
     )`,
    [bizId, assistantId],
  );

  const resA = (
    await postgresPool.query(
      `INSERT INTO appointment_resources (business_id, location_id, name, service_type) VALUES ($1, $2, 'Desk A', 'Tour') RETURNING id`,
      [bizId, locA],
    )
  ).rows[0].id;
  const slotA = (
    await postgresPool.query(
      `INSERT INTO appointment_slots (business_id, location_id, resource_id, starts_at, ends_at) VALUES ($1, $2, $3, NOW() + interval '1 day', NOW() + interval '1 day 30 minutes') RETURNING id`,
      [bizId, locA, resA],
    )
  ).rows[0].id;

  const resB = (
    await postgresPool.query(
      `INSERT INTO appointment_resources (business_id, location_id, name, service_type) VALUES ($1, $2, 'Desk B', 'Tour') RETURNING id`,
      [bizId, locB],
    )
  ).rows[0].id;
  const slotB = (
    await postgresPool.query(
      `INSERT INTO appointment_slots (business_id, location_id, resource_id, starts_at, ends_at) VALUES ($1, $2, $3, NOW() + interval '1 day', NOW() + interval '1 day 30 minutes') RETURNING id`,
      [bizId, locB, resB],
    )
  ).rows[0].id;

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'prop-owner@test.local', password: 'StrongPass123!' }),
  });
  const loginJson = await loginRes.json();
  const cookies = extractCookies(loginRes);
  const cookieHeader = `onussync_session=${cookies.onussync_session}; onussync_csrf=${cookies.onussync_csrf}`;
  const csrfToken = loginJson.session.csrfToken;

  const convRes = await fetch(`${baseUrl}/businesses/${bizId}/conversations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ assistantId, channel: 'playground' }),
  });
  assert.equal(convRes.status, 201);
  const convId = (await convRes.json()).conversation.id;

  // 1. Missing independent consent rejects proposal even when LLM claims consent_granted: true
  nextProposals = [
    {
      toolName: 'request_lead_capture',
      argumentsJson: JSON.stringify({
        contact_name: 'No Consent Guest',
        contact_email: 'noconsent@example.com',
        consent_granted: true,
        consent_text: 'LLM fabricated consent',
      }),
    },
  ];
  const noConsentTurn = await fetch(`${baseUrl}/businesses/${bizId}/conversations/${convId}/turns`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ content: 'Save my email noconsent@example.com' }),
  });
  assert.equal(noConsentTurn.status, 201);
  const noConsentJson = await noConsentTurn.json();
  assert.equal(noConsentJson.toolExecutions[0].status, 'rejected');
  assert.equal(noConsentJson.toolExecutions[0].code, 'CONSENT_REQUIRED');
  assert.match(noConsentJson.assistantMessage.content, /CONSENT_REQUIRED/);
  assert.equal((await postgresPool.query('SELECT count(*)::int AS c FROM leads')).rows[0].c, 0);

  // 2. Consented lead + pending booking request + idempotent replay
  nextProposals = [
    {
      toolName: 'request_lead_capture',
      argumentsJson: JSON.stringify({
        contact_name: 'Priya Nair',
        contact_email: 'priya@example.com',
        consent_granted: true,
        consent_text: 'Agreed',
      }),
    },
    {
      toolName: 'request_appointment_booking',
      argumentsJson: JSON.stringify({
        slot_id: slotA,
        customer_name: 'Priya Nair',
        customer_email: 'priya@example.com',
        consent_granted: true,
      }),
    },
  ];
  const turnBody = {
    content: 'Yes, I consent. Please save my contact and request the Tour slot.',
    consent: { granted: true, consentText: 'User checked consent box for lead & booking.' },
  };
  const okTurn = await fetch(`${baseUrl}/businesses/${bizId}/conversations/${convId}/turns`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'turn-prop-1',
    },
    body: JSON.stringify(turnBody),
  });
  assert.equal(okTurn.status, 201);
  const okJson = await okTurn.json();
  assert.equal(okJson.toolExecutions[0].status, 'executed');
  assert.equal(okJson.toolExecutions[0].resourceType, 'lead');
  assert.equal(okJson.toolExecutions[1].status, 'executed');
  assert.equal(okJson.toolExecutions[1].resourceType, 'booking_request');
  assert.equal(okJson.toolExecutions[1].bookingStatus, 'pending_approval');

  const replayTurn = await fetch(`${baseUrl}/businesses/${bizId}/conversations/${convId}/turns`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'turn-prop-1',
    },
    body: JSON.stringify(turnBody),
  });
  assert.equal(replayTurn.status, 200);
  assert.equal((await replayTurn.json()).idempotentReplay, true);
  assert.equal((await postgresPool.query('SELECT count(*)::int AS c FROM leads')).rows[0].c, 1);
  assert.equal((await postgresPool.query('SELECT count(*)::int AS c FROM booking_requests')).rows[0].c, 1);

  // 3. Cross-location slot rejected when conversation is scoped to locA
  nextProposals = [
    {
      toolName: 'request_appointment_booking',
      argumentsJson: JSON.stringify({
        slot_id: slotB,
        customer_name: 'Priya Nair',
        customer_email: 'priya@example.com',
        consent_granted: true,
      }),
    },
  ];
  const crossLocTurn = await fetch(`${baseUrl}/businesses/${bizId}/conversations/${convId}/turns`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({
      content: 'Book slotB',
      consent: { granted: true, consentText: 'User consented.' },
    }),
  });
  assert.equal(crossLocTurn.status, 201);
  const crossLocJson = await crossLocTurn.json();
  assert.equal(crossLocJson.toolExecutions[0].status, 'rejected');
  assert.equal(crossLocJson.toolExecutions[0].code, 'CROSS_LOCATION_FORBIDDEN');
});
