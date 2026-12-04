// Web SDK integration tests against an isolated PostgreSQL schema.
// Covers: publicAppId resolution, origin allowlist, session creation, access-token checks,
// refresh rotation, reuse detection, concurrent refresh replay, logout, cross-tenant isolation,
// conversation history pagination, message sending + idempotency, handoff + return-to-ai,
// rate limits, 16KB body limit, CORS/security headers, and zero secret leakage in logs.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test('live Web SDK API (/api/v1/web/*)', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 180_000 }, async (t) => {
  const schema = `onussync_test_web_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  // Mock AI service for message turns.
  const aiServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const payload = raw ? JSON.parse(raw) : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        contractVersion: '1.0',
        requestId: payload.requestId ?? randomUUID(),
        mode: 'mock',
        model: 'mock',
        promptVersion: 'respond-v1',
        grounded: true,
        status: 'completed',
        answer: `AI reply to: ${payload.conversation?.userMessage ?? 'hello'}`,
        citations: [],
        toolProposals: [],
        usage: { inputTokens: 10, outputTokens: 12, totalTokens: 22, latencyMs: 1 },
      }));
    });
  });
  aiServer.listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));
  const aiPort = aiServer.address().port;

  Object.assign(process.env, {
    DATABASE_URL: withSearchPath(databaseUrl, schema),
    AI_SERVICE_URL: `http://127.0.0.1:${aiPort}`,
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
    MOBILE_ACCESS_TOKEN_TTL_SECONDS: '900',
    MOBILE_REFRESH_TOKEN_TTL_SECONDS: '86400',
    WIDGET_SESSIONS_PER_INSTALLATION_PER_HOUR: '10',
  });

  const logged = [];
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => { logged.push(args.map(String).join(' ')); original(...args); };
  }

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  await useLegacyTenantDefaults();
  const { app } = await import('../dist/app.js');

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  const webApi = `${root}/web`;

  const call = async (url, method, body, headers = {}) => {
    const res = await fetch(url, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, text };
  };
  const sha256 = (value) => createHash('sha256').update(value).digest('hex');

  // --- Fixtures: Tenant A (active), Tenant B (active), Tenant S (suspended) ---
  const [bizA, bizB, bizS] = [randomUUID(), randomUUID(), randomUUID()];
  const [asstA, asstB, asstS] = [randomUUID(), randomUUID(), randomUUID()];
  const [verA, verB, verS] = [randomUUID(), randomUUID(), randomUUID()];
  const [appA, appB, appDisabled, appS] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const publicAppA = 'wa_tenantA_web_app_0001';
  const publicAppB = 'wa_tenantB_web_app_0002';
  const publicAppDisabled = 'wa_disabled_web_app_003';
  const publicAppS = 'wa_suspended_web_app_04';
  const originA = 'https://app.tenant-a.example';
  const originB = 'https://app.tenant-b.example';

  for (const [id, name, status] of [[bizA, 'Tenant A', 'active'], [bizB, 'Tenant B', 'active'], [bizS, 'Tenant S', 'suspended']]) {
    await postgresPool.query(`INSERT INTO businesses (id, name, status) VALUES ($1, $2, $3)`, [id, name, status]);
  }
  for (const [asstId, bizId, verId, name] of [
    [asstA, bizA, verA, 'Assistant A'],
    [asstB, bizB, verB, 'Assistant B'],
    [asstS, bizS, verS, 'Assistant S'],
  ]) {
    await postgresPool.query(
      `INSERT INTO assistants (id, business_id, location_id) VALUES ($1, $2, NULL)`,
      [asstId, bizId],
    );
    await postgresPool.query(
      `INSERT INTO assistant_versions (
         id, business_id, assistant_id, version_number, status, published_at, display_name,
         system_instructions, welcome_message, fallback_message, model_settings,
         language, tone, allowed_knowledge_scopes
       )
       VALUES (
         $1, $2, $3, 1, 'published', CURRENT_TIMESTAMP, $4,
         'Be helpful.', 'Welcome!', 'Sorry, I could not help with that.',
         '{"temperature":0.2,"maxOutputTokens":512,"maxContextMessages":10}'::jsonb,
         'en', 'friendly', ARRAY['public']
       )`,
      [verId, bizId, asstId, name],
    );
  }

  for (const [id, bizId, asstId, pubId, origins, status] of [
    [appA, bizA, asstA, publicAppA, [originA], 'active'],
    [appB, bizB, asstB, publicAppB, [originB], 'active'],
    [appDisabled, bizA, asstA, publicAppDisabled, [originA], 'disabled'],
    [appS, bizS, asstS, publicAppS, [originA], 'active'],
  ]) {
    await postgresPool.query(
      `INSERT INTO web_apps (id, business_id, assistant_id, public_app_id, name, allowed_origins, status)
       VALUES ($1, $2, $3, $4, 'Web App', $5, $6)`,
      [id, bizId, asstId, pubId, origins, status],
    );
  }

  // 1. CORS & Security headers + Origin validation
  const preflight = await call(`${webApi}/sessions`, 'OPTIONS', undefined, { origin: originA });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), originA);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
  assert.equal(preflight.headers.get('cache-control'), 'no-store');
  assert.match(preflight.headers.get('vary') ?? '', /Origin/i);

  // Missing Origin rejected
  const missingOrigin = await call(`${webApi}/config?publicAppId=${publicAppA}`, 'GET');
  assert.equal(missingOrigin.status, 403);
  assert.equal(missingOrigin.body.error.code, 'WEB_ORIGIN_DENIED');

  // Unauthorized & malformed Origin rejected
  const badOrigin = await call(`${webApi}/config?publicAppId=${publicAppA}`, 'GET', undefined, { origin: 'https://evil.example' });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.body.error.code, 'WEB_ORIGIN_DENIED');

  const malformedOrigin = await call(`${webApi}/config?publicAppId=${publicAppA}`, 'GET', undefined, { origin: `${originA}/path` });
  assert.equal(malformedOrigin.status, 403);
  assert.equal(malformedOrigin.body.error.code, 'WEB_ORIGIN_DENIED');

  // Invalid / unknown publicAppId rejected
  const invalidPub = await call(`${webApi}/config?publicAppId=invalid`, 'GET', undefined, { origin: originA });
  assert.equal(invalidPub.status, 400);
  const unknownPub = await call(`${webApi}/config?publicAppId=wa_unknownapp12345678`, 'GET', undefined, { origin: originA });
  assert.equal(unknownPub.status, 404);

  // Disabled app & suspended tenant rejected
  const disabledRes = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppDisabled }, { origin: originA });
  assert.equal(disabledRes.status, 403);
  assert.equal(disabledRes.body.error.code, 'WEB_APP_DISABLED');

  const suspendedRes = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppS }, { origin: originA });
  assert.equal(suspendedRes.status, 403);
  assert.equal(suspendedRes.body.error.code, 'TENANT_SUSPENDED');

  // 2. Valid Config & Session creation (no internal IDs exposed)
  const cfg = await call(`${webApi}/config?publicAppId=${publicAppA}`, 'GET', undefined, { origin: originA });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.publicAppId, publicAppA);
  assert.equal(cfg.body.assistant.displayName, 'Assistant A');
  assert.equal(cfg.body.businessId, undefined);
  assert.equal(cfg.body.assistantId, undefined);

  const sessA = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppA }, { origin: originA });
  assert.equal(sessA.status, 201);
  assert.match(sessA.body.accessToken, /^owa_[A-Za-z0-9_-]{43}$/);
  assert.match(sessA.body.refreshToken, /^owr_[A-Za-z0-9_-]{43}$/);
  const tokenA1 = sessA.body.accessToken;
  const refreshA1 = sessA.body.refreshToken;
  const opId1 = sessA.body.refreshOperationId;

  // Verify DB stores hashes only, never raw tokens
  const dbSess = await postgresPool.query(`SELECT access_token_hash, refresh_token_hash FROM web_sessions WHERE id = $1`, [sessA.body.sessionId]);
  assert.equal(dbSess.rows[0].access_token_hash, sha256(tokenA1));
  assert.equal(dbSess.rows[0].refresh_token_hash, sha256(refreshA1));

  // Wrong origin or invalid token rejected
  const wrongOriginAuth = await call(`${webApi}/conversations`, 'GET', undefined, {
    origin: originB,
    authorization: `Bearer ${tokenA1}`,
  });
  assert.equal(wrongOriginAuth.status, 403);

  const invalidTokenAuth = await call(`${webApi}/conversations`, 'GET', undefined, {
    origin: originA,
    authorization: 'Bearer owa_invalidtoken',
  });
  assert.equal(invalidTokenAuth.status, 401);
  assert.equal(invalidTokenAuth.body.error.code, 'WEB_SESSION_REQUIRED');

  // Expired access token rejected with WEB_SESSION_EXPIRED
  const sessExpired = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppA }, { origin: originA });
  assert.equal(sessExpired.status, 201);
  await postgresPool.query(
    `UPDATE web_sessions
        SET created_at = CURRENT_TIMESTAMP - INTERVAL '20 minutes',
            access_expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute'
      WHERE id = $1`,
    [sessExpired.body.sessionId],
  );
  const expiredAuth = await call(`${webApi}/conversations`, 'GET', undefined, {
    origin: originA,
    authorization: `Bearer ${sessExpired.body.accessToken}`,
  });
  assert.equal(expiredAuth.status, 401);
  assert.equal(expiredAuth.body.error.code, 'WEB_SESSION_EXPIRED');

  // 3. Refresh rotation, idempotent replay, and reuse detection
  const ref1 = await call(
    `${webApi}/sessions/refresh`,
    'POST',
    { publicAppId: publicAppA, refreshToken: refreshA1 },
    { origin: originA, 'x-refresh-operation-id': opId1 },
  );
  assert.equal(ref1.status, 200);
  assert.notEqual(ref1.body.accessToken, tokenA1);
  assert.notEqual(ref1.body.refreshToken, refreshA1);

  // Idempotent replay with same X-Refresh-Operation-Id returns exact same pair
  const refReplay = await call(
    `${webApi}/sessions/refresh`,
    'POST',
    { publicAppId: publicAppA, refreshToken: refreshA1 },
    { origin: originA, 'x-refresh-operation-id': opId1 },
  );
  assert.equal(refReplay.status, 200);
  assert.equal(refReplay.body.accessToken, ref1.body.accessToken);
  assert.equal(refReplay.body.refreshToken, ref1.body.refreshToken);

  // Reuse WITHOUT valid operation ID revokes entire session family
  const reuseRes = await call(
    `${webApi}/sessions/refresh`,
    'POST',
    { publicAppId: publicAppA, refreshToken: refreshA1 },
    { origin: originA },
  );
  assert.equal(reuseRes.status, 401);
  assert.equal(reuseRes.body.error.code, 'WEB_REFRESH_TOKEN_INVALID');

  // New access token from ref1 is now revoked too
  const revokedUse = await call(`${webApi}/conversations`, 'GET', undefined, {
    origin: originA,
    authorization: `Bearer ${ref1.body.accessToken}`,
  });
  assert.equal(revokedUse.status, 401);

  // 4. Fresh session for conversation, history, message, handoff, and cross-tenant checks
  const sessA2 = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppA }, { origin: originA });
  assert.equal(sessA2.status, 201);
  const tokenA = sessA2.body.accessToken;
  const headersA = { origin: originA, authorization: `Bearer ${tokenA}` };

  const sessB = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppB }, { origin: originB });
  assert.equal(sessB.status, 201);
  const headersB = { origin: originB, authorization: `Bearer ${sessB.body.accessToken}` };

  // Create 2 conversations for pagination test
  const c1 = await call(`${webApi}/conversations`, 'POST', {}, { ...headersA, 'idempotency-key': 'c1' });
  assert.equal(c1.status, 201);
  const c1Replay = await call(`${webApi}/conversations`, 'POST', {}, { ...headersA, 'idempotency-key': 'c1' });
  assert.equal(c1Replay.status, 200);
  assert.equal(c1Replay.body.conversation.id, c1.body.conversation.id);

  const c2 = await call(`${webApi}/conversations`, 'POST', {}, { ...headersA, 'idempotency-key': 'c2' });
  assert.equal(c2.status, 201);

  // Paginated history
  const page1 = await call(`${webApi}/conversations?limit=1`, 'GET', undefined, headersA);
  assert.equal(page1.status, 200);
  assert.equal(page1.body.conversations.length, 1);
  assert.ok(page1.body.nextCursor);

  const page2 = await call(`${webApi}/conversations?limit=1&cursor=${encodeURIComponent(page1.body.nextCursor)}`, 'GET', undefined, headersA);
  assert.equal(page2.status, 200);
  assert.equal(page2.body.conversations.length, 1);
  assert.notEqual(page2.body.conversations[0].id, page1.body.conversations[0].id);

  // Cross-tenant isolation: Tenant B cannot access Tenant A's conversation
  const crossGet = await call(`${webApi}/conversations/${c1.body.conversation.id}`, 'GET', undefined, headersB);
  assert.equal(crossGet.status, 404);
  const crossMsg = await call(`${webApi}/conversations/${c1.body.conversation.id}/messages`, 'GET', undefined, headersB);
  assert.equal(crossMsg.status, 404);

  // Cross-session same-tenant isolation: another anonymous session for Tenant A cannot access c1
  const sessA3 = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppA }, { origin: originA });
  assert.equal(sessA3.status, 201);
  const crossSessionGet = await call(`${webApi}/conversations/${c1.body.conversation.id}`, 'GET', undefined, {
    origin: originA,
    authorization: `Bearer ${sessA3.body.accessToken}`,
  });
  assert.equal(crossSessionGet.status, 404);

  // Message send + idempotency
  const msg1 = await call(
    `${webApi}/conversations/${c1.body.conversation.id}/messages`,
    'POST',
    { content: 'Hello AI' },
    { ...headersA, 'idempotency-key': 'm1' },
  );
  assert.equal(msg1.status, 201, JSON.stringify(msg1.body));
  assert.equal(msg1.body.mode, 'ai');
  assert.equal(msg1.body.idempotentReplay, false);
  assert.match(msg1.body.assistantMessage.content, /AI reply to: Hello AI/);

  const msg1Replay = await call(
    `${webApi}/conversations/${c1.body.conversation.id}/messages`,
    'POST',
    { content: 'Hello AI' },
    { ...headersA, 'idempotency-key': 'm1' },
  );
  assert.equal(msg1Replay.status, 200);
  assert.equal(msg1Replay.body.idempotentReplay, true);

  // Sequence-based message pagination
  const msgsPage = await call(`${webApi}/conversations/${c1.body.conversation.id}/messages?afterSequence=1&limit=10`, 'GET', undefined, headersA);
  assert.equal(msgsPage.status, 200);
  assert.equal(msgsPage.body.messages.length, 1);
  assert.equal(msgsPage.body.messages[0].sequenceNumber, 2);

  // Human handoff + human message + return-to-AI
  const handoff = await call(`${webApi}/conversations/${c1.body.conversation.id}/handoff`, 'POST', { reason: 'Billing' }, headersA);
  assert.equal(handoff.status, 201);
  assert.equal(handoff.body.conversation.status, 'pending_human');

  const humanMsg = await call(
    `${webApi}/conversations/${c1.body.conversation.id}/messages`,
    'POST',
    { content: 'Operator question' },
    { ...headersA, 'idempotency-key': 'm2' },
  );
  assert.equal(humanMsg.status, 201);
  assert.equal(humanMsg.body.mode, 'human');
  assert.equal(humanMsg.body.assistantMessage, null);

  const returnAi = await call(`${webApi}/conversations/${c1.body.conversation.id}/handoff/return-to-ai`, 'POST', {}, headersA);
  assert.equal(returnAi.status, 200);
  assert.equal(returnAi.body.conversation.status, 'active');

  // 5. 16KB body limit check
  const bigBody = await call(
    `${webApi}/sessions`,
    'POST',
    { publicAppId: publicAppA, extra: 'x'.repeat(20_000) },
    { origin: originA },
  );
  assert.equal(bigBody.status, 413);

  // 6. Logout revokes session
  const logoutRes = await call(`${webApi}/logout`, 'POST', {}, headersA);
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.body.revoked, true);

  const afterLogout = await call(`${webApi}/conversations`, 'GET', undefined, headersA);
  assert.equal(afterLogout.status, 401);

  // Hourly session quota (rate limit) check: fill remaining slots up to 10, then expect 429
  let hitQuota = false;
  for (let i = 0; i < 10; i += 1) {
    const res = await call(`${webApi}/sessions`, 'POST', { publicAppId: publicAppA }, { origin: originA });
    if (res.status === 429) {
      hitQuota = true;
      assert.equal(res.body.error.code, 'RATE_LIMIT_EXCEEDED');
      break;
    }
    assert.equal(res.status, 201);
  }
  assert.equal(hitQuota, true);

  // 7. No raw tokens or internal secrets in logs
  const allLogs = logged.join('\n');
  assert.equal(allLogs.includes(tokenA1), false);
  assert.equal(allLogs.includes(refreshA1), false);
  assert.equal(allLogs.includes(tokenA), false);
  assert.equal(allLogs.includes('test-internal-auth-secret'), false);
});
