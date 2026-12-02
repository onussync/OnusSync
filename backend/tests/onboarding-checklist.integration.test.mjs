import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const separator = pair.indexOf('=');
    if (separator > 0) {
      cookies[pair.slice(0, separator)] = pair.slice(separator + 1);
    }
  }
  return cookies;
}

test('self-service registration, tenant isolation, and 8-step launch checklist', {
  skip: !databaseUrl,
  timeout: 45_000,
}, async (t) => {
  const schema = `onussync_onboard_test_${randomUUID().replaceAll('-', '')}`;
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
      if (closeDatabasePool) {
        await closeDatabasePool();
      }
      if (schemaCreated) {
        await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      }
    } finally {
      await observer.end();
    }
  });

  await observer.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;

  const scopedUrl = new URL(databaseUrl);
  const originalOptions = scopedUrl.searchParams.get('options') ?? '';
  scopedUrl.searchParams.set('options', `${originalOptions} -c search_path=${schema},pg_catalog`.trim());

  Object.assign(process.env, {
    PORT: '3000',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    AI_SERVICE_URL: 'http://127.0.0.1:8001',
    AI_SERVICE_TIMEOUT_MS: '5000',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
    DATABASE_URL: scopedUrl.href,
    DATABASE_CONNECTION_TIMEOUT_MS: '2000',
    DATABASE_IDLE_TIMEOUT_MS: '1000',
    DATABASE_QUERY_TIMEOUT_MS: '5000',
    AUTH_SESSION_TTL_MS: '60000',
    AUTH_LOGIN_MAX_ATTEMPTS: '5',
    AUTH_LOGIN_WINDOW_MS: '60000',
    AUTH_LOGIN_LOCKOUT_MS: '60000',
    REDIS_ENABLED: 'false',
  });

  const postgresModule = await import('../dist/integrations/database/postgres.js');
  closeDatabasePool = postgresModule.closeDatabasePool;
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { app } = await import('../dist/app.js');

  await runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // 1. Register first customer -> creates user, isolated business, owner membership, and active session
  const regA = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'owner-a@example.test',
      displayName: 'Owner A',
      businessName: 'Tenant A Studio',
      password: 'secure-demo-password-123',
      timezone: 'Asia/Kolkata',
    }),
  });
  assert.equal(regA.status, 201);
  const regABody = await regA.json();
  assert.equal(regABody.user.email, 'owner-a@example.test');
  assert.equal(regABody.memberships.length, 1);
  assert.equal(regABody.memberships[0].businessName, 'Tenant A Studio');
  assert.equal(regABody.memberships[0].role, 'owner');
  const cookiesA = extractCookies(regA);
  assert.ok(cookiesA.onussync_session);
  assert.ok(cookiesA.onussync_csrf);
  const cookieHeaderA = `onussync_session=${cookiesA.onussync_session}; onussync_csrf=${cookiesA.onussync_csrf}`;
  const businessIdA = regABody.memberships[0].businessId;

  // Duplicate email is rejected with 409
  const dupReg = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'OWNER-A@EXAMPLE.TEST',
      displayName: 'Dup',
      businessName: 'Dup Biz',
      password: 'secure-demo-password-123',
    }),
  });
  assert.equal(dupReg.status, 409);

  // 2. Register second customer -> isolated tenant B
  const regB = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'owner-b@example.test',
      displayName: 'Owner B',
      businessName: 'Tenant B Studio',
      password: 'secure-demo-password-456',
    }),
  });
  assert.equal(regB.status, 201);
  const cookiesB = extractCookies(regB);
  const cookieHeaderB = `onussync_session=${cookiesB.onussync_session}; onussync_csrf=${cookiesB.onussync_csrf}`;

  // Tenant B cannot read Tenant A's launch checklist
  const crossTenantRes = await fetch(`${baseUrl}/api/v1/businesses/${businessIdA}/launch-checklist`, {
    headers: { cookie: cookieHeaderB },
  });
  assert.equal(crossTenantRes.status, 403);

  // 3. Tenant A's initial launch checklist: only step 1 (account_created) is complete
  const checklist1 = await fetch(`${baseUrl}/api/v1/businesses/${businessIdA}/launch-checklist`, {
    headers: { cookie: cookieHeaderA },
  });
  assert.equal(checklist1.status, 200);
  const c1Body = await checklist1.json();
  assert.equal(c1Body.totalCount, 8);
  assert.equal(c1Body.completedCount, 1);
  assert.equal(c1Body.isLive, false);
  assert.equal(c1Body.steps[0].key, 'account_created');
  assert.equal(c1Body.steps[0].completed, true);
  assert.equal(c1Body.steps[1].key, 'business_configured');
  assert.equal(c1Body.steps[1].completed, false);

  // 4. Configure business profile -> step 2 (business_configured) becomes complete
  const patchBiz = await fetch(`${baseUrl}/api/v1/businesses/${businessIdA}`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      cookie: cookieHeaderA,
      'x-csrf-token': cookiesA.onussync_csrf,
    },
    body: JSON.stringify({
      description: 'AI engagement demo tenant',
      contactEmail: 'hello@tenanta.example',
    }),
  });
  assert.equal(patchBiz.status, 200);

  const checklist2 = await fetch(`${baseUrl}/api/v1/businesses/${businessIdA}/launch-checklist`, {
    headers: { cookie: cookieHeaderA },
  });
  assert.equal(checklist2.status, 200);
  const c2Body = await checklist2.json();
  assert.equal(c2Body.completedCount, 2);
  assert.equal(c2Body.steps[1].completed, true);

  // 5. Logout and re-login with the registered credentials -> session & workspace preserved
  const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: 'POST',
    headers: {
      cookie: cookieHeaderA,
      'x-csrf-token': cookiesA.onussync_csrf,
    },
  });
  assert.equal(logoutRes.status, 200);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'owner-a@example.test',
      password: 'secure-demo-password-123',
    }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.memberships[0].businessId, businessIdA);
  const loginCookies = extractCookies(loginRes);
  const loginCookieHeader = `onussync_session=${loginCookies.onussync_session}; onussync_csrf=${loginCookies.onussync_csrf}`;

  // 6. Populate steps 3..7 in the isolated test schema and verify all 8 steps + isLive === true
  const assistantId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO assistants (business_id) VALUES ($1) RETURNING id`,
      [businessIdA],
    )
  ).rows[0].id;

  const assistantVersionId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO assistant_versions (
         assistant_id, business_id, version_number, status, published_at,
         display_name, welcome_message, system_instructions, language, tone, fallback_message, model_settings
       ) VALUES (
         $1, $2, 1, 'published', CURRENT_TIMESTAMP, 'Demo Bot', 'Hello!', 'Help visitors.', 'en', 'friendly', 'Sorry!',
         '{"temperature":0.2,"maxOutputTokens":512,"maxContextMessages":10}'::jsonb
       ) RETURNING id`,
      [assistantId, businessIdA],
    )
  ).rows[0].id;

  const docId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO documents (business_id, title, visibility, status)
       VALUES ($1, 'FAQ', 'public', 'ready') RETURNING id`,
      [businessIdA],
    )
  ).rows[0].id;

  const docVerId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO document_versions (
         document_id, business_id, version_number, status,
         source_filename, mime_type, source_type, byte_size, char_count, content_sha256, content_text, indexed_at
       ) VALUES ($1, $2, 1, 'ready', 'faq.md', 'text/markdown', 'markdown', 12, 12, $3, 'Hello world.', CURRENT_TIMESTAMP)
       RETURNING id`,
      [docId, businessIdA, 'a'.repeat(64)],
    )
  ).rows[0].id;

  await postgresModule.postgresPool.query(
    `UPDATE documents SET active_version_id = $1 WHERE id = $2`,
    [docVerId, docId],
  );

  const installId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO widget_installations (business_id, assistant_id, name, status, allowed_origins)
       VALUES ($1, $2, 'Main Site', 'active', ARRAY['https://ai.tuneonus.com']) RETURNING id`,
      [businessIdA, assistantId],
    )
  ).rows[0].id;

  const visitorSessionId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO visitor_sessions (business_id, installation_id, token_hash, origin, expires_at)
       VALUES ($1, $2, $3, 'https://ai.tuneonus.com', CURRENT_TIMESTAMP + interval '1 hour') RETURNING id`,
      [businessIdA, installId, 'b'.repeat(64)],
    )
  ).rows[0].id;

  const convId = (
    await postgresModule.postgresPool.query(
      `INSERT INTO conversations (business_id, assistant_id, assistant_version_id, channel, status, visitor_session_id, retain_until)
       VALUES ($1, $2, $3, 'visitor', 'active', $4, CURRENT_TIMESTAMP + interval '90 days') RETURNING id`,
      [businessIdA, assistantId, assistantVersionId, visitorSessionId],
    )
  ).rows[0].id;

  await postgresModule.postgresPool.query(
    `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content)
     VALUES ($1, $2, 1, 'assistant', 'Hi! How can I help you today?')`,
    [businessIdA, convId],
  );

  const checklistFinal = await fetch(`${baseUrl}/api/v1/businesses/${businessIdA}/launch-checklist`, {
    headers: { cookie: loginCookieHeader },
  });
  assert.equal(checklistFinal.status, 200);
  const finalBody = await checklistFinal.json();
  assert.equal(finalBody.completedCount, 8);
  assert.equal(finalBody.totalCount, 8);
  assert.equal(finalBody.isLive, true);
  assert.ok(finalBody.steps.every((step) => step.completed === true));
});

