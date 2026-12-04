// Mobile 02: tenant suspension on the public widget, subscription/plan enforcement (including
// concurrent turns), and tenant isolation with the runtime RLS pilot enabled. Runs against an
// isolated schema with a mocked AI service; skipped unless TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const SITE_A = 'https://shop-a.example';
const SITE_B = 'https://shop-b.example';
const TOKENS_PER_TURN = 18;

test('tenant suspension, subscription plan limits, and tenant isolation are enforced server-side', { skip: !databaseUrl, timeout: 120_000 }, async (t) => {
  // --- Mock AI service. A short delay keeps concurrent turns in flight together; a message
  // containing "fail" simulates a provider outage before any answer.
  let aiCalls = 0;
  const aiServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      if (req.url !== '/api/v1/internal/respond') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ deleted: true, threadId: 'mock' }));
        return;
      }
      aiCalls += 1;
      const message = body.conversation.userMessage;
      if (message.includes('fail')) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unavailable' }));
        return;
      }
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          contractVersion: '1.0', requestId: body.requestId, mode: 'gemini', model: 'mock-model',
          promptVersion: 'respond-v1', grounded: false, status: 'completed',
          answer: `Answer to: ${message}`, citations: [], toolProposals: [],
          usage: { inputTokens: 11, outputTokens: 7, totalTokens: TOKENS_PER_TURN, latencyMs: 5 },
        }));
      }, 150);
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_enforce_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema}`);
  Object.assign(process.env, {
    DATABASE_URL: scopedUrl.toString(),
    AI_SERVICE_URL: `http://127.0.0.1:${aiServer.address().port}`,
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
    WIDGET_SESSION_TTL_SECONDS: '600',
    WIDGET_SESSION_MAX_CONVERSATIONS: '3',
    WIDGET_SESSION_MAX_TURNS: '50',
    // Visitor conversation/message reads run under runtime RLS in this suite.
    TENANT_RLS_RUNTIME_ENABLED: 'true',
  });

  const { postgresPool, runWithTenantRls, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  await useLegacyTenantDefaults();
  const { reserveAiRequest } = await import('../dist/modules/entitlements/entitlements.repository.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  // --- Tenants A (subscribed) and B (unmanaged: no subscription), plus a platform admin.
  const [ownerA, ownerB, adminUser] = [randomUUID(), randomUUID(), randomUUID()];
  const [bizA, bizB] = [randomUUID(), randomUUID()];
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'owner-a@test.local'], [ownerB, 'owner-b@test.local'], [adminUser, 'admin@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta')", [bizA, bizB]);
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`,
    [bizA, bizB, ownerA, ownerB],
  );
  await postgresPool.query(`INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active')`, [adminUser]);

  async function login(email) {
    const res = await fetch(`${api}/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'StrongPassword123!' }),
    });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  }
  const asOwnerA = await login('owner-a@test.local');
  const asOwnerB = await login('owner-b@test.local');
  const asAdmin = await login('admin@test.local');

  async function call(method, path, headers, body) {
    const res = await fetch(`${api}${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
  const widget = (method, path, { origin, token } = {}, body) => call(method, `/widget${path}`, {
    ...(origin ? { origin } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }, body);
  const errorCode = (res) => res.json?.error?.code;

  async function publishedAssistant(business, headers) {
    const created = await call('POST', `/businesses/${business}/assistants`, headers, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Be helpful.', fallbackMessage: 'Sorry',
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const publish = await call('POST', `/businesses/${business}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, headers, {});
    assert.equal(publish.status, 200);
    return created.json.assistant.id;
  }
  async function installation(business, headers, assistantId, origin, name = 'Site') {
    const res = await call('POST', `/businesses/${business}/widget-installations`, headers, {
      assistantId, name, allowedOrigins: [origin],
    });
    return res;
  }
  async function session(installationId, origin) {
    const res = await widget('POST', '/sessions', { origin }, { installationId });
    return res;
  }
  async function conversation(token, origin) {
    const res = await widget('POST', '/conversations', { origin, token });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.conversation.id;
  }
  const turn = (token, origin, conversationId, content) =>
    widget('POST', `/conversations/${conversationId}/turns`, { origin, token }, { content });

  const assistantA = await publishedAssistant(bizA, asOwnerA);
  const assistantB = await publishedAssistant(bizB, asOwnerB);
  const installA = await installation(bizA, asOwnerA, assistantA, SITE_A);
  assert.equal(installA.status, 201);
  const installB = await installation(bizB, asOwnerB, assistantB, SITE_B);
  assert.equal(installB.status, 201);
  const installAId = installA.json.installation.id;
  const installBId = installB.json.installation.id;

  // --- Subscription for A: active, current period, request limit 3.
  const planId = randomUUID();
  await postgresPool.query(
    `INSERT INTO subscription_plans (id, name, monthly_price_cents, yearly_price_cents, ai_request_limit)
     VALUES ($1, 'Starter', 1000, 10000, 3)`,
    [planId],
  );
  const subscriptionId = randomUUID();
  await postgresPool.query(
    `INSERT INTO tenant_subscriptions (
       id, business_id, plan_id, status, billing_interval, unit_price_cents, currency,
       current_period_start, current_period_end
     ) VALUES ($1, $2, $3, 'active', 'monthly', 1000, 'USD',
               CURRENT_TIMESTAMP - interval '1 day', CURRENT_TIMESTAMP + interval '29 days')`,
    [subscriptionId, bizA, planId],
  );
  const usageA = async () => (await postgresPool.query(
    `SELECT ai_request_count, ai_token_count::int AS ai_token_count FROM tenant_ai_usage_periods WHERE business_id = $1`,
    [bizA],
  )).rows;

  await t.test('concurrent AI turns cannot exceed the plan request limit', async () => {
    // Six turns at once on six different conversations (no shared conversation lease).
    const targets = [];
    for (let i = 0; i < 2; i += 1) {
      const s = await session(installAId, SITE_A);
      assert.equal(s.status, 201, JSON.stringify(s.json));
      for (let j = 0; j < 3; j += 1) {
        targets.push({ token: s.json.session.token, conversationId: await conversation(s.json.session.token, SITE_A) });
      }
    }
    const callsBefore = aiCalls;
    const results = await Promise.all(targets.map((x, i) => turn(x.token, SITE_A, x.conversationId, `question ${i}`)));
    const ok = results.filter((r) => r.status === 201);
    const limited = results.filter((r) => r.status === 429);
    assert.equal(ok.length, 3, JSON.stringify(results.map((r) => [r.status, errorCode(r)])));
    assert.equal(limited.length, 3);
    for (const r of limited) {
      assert.equal(errorCode(r), 'PLAN_AI_REQUEST_LIMIT_EXCEEDED');
    }
    // Rejected turns never reached the AI service.
    assert.equal(aiCalls - callsBefore, 3);
    assert.deepEqual(await usageA(), [{ ai_request_count: 3, ai_token_count: 3 * TOKENS_PER_TURN }]);
  });

  let tokenA;
  let conversationA;
  await t.test('failed AI calls refund the request; the token limit blocks once remaining budget cannot cover reservation', async () => {
    await postgresPool.query('UPDATE subscription_plans SET ai_request_limit = NULL, ai_token_limit = 3660 WHERE id = $1', [planId]);
    const s = await session(installAId, SITE_A);
    tokenA = s.json.session.token;
    conversationA = await conversation(tokenA, SITE_A);

    const failed = await turn(tokenA, SITE_A, conversationA, 'please fail');
    assert.ok(failed.status >= 500, `expected AI failure, got ${failed.status}`);
    assert.deepEqual(await usageA(), [{ ai_request_count: 3, ai_token_count: 54 }]);

    // 54 + ~3576 <= 3660: allowed, usage becomes 72; after setting limit to 3600, remaining budget cannot cover another turn.
    assert.equal((await turn(tokenA, SITE_A, conversationA, 'one more')).status, 201);
    await postgresPool.query('UPDATE subscription_plans SET ai_token_limit = 3600 WHERE id = $1', [planId]);
    const blocked = await turn(tokenA, SITE_A, conversationA, 'and another');
    assert.equal(blocked.status, 429);
    assert.equal(errorCode(blocked), 'PLAN_AI_TOKEN_LIMIT_EXCEEDED');
    assert.deepEqual(await usageA(), [{ ai_request_count: 4, ai_token_count: 72 }]);
    await postgresPool.query('UPDATE subscription_plans SET ai_token_limit = NULL WHERE id = $1', [planId]);
  });

  await t.test('inactive or lapsed subscriptions stop AI turns and new widget sessions on every channel', async () => {
    await postgresPool.query(`UPDATE tenant_subscriptions SET status = 'suspended' WHERE id = $1`, [subscriptionId]);
    const visitorTurn = await turn(tokenA, SITE_A, conversationA, 'hello');
    assert.equal(visitorTurn.status, 403);
    assert.equal(errorCode(visitorTurn), 'SUBSCRIPTION_INACTIVE');
    const bootstrap = await session(installAId, SITE_A);
    assert.equal(bootstrap.status, 403);
    assert.equal(errorCode(bootstrap), 'SUBSCRIPTION_INACTIVE');

    // Staff playground turns are metered by the same core.
    const staffConversation = await call('POST', `/businesses/${bizA}/conversations`, asOwnerA, { assistantId: assistantA });
    assert.equal(staffConversation.status, 201, JSON.stringify(staffConversation.json));
    const staffTurn = await call('POST', `/businesses/${bizA}/conversations/${staffConversation.json.conversation.id}/turns`, asOwnerA, { content: 'hi' });
    assert.equal(staffTurn.status, 403);
    assert.equal(errorCode(staffTurn), 'SUBSCRIPTION_INACTIVE');

    // Active status but the paid period ended without renewal.
    await postgresPool.query(
      `UPDATE tenant_subscriptions SET status = 'active',
         current_period_start = CURRENT_TIMESTAMP - interval '40 days',
         current_period_end = CURRENT_TIMESTAMP - interval '10 days' WHERE id = $1`,
      [subscriptionId],
    );
    assert.equal(errorCode(await turn(tokenA, SITE_A, conversationA, 'hello')), 'SUBSCRIPTION_INACTIVE');

    // A grace period keeps a past_due tenant serviceable; a new period starts a fresh counter.
    await postgresPool.query(
      `UPDATE tenant_subscriptions SET status = 'past_due',
         current_period_start = CURRENT_TIMESTAMP - interval '1 hour',
         current_period_end = CURRENT_TIMESTAMP - interval '1 minute',
         grace_period_ends_at = CURRENT_TIMESTAMP + interval '3 days' WHERE id = $1`,
      [subscriptionId],
    );
    assert.equal((await turn(tokenA, SITE_A, conversationA, 'hello again')).status, 201);
    const periods = await usageA();
    assert.equal(periods.length, 2);
    assert.ok(periods.some((p) => p.ai_request_count === 1 && p.ai_token_count === TOKENS_PER_TURN));
  });

  await t.test('tenant isolation: cross-tenant tokens see nothing; RLS hides other tenants rows', async () => {
    const s = await session(installBId, SITE_B);
    const tokenB = s.json.session.token;
    const crossRead = await widget('GET', `/conversations/${conversationA}`, { origin: SITE_B, token: tokenB });
    assert.equal(crossRead.status, 404);
    const crossMessages = await widget('GET', `/conversations/${conversationA}/messages`, { origin: SITE_B, token: tokenB });
    assert.equal(crossMessages.status, 404);

    // Visitor reads run under runtime RLS here and still work for the owner.
    const own = await widget('GET', `/conversations/${conversationA}/messages`, { origin: SITE_A, token: tokenA });
    assert.equal(own.status, 200);
    assert.ok(own.json.messages.length >= 2);

    // Database-level check: under tenant B's RLS context, A's rows do not exist even without a
    // business_id filter in the query.
    const leaked = await runWithTenantRls(bizB, async (client) => ({
      conversations: (await client.query('SELECT id FROM conversations WHERE id = $1', [conversationA])).rowCount,
      usage: (await client.query('SELECT 1 FROM tenant_ai_usage_periods')).rowCount,
    }));
    assert.deepEqual(leaked, { conversations: 0, usage: 0 });
    const ownUsage = await runWithTenantRls(bizA, async (client) => (await client.query('SELECT 1 FROM tenant_ai_usage_periods')).rowCount);
    assert.equal(ownUsage, 2);
  });

  await t.test('the plan widget limit applies to new and re-enabled installations', async () => {
    await postgresPool.query('UPDATE subscription_plans SET widget_limit = 1 WHERE id = $1', [planId]);
    const second = await installation(bizA, asOwnerA, assistantA, 'https://second-a.example', 'Second');
    assert.equal(second.status, 403);
    assert.equal(errorCode(second), 'PLAN_WIDGET_LIMIT_EXCEEDED');

    const disable = await call('PATCH', `/businesses/${bizA}/widget-installations/${installAId}`, asOwnerA, { status: 'disabled' });
    assert.equal(disable.status, 200);
    const replacement = await installation(bizA, asOwnerA, assistantA, 'https://second-a.example', 'Second');
    assert.equal(replacement.status, 201);
    const reenable = await call('PATCH', `/businesses/${bizA}/widget-installations/${installAId}`, asOwnerA, { status: 'active' });
    assert.equal(reenable.status, 403);
    assert.equal(errorCode(reenable), 'PLAN_WIDGET_LIMIT_EXCEEDED');
  });

  await t.test('unmanaged tenants (no subscription) keep working and are not metered', async () => {
    const s = await session(installBId, SITE_B);
    assert.equal(s.status, 201);
    const conv = await conversation(s.json.session.token, SITE_B);
    assert.equal((await turn(s.json.session.token, SITE_B, conv, 'hi')).status, 201);
    const rows = await postgresPool.query('SELECT 1 FROM tenant_ai_usage_periods WHERE business_id = $1', [bizB]);
    assert.equal(rows.rowCount, 0);
  });

  await t.test('suspending a tenant revokes live visitor sessions and refuses old and new sessions', async () => {
    const s = await session(installBId, SITE_B);
    const tokenB = s.json.session.token;
    const convB = await conversation(tokenB, SITE_B);

    const suspend = await call('POST', `/platform/tenants/${bizB}/suspend`, asAdmin, { reason: 'Billing review' });
    assert.equal(suspend.status, 200, JSON.stringify(suspend.json));

    const live = await postgresPool.query(
      `SELECT count(*)::int AS total FROM visitor_sessions
       WHERE business_id = $1 AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP`,
      [bizB],
    );
    assert.equal(live.rows[0].total, 0);
    const audit = await postgresPool.query(
      `SELECT metadata FROM platform_audit_logs WHERE action = 'tenant.suspended' AND target_id = $1`,
      [bizB],
    );
    assert.ok(audit.rows[0].metadata.revokedVisitorSessionCount >= 1);

    for (const res of [
      await widget('GET', `/conversations/${convB}`, { origin: SITE_B, token: tokenB }),
      await widget('GET', `/conversations/${convB}/messages`, { origin: SITE_B, token: tokenB }),
      await turn(tokenB, SITE_B, convB, 'still there?'),
      await widget('POST', '/conversations', { origin: SITE_B, token: tokenB }),
      await session(installBId, SITE_B),
    ]) {
      assert.equal(res.status, 403);
      assert.equal(errorCode(res), 'TENANT_SUSPENDED');
    }

    // Defense in depth: the AI turn core refuses a suspended tenant even if a caller got past
    // the HTTP layer (for example a session check racing the suspension).
    await assert.rejects(reserveAiRequest(bizB), (error) => error.code === 'TENANT_SUSPENDED');

    // Reactivation does not resurrect revoked tokens; a fresh session works.
    const activate = await call('POST', `/platform/tenants/${bizB}/activate`, asAdmin, { reason: 'Resolved' });
    assert.equal(activate.status, 200, JSON.stringify(activate.json));
    const old = await widget('GET', `/conversations/${convB}`, { origin: SITE_B, token: tokenB });
    assert.equal(old.status, 401);
    assert.equal(errorCode(old), 'VISITOR_SESSION_INVALID');
    assert.equal((await session(installBId, SITE_B)).status, 201);
  });
});
