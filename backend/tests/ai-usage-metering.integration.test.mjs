// Mobile 09: shared tenant AI allowance across channels, per-request usage ledger, refunds,
// idempotency, period reset, tenant isolation and usage reporting. Runs against an isolated
// schema with a mocked AI service; skipped unless TEST_DATABASE_URL is set (local Docker only).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const SITE = 'https://shop.example';
const TURN_TOKENS = { input: 11, output: 7, total: 18 };
// Server price book for the cost assertions: 1 USD and 2 USD per million input/output tokens.
const COST_PER_TURN_MICROS = 11 * 1 + 7 * 2;

test('AI usage metering, shared allowance, refunds, idempotency and reporting', { skip: !databaseUrl, timeout: 180_000 }, async (t) => {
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
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        contractVersion: '1.0', requestId: body.requestId, mode: 'gemini', model: 'mock-model',
        promptVersion: 'respond-v1', grounded: false, status: 'completed',
        answer: `Answer to: ${message}`, citations: [], toolProposals: [],
        usage: { inputTokens: TURN_TOKENS.input, outputTokens: TURN_TOKENS.output, totalTokens: TURN_TOKENS.total, latencyMs: 5 },
      }));
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_usage_${randomUUID().replaceAll('-', '')}`;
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
    WIDGET_SESSION_MAX_CONVERSATIONS: '20',
    WIDGET_SESSION_MAX_TURNS: '200',
    AI_INPUT_COST_MICROS_PER_MILLION_TOKENS: '1000000',
    AI_OUTPUT_COST_MICROS_PER_MILLION_TOKENS: '2000000',
  });

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  await useLegacyTenantDefaults();
  const { reserveAiRequest, recordAiTokenUsage, releaseAiRequest } = await import('../dist/modules/entitlements/entitlements.repository.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  const [ownerA, operatorA, ownerB, adminUser] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [bizA, bizB, bizC] = [randomUUID(), randomUUID(), randomUUID()];
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'owner-a@test.local'], [operatorA, 'operator-a@test.local'], [ownerB, 'owner-b@test.local'], [adminUser, 'admin@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta'), ($3, 'Gamma')", [bizA, bizB, bizC]);
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($1, $4, 'operator'), ($2, $5, 'owner')`,
    [bizA, bizB, ownerA, operatorA, ownerB],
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
  const asOperatorA = await login('operator-a@test.local');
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
  const errorCode = (res) => res.json?.error?.code;

  // --- Tenant A: subscribed. Tenant B: subscribed, separate allowance. Tenant C: unmanaged.
  const planId = randomUUID();
  await postgresPool.query(
    `INSERT INTO subscription_plans (id, name, monthly_price_cents, yearly_price_cents, ai_request_limit)
     VALUES ($1, 'Starter', 1000, 10000, 5)`,
    [planId],
  );
  async function subscribe(businessId) {
    const id = randomUUID();
    await postgresPool.query(
      `INSERT INTO tenant_subscriptions (id, business_id, plan_id, status, billing_interval, unit_price_cents, currency,
         current_period_start, current_period_end)
       VALUES ($1, $2, $3, 'active', 'monthly', 1000, 'USD',
               date_trunc('month', CURRENT_TIMESTAMP), date_trunc('month', CURRENT_TIMESTAMP) + interval '1 month')`,
      [id, businessId, planId],
    );
    return id;
  }
  const subA = await subscribe(bizA);
  await subscribe(bizB);

  const counters = async (businessId) => (await postgresPool.query(
    `SELECT period_start, ai_request_count, ai_token_count::int AS ai_token_count
       FROM tenant_ai_usage_periods WHERE business_id = $1 ORDER BY period_start`,
    [businessId],
  )).rows;
  const events = async (businessId) => (await postgresPool.query(
    `SELECT channel, status, input_tokens::int AS input_tokens, output_tokens::int AS output_tokens,
            total_tokens::int AS total_tokens, cost_micros::int AS cost_micros, cache_hit
       FROM tenant_ai_usage_events WHERE business_id = $1 ORDER BY created_at, id`,
    [businessId],
  )).rows;
  const reset = async (businessId) => {
    await postgresPool.query('DELETE FROM tenant_ai_usage_events WHERE business_id = $1', [businessId]);
    await postgresPool.query('DELETE FROM tenant_ai_usage_periods WHERE business_id = $1', [businessId]);
  };
  const turnUsage = { inputTokens: TURN_TOKENS.input, outputTokens: TURN_TOKENS.output, totalTokens: TURN_TOKENS.total };

  await t.test('a real widget turn records channel, input/output tokens and server-computed cost', async () => {
    const created = await call('POST', `/businesses/${bizA}/assistants`, asOwnerA, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Be helpful.', fallbackMessage: 'Sorry',
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal((await call('POST', `/businesses/${bizA}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, asOwnerA, {})).status, 200);
    const install = await call('POST', `/businesses/${bizA}/widget-installations`, asOwnerA, {
      assistantId: created.json.assistant.id, name: 'Site', allowedOrigins: [SITE],
    });
    assert.equal(install.status, 201);
    const session = await call('POST', '/widget/sessions', { origin: SITE }, { installationId: install.json.installation.id });
    assert.equal(session.status, 201, JSON.stringify(session.json));
    const auth = { origin: SITE, authorization: `Bearer ${session.json.session.token}` };
    const conv = await call('POST', '/widget/conversations', auth);
    const convId = conv.json.conversation.id;

    const ok = await call('POST', `/widget/conversations/${convId}/turns`, auth, { content: 'hello there' });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.deepEqual(await events(bizA), [{
      channel: 'visitor', status: 'completed', input_tokens: 11, output_tokens: 7, total_tokens: 18,
      cost_micros: COST_PER_TURN_MICROS, cache_hit: false,
    }]);
    assert.deepEqual((await counters(bizA)).map((r) => [r.ai_request_count, r.ai_token_count]), [[1, 18]]);

    // Failed AI request: refunded, ledger keeps the released row, counters unchanged.
    const failed = await call('POST', `/widget/conversations/${convId}/turns`, auth, { content: 'please fail' });
    assert.ok(failed.status >= 500, `expected AI failure, got ${failed.status}`);
    assert.deepEqual((await counters(bizA)).map((r) => [r.ai_request_count, r.ai_token_count]), [[1, 18]]);
    assert.deepEqual((await events(bizA)).map((e) => e.status), ['completed', 'released']);
  });

  await t.test('widget and mobile share one tenant allowance; concurrent reservations cannot exceed it', async () => {
    await reset(bizA);
    // Limit is 5. Twelve simultaneous reservations alternating channels.
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) => reserveAiRequest(bizA, { channel: i % 2 === 0 ? 'visitor' : 'mobile' })),
    );
    const granted = results.filter((r) => r.status === 'fulfilled');
    const denied = results.filter((r) => r.status === 'rejected');
    assert.equal(granted.length, 5);
    assert.equal(denied.length, 7);
    for (const r of denied) assert.equal(r.reason.code, 'PLAN_AI_REQUEST_LIMIT_EXCEEDED');
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [5]);
    assert.equal((await events(bizA)).length, 5, 'rejected reservations leave no ledger row');
    const channels = new Set((await events(bizA)).map((e) => e.channel));
    assert.deepEqual([...channels].sort(), ['mobile', 'visitor']);

    // A refund on one channel frees capacity for the other.
    await releaseAiRequest(granted[0].value);
    const mobile = await reserveAiRequest(bizA, { channel: 'mobile' });
    assert.ok(mobile);
    await assert.rejects(reserveAiRequest(bizA, { channel: 'visitor' }), (e) => e.code === 'PLAN_AI_REQUEST_LIMIT_EXCEEDED');
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [5]);
  });

  await t.test('concurrent token-budget reservations cannot overshoot entitlement; settling releases unused budget', async () => {
    await reset(bizA);
    await postgresPool.query('UPDATE subscription_plans SET ai_request_limit = NULL, ai_token_limit = 1000 WHERE id = $1', [planId]);
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) =>
          reserveAiRequest(bizA, { channel: i % 2 === 0 ? 'visitor' : 'mobile', tokenBudget: 400 }),
        ),
      );
      const granted = results.filter((r) => r.status === 'fulfilled');
      const denied = results.filter((r) => r.status === 'rejected');
      assert.equal(granted.length, 2, 'only 2 x 400 = 800 fits inside 1000');
      assert.equal(denied.length, 10);
      for (const r of denied) assert.equal(r.reason.code, 'PLAN_AI_TOKEN_LIMIT_EXCEEDED');

      // Settling one reservation with 50 actual tokens releases the unused 350 tokens.
      await recordAiTokenUsage(granted[0].value, { inputTokens: 30, outputTokens: 20, totalTokens: 50 });
      // Remaining: 1000 - 50 (used) - 400 (in-flight) = 550 >= 400 -> one more 400-token reservation fits.
      const third = await reserveAiRequest(bizA, { channel: 'visitor', tokenBudget: 400 });
      assert.ok(third);
      // Remaining: 1000 - 50 - 400 - 400 = 150 < 400 -> rejected.
      await assert.rejects(
        reserveAiRequest(bizA, { channel: 'mobile', tokenBudget: 400 }),
        (e) => e.code === 'PLAN_AI_TOKEN_LIMIT_EXCEEDED',
      );
      // Releasing an in-flight reservation returns its 400-token budget.
      await releaseAiRequest(granted[1].value);
      const fourth = await reserveAiRequest(bizA, { channel: 'mobile', tokenBudget: 400 });
      assert.ok(fourth);
    } finally {
      await postgresPool.query('UPDATE subscription_plans SET ai_request_limit = 5, ai_token_limit = NULL WHERE id = $1', [planId]);
    }
  });

  await t.test('record and release are exactly-once; failed requests are refunded', async () => {
    await reset(bizA);
    const a = await reserveAiRequest(bizA, { channel: 'mobile' });
    await recordAiTokenUsage(a, turnUsage);
    await recordAiTokenUsage(a, turnUsage);
    assert.deepEqual((await counters(bizA)).map((r) => [r.ai_request_count, r.ai_token_count]), [[1, 18]], 'a repeated record adds nothing');
    await releaseAiRequest(a);
    assert.deepEqual((await counters(bizA)).map((r) => [r.ai_request_count, r.ai_token_count]), [[1, 18]], 'a completed request cannot be refunded');

    const b = await reserveAiRequest(bizA, { channel: 'visitor' });
    await releaseAiRequest(b);
    await releaseAiRequest(b);
    await recordAiTokenUsage(b, turnUsage);
    assert.deepEqual((await counters(bizA)).map((r) => [r.ai_request_count, r.ai_token_count]), [[1, 18]], 'double release / record after release change nothing');
    assert.deepEqual((await events(bizA)).map((e) => [e.channel, e.status]), [['mobile', 'completed'], ['visitor', 'released']]);

    // A cache hit counts as a request with no tokens.
    const c = await reserveAiRequest(bizA, { channel: 'visitor' });
    await recordAiTokenUsage(c, { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheHit: true });
    const last = (await events(bizA)).at(-1);
    assert.deepEqual([last.status, last.total_tokens, last.cache_hit], ['completed', 0, true]);
    // A bare numeric total still works (legacy callers) and parts never exceed the total.
    const d = await reserveAiRequest(bizA, { channel: 'visitor' });
    await recordAiTokenUsage(d, 10);
    await recordAiTokenUsage(await reserveAiRequest(bizA, { channel: 'visitor' }), { inputTokens: 9, outputTokens: 9, totalTokens: 1 });
    const rows = await events(bizA);
    assert.equal(rows.at(-2).total_tokens, 10);
    assert.equal(rows.at(-1).total_tokens, 18, 'total never below input + output');
  });

  await t.test('a duplicate in-flight turn is not double-counted; finished or abandoned keys can be retried', async () => {
    await reset(bizA);
    const key = `${randomUUID()}:turn-1`;
    const first = await reserveAiRequest(bizA, { channel: 'mobile', inFlightKey: key });
    await assert.rejects(reserveAiRequest(bizA, { channel: 'mobile', inFlightKey: key }), (e) => e.code === 'AI_REQUEST_IN_PROGRESS');
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [1]);

    // Retry after a refund reserves again (the first attempt consumed no allowance).
    await releaseAiRequest(first);
    const retry = await reserveAiRequest(bizA, { channel: 'mobile', inFlightKey: key });
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [1]);

    // Parallel duplicates: exactly one wins.
    const dupKey = `${randomUUID()}:turn-2`;
    const dup = await Promise.allSettled(Array.from({ length: 4 }, () => reserveAiRequest(bizA, { channel: 'visitor', inFlightKey: dupKey })));
    assert.equal(dup.filter((r) => r.status === 'fulfilled').length, 1);
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [2]);

    // A reservation abandoned by a crash is reaped and refunded when the same key comes back.
    await postgresPool.query(`UPDATE tenant_ai_usage_events SET created_at = created_at - interval '1 hour' WHERE id = $1`, [retry.eventId]);
    const reaped = await reserveAiRequest(bizA, { channel: 'mobile', inFlightKey: key });
    assert.ok(reaped);
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [2], 'stale request refunded then re-reserved');
    assert.equal((await events(bizA)).filter((e) => e.status === 'released').length, 2, 'the refunded retry and the reaped reservation');
  });

  await t.test('billing periods are independent: a new period resets the allowance and old rows are kept', async () => {
    await reset(bizA);
    await postgresPool.query(
      `UPDATE tenant_subscriptions SET current_period_start = CURRENT_TIMESTAMP - interval '40 days',
         current_period_end = CURRENT_TIMESTAMP + interval '2 days' WHERE id = $1`,
      [subA],
    );
    const old = await reserveAiRequest(bizA, { channel: 'visitor' });
    await recordAiTokenUsage(old, turnUsage);
    for (let i = 0; i < 4; i += 1) await reserveAiRequest(bizA, { channel: 'mobile' });
    await assert.rejects(reserveAiRequest(bizA, { channel: 'mobile' }), (e) => e.code === 'PLAN_AI_REQUEST_LIMIT_EXCEEDED');

    // Renewal: the subscription moves to the next period, which starts a fresh allowance.
    await postgresPool.query(
      `UPDATE tenant_subscriptions SET current_period_start = CURRENT_TIMESTAMP - interval '1 day',
         current_period_end = CURRENT_TIMESTAMP + interval '29 days' WHERE id = $1`,
      [subA],
    );
    const fresh = await reserveAiRequest(bizA, { channel: 'visitor' });
    const rows = await counters(bizA);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.ai_request_count), [5, 1], 'previous period untouched; new period starts at zero');

    // Usage summary reports the current period, the reset instant and period history.
    const summary = (await call('GET', `/businesses/${bizA}/analytics/usage`, asOwnerA)).json.usage;
    assert.equal(summary.period.requests, 1);
    assert.equal(summary.period.remainingRequests, 4);
    assert.equal(summary.history.length, 2);
    assert.equal(summary.subscription.resetsAt, summary.subscription.periodEnd);
    // A refund of an old-period reservation only touches its own period.
    await releaseAiRequest(old).catch(() => undefined);
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [5, 1]);
    await releaseAiRequest(fresh);
    assert.deepEqual((await counters(bizA)).map((r) => r.ai_request_count), [5, 0]);
  });

  await t.test('suspended subscriptions and tenants are refused; unmanaged tenants are not metered', async () => {
    await reset(bizA);
    await postgresPool.query(`UPDATE tenant_subscriptions SET status = 'suspended' WHERE id = $1`, [subA]);
    await assert.rejects(reserveAiRequest(bizA, { channel: 'mobile' }), (e) => e.code === 'SUBSCRIPTION_INACTIVE');
    assert.equal((await events(bizA)).length, 0);
    const summary = await call('GET', `/businesses/${bizA}/analytics/usage`, asOwnerA);
    assert.equal(summary.status, 200);
    assert.equal(summary.json.usage.subscription.serviceable, false);
    await postgresPool.query(`UPDATE tenant_subscriptions SET status = 'active' WHERE id = $1`, [subA]);

    await postgresPool.query(`UPDATE businesses SET status = 'suspended' WHERE id = $1`, [bizA]);
    await assert.rejects(reserveAiRequest(bizA, { channel: 'visitor' }), (e) => e.code === 'TENANT_SUSPENDED');
    await postgresPool.query(`UPDATE businesses SET status = 'active' WHERE id = $1`, [bizA]);

    assert.equal(await reserveAiRequest(bizC, { channel: 'mobile' }), null, 'unmanaged tenant is not metered');
    assert.equal((await events(bizC)).length, 0);
  });

  await t.test('cross-channel analytics add up and match the enforcement counters', async () => {
    await reset(bizA);
    for (const channel of ['visitor', 'visitor', 'mobile']) {
      await recordAiTokenUsage(await reserveAiRequest(bizA, { channel }), turnUsage);
    }
    await releaseAiRequest(await reserveAiRequest(bizA, { channel: 'mobile' }));
    const inFlight = await reserveAiRequest(bizA, { channel: 'mobile' });

    const owner = (await call('GET', `/businesses/${bizA}/analytics/usage`, asOwnerA)).json.usage;
    assert.equal(owner.channels.byChannel.widget.requests, 2);
    assert.equal(owner.channels.byChannel.widget.totalTokens, 36);
    assert.equal(owner.channels.byChannel.mobile.requests, 2, 'completed + in-flight');
    assert.equal(owner.channels.byChannel.mobile.inputTokens, 11);
    assert.equal(owner.channels.byChannel.mobile.outputTokens, 7);
    assert.equal(owner.channels.total.requests, 4);
    assert.equal(owner.channels.total.totalTokens, 54);
    assert.equal(owner.channels.inFlightRequests, 1);
    assert.equal(owner.channels.refundedRequests, 1);
    assert.equal(owner.period.requests, owner.channels.total.requests, 'ledger total equals the enforcement counter');
    assert.equal(owner.period.tokens, owner.channels.total.totalTokens);
    assert.equal(owner.period.unattributedRequests, 0);
    assert.deepEqual(owner.channels.total.cost, { configured: true, micros: 3 * COST_PER_TURN_MICROS, usd: (3 * COST_PER_TURN_MICROS) / 1e6 });
    assert.equal(owner.channels.byChannel.widget.cost.micros, 2 * COST_PER_TURN_MICROS);
    assert.equal(owner.limits.aiRequests, 5);
    assert.equal(owner.period.remainingRequests, 1);
    await releaseAiRequest(inFlight);

    // Operators read counts but not cost; the response never echoes client-controlled input.
    const operator = (await call('GET', `/businesses/${bizA}/analytics/usage`, asOperatorA)).json.usage;
    assert.equal(operator.channels.total.totalTokens, 54);
    assert.equal(operator.channels.total.cost, undefined);
    assert.equal(operator.channels.byChannel.widget.cost, undefined);

    // Usage that predates the ledger (no events) is reported as unattributed, not invented.
    await postgresPool.query(`UPDATE tenant_ai_usage_periods SET ai_request_count = ai_request_count + 2, ai_token_count = ai_token_count + 7 WHERE business_id = $1`, [bizA]);
    const legacy = (await call('GET', `/businesses/${bizA}/analytics/usage`, asOwnerA)).json.usage;
    assert.deepEqual([legacy.period.unattributedRequests, legacy.period.unattributedTokens], [2, 7]);
  });

  await t.test('tenant isolation and platform-admin reporting', async () => {
    // Tenant B has its own allowance and sees none of tenant A's usage.
    await recordAiTokenUsage(await reserveAiRequest(bizB, { channel: 'mobile' }), turnUsage);
    const own = (await call('GET', `/businesses/${bizB}/analytics/usage`, asOwnerB)).json.usage;
    assert.equal(own.channels.total.requests, 1);
    assert.equal(own.channels.byChannel.widget.requests, 0);
    const cross = await call('GET', `/businesses/${bizA}/analytics/usage`, asOwnerB);
    assert.ok(cross.status === 403 || cross.status === 404, `cross-tenant read returned ${cross.status}`);
    assert.equal(cross.json?.usage, undefined);
    assert.equal((await call('GET', `/businesses/${bizA}/analytics/usage`, {})).status, 401);

    // Platform admin sees both tenants; a tenant owner cannot use the platform route.
    assert.equal((await call('GET', '/platform/ai-usage/channels', asOwnerA)).status, 403);
    const all = (await call('GET', '/platform/ai-usage/channels', asAdmin)).json;
    assert.ok(all.tenants.some((x) => x.businessId === bizA) && all.tenants.some((x) => x.businessId === bizB));
    assert.equal(all.channels.byChannel.mobile.requests, 2, "one completed mobile turn per tenant");
    assert.equal(all.channels.byChannel.widget.requests, 2);
    const onlyB = (await call('GET', `/platform/ai-usage/channels?businessId=${bizB}`, asAdmin)).json;
    assert.deepEqual(onlyB.tenants.map((x) => x.businessId), [bizB]);
    assert.equal(onlyB.channels.total.requests, 1);
    assert.equal(onlyB.channels.total.cost.micros, COST_PER_TURN_MICROS);
    for (const bad of ['?businessId=nope', '?from=garbage', '?extra=1', '?from=2020-01-01&to=2026-01-01']) {
      assert.equal((await call('GET', `/platform/ai-usage/channels${bad}`, asAdmin)).status, 400, bad);
    }
    // The ledger table is tenant-scoped by RLS policy and cascades with its tenant.
    const policy = await postgresPool.query(`SELECT 1 FROM pg_policies WHERE schemaname = $1 AND tablename = 'tenant_ai_usage_events'`, [schema]);
    assert.equal(policy.rowCount, 1);
  });

  assert.ok(aiCalls >= 2);
});
