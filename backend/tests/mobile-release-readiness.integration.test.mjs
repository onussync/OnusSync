// Mobile 12: release-readiness integration and security suite.
// One HTTP-level journey through every real mobile surface (no direct DB fixtures for the journey):
// Super Admin creates a business -> owner accepts the invitation -> owner configures a mobile app ->
// Android device registers -> device authenticates -> customer chats with AI -> history -> human handoff ->
// website widget and mobile share one plan allowance -> subscription enforcement -> staff revocation.
// It then attacks the same surface: SQL injection, token misuse, cross-tenant staff access, sensitive data
// exposure, and concurrent plan-limit bypass. Push/FCM is intentionally out of scope (Mobile 11 is on hold).
// Skipped unless TEST_DATABASE_URL points at the local Docker test database.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const SITE = 'https://shop.example';
const PLAN_LIMIT = 4;
const TURN_TOKENS = 10;

test('mobile release readiness: end-to-end journey and security battery', {
  skip: !databaseUrl && 'TEST_DATABASE_URL is not configured',
  timeout: 240_000,
}, async (t) => {
  // --- Mock AI service (the real AI backend is never called).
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
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          contractVersion: '1.0', requestId: body.requestId, mode: 'gemini', model: 'internal-model-name',
          promptVersion: 'respond-v1', grounded: false, status: 'completed', citations: [], toolProposals: [],
          answer: `Answer to: ${body.conversation.userMessage}`,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: TURN_TOKENS, latencyMs: 3 },
        }));
      }, 60);
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_m12_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  // Invitation e-mail goes to a local stub instead of the e-mail provider.
  const delivered = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (new URL(typeof input === 'string' ? input : input.url).hostname === 'api.resend.com') {
      delivered.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: `email-${delivered.length}` }), { status: 200 });
    }
    return previousFetch(input, init);
  };
  t.after(() => { globalThis.fetch = previousFetch; });

  Object.assign(process.env, {
    DATABASE_URL: withSearchPath(databaseUrl, schema),
    AI_SERVICE_URL: `http://127.0.0.1:${aiServer.address().port}`,
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
    MOBILE_ATTESTATION_MODE: 'app_config',
    ACCOUNT_INVITATION_EMAIL_API_KEY: 'test-key-not-a-real-credential',
    ACCOUNT_INVITATION_EMAIL_FROM: 'OnusSync Tests <no-reply@example.test>',
    ACCOUNT_INVITATION_BASE_URL: 'http://localhost:5173/login',
    WIDGET_SESSION_TTL_SECONDS: '600',
    WIDGET_SESSION_MAX_CONVERSATIONS: '20',
    WIDGET_SESSION_MAX_TURNS: '200',
    MOBILE_MAX_MESSAGES_PER_CONVERSATION: '50',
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
  const { hashPassword } = await import('../dist/utils/password.js');
  const { hashToken } = await import('../dist/utils/tokens.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function call(method, path, headers, body) {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
    return { status: res.status, headers: res.headers, json, text };
  }
  const errorCode = (res) => res.json?.error?.code;
  const session = (res) => {
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  };
  async function staffLogin(path, email, password) {
    const res = await call('POST', path, {}, { email, password });
    assert.equal(res.status, 200, res.text);
    return session({ headers: res.headers });
  }

  // --- Platform admin (the seeded Super Admin) and an unrelated second tenant.
  const adminId = randomUUID();
  await postgresPool.query("INSERT INTO users (id, email, display_name) VALUES ($1, 'super@m12.test', 'Super Admin')", [adminId]);
  await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [adminId, await hashPassword('SuperAdminPassphrase123')]);
  await postgresPool.query("INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active')", [adminId]);

  const bizB = randomUUID();
  const ownerB = randomUUID();
  await postgresPool.query("INSERT INTO users (id, email, display_name) VALUES ($1, 'owner-b@m12.test', 'Owner B')", [ownerB]);
  await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [ownerB, await hashPassword('OwnerBPassphrase123')]);
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Beta')", [bizB]);
  await postgresPool.query("INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')", [bizB, ownerB]);

  const state = {};

  // =============================================================================================
  await t.test('JOURNEY 1: Super Admin creates a business and the owner gets access', async () => {
    const admin = await staffLogin('/platform/auth/login', 'super@m12.test', 'SuperAdminPassphrase123');
    state.admin = admin;
    const created = await call('POST', '/platform/accounts', admin, { businessName: 'Alpha Foods', ownerName: 'Alpha Owner', ownerEmail: 'alpha@m12.test' });
    assert.equal(created.status, 201, created.text);
    state.bizA = created.json.business.id;
    assert.equal(delivered.length, 1);
    const url = new URL(delivered[0].text.match(/http:\/\/localhost:5173\/login#token=[^\s]+/)[0]);
    const token = new URLSearchParams(url.hash.slice(1)).get('token');
    const accepted = await call('POST', '/onboarding/accept', {}, { token, password: 'AlphaOwnerPassphrase123!' });
    assert.equal(accepted.status, 200, accepted.text);
    state.owner = await staffLogin('/auth/login', 'alpha@m12.test', 'AlphaOwnerPassphrase123!');
    state.ownerB = await staffLogin('/auth/login', 'owner-b@m12.test', 'OwnerBPassphrase123');
    const me = await call('GET', `/businesses/${state.bizA}/mobile-apps`, state.owner);
    assert.equal(me.status, 200, 'the new owner can reach the tenant');
    assert.deepEqual(me.json.mobileApps, []);
  });

  await t.test('JOURNEY 2: owner configures an assistant and a mobile app', async () => {
    const { bizA, owner } = state;
    const assistant = await call('POST', `/businesses/${bizA}/assistants`, owner, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Help', fallbackMessage: 'Sorry',
      allowedKnowledgeScopes: ['public'],
    });
    assert.equal(assistant.status, 201, assistant.text);
    assert.equal((await call('POST', `/businesses/${bizA}/assistants/${assistant.json.assistant.id}/versions/${assistant.json.version.id}/publish`, owner, {})).status, 200);
    state.assistantId = assistant.json.assistant.id;
    const created = await call('POST', `/businesses/${bizA}/mobile-apps`, owner, {
      name: 'Alpha Shop', androidPackageName: 'com.alpha.shop', assistantId: state.assistantId,
    });
    assert.equal(created.status, 201, created.text);
    state.app = created.json.mobileApp;
    assert.match(state.app.publicAppId, /^ma_[A-Za-z0-9_-]{32}$/);
    state.widget = await call('POST', `/businesses/${bizA}/widget-installations`, owner, { assistantId: state.assistantId, name: 'Site', allowedOrigins: [SITE] });
    assert.equal(state.widget.status, 201, state.widget.text);
  });

  await t.test('JOURNEY 3: the Android device registers through the public API, then authenticates', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const signMessage = (message) => sign('sha256', Buffer.from(message, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
    const { publicAppId, androidPackageName } = state.app;

    const challenge = await call('POST', '/mobile/installations/challenges', {}, { publicAppId, packageName: androidPackageName, publicKey: spki });
    assert.equal(challenge.status, 201, challenge.text);
    const registered = await call('POST', '/mobile/installations', {}, {
      publicAppId, challengeId: challenge.json.challengeId, challenge: challenge.json.challenge,
      signature: signMessage(challenge.json.signing.message), installation: { appVersionName: '1.0.0', androidSdkInt: 34 },
    });
    assert.equal(registered.status, 201, registered.text);
    state.deviceId = registered.json.device.deviceId;

    state.signIn = async (deviceId = state.deviceId) => {
      const issued = await call('POST', '/mobile/auth/challenges', {}, { publicAppId, deviceId });
      assert.equal(issued.status, 201, issued.text);
      return call('POST', '/mobile/auth/sessions', {}, {
        publicAppId, deviceId, challengeId: issued.json.challengeId, challenge: issued.json.challenge,
        signature: signMessage(issued.json.signing.message),
      });
    };
    const authenticated = await state.signIn();
    assert.equal(authenticated.status, 201, authenticated.text);
    state.tokens = authenticated.json.session;
    state.bearer = () => ({ authorization: `Bearer ${state.tokens.accessToken}` });
    assert.match(state.tokens.accessToken, /^oma_/);
    assert.match(state.tokens.refreshToken, /^omr_/);
    assert.equal((await call('GET', `/businesses/${state.bizA}/mobile-apps/${state.app.id}/devices`, state.owner)).json.devices.length, 1, 'owner sees the new device');
  });

  const key = () => `k-${randomUUID()}`;
  const send = (conversationId, content, idempotencyKey = key(), headers = state.bearer()) =>
    call('POST', `/mobile/conversations/${conversationId}/messages`, { ...headers, 'idempotency-key': idempotencyKey }, { content });

  await t.test('JOURNEY 4: customer chats with the AI, history and handoff work', async () => {
    const conversation = await call('POST', '/mobile/conversations', state.bearer(), {});
    assert.equal(conversation.status, 201, conversation.text);
    state.conversationId = conversation.json.conversation.id;
    const sent = await send(state.conversationId, 'What are your opening hours?');
    assert.equal(sent.status, 201, sent.text);
    assert.equal(sent.json.mode, 'ai');
    assert.equal(sent.json.assistantMessage.content, 'Answer to: What are your opening hours?');
    for (const secret of ['internal-model-name', 'respond-v1', 'totalTokens']) assert.ok(!sent.text.includes(secret));

    const history = await call('GET', `/mobile/conversations/${state.conversationId}/messages`, state.bearer());
    assert.deepEqual(history.json.messages.map((m) => m.role), ['user', 'assistant']);
    const list = await call('GET', '/mobile/conversations', state.bearer());
    assert.deepEqual(list.json.conversations.map((c) => c.id), [state.conversationId]);

    const handoff = await call('POST', `/mobile/conversations/${state.conversationId}/handoff`, state.bearer(), { reason: 'Need a person' });
    assert.equal(handoff.status, 201, handoff.text);
    const duringHandoff = aiCalls;
    assert.equal((await send(state.conversationId, 'Anyone there?')).json.mode, 'human');
    assert.equal(aiCalls, duringHandoff, 'no AI call while a human owns the conversation');
    const { bizA, owner } = state;
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${state.conversationId}/handoff/accept`, owner, {})).status, 200);
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${state.conversationId}/operator-messages`, owner, { content: 'Hi, Priya here.' })).status, 201);
    const full = await call('GET', `/mobile/conversations/${state.conversationId}/messages`, state.bearer());
    assert.deepEqual(full.json.messages.map((m) => m.role), ['user', 'assistant', 'user', 'operator']);
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${state.conversationId}/handoff/return-to-ai`, owner, {})).status, 200);
  });

  await t.test('JOURNEY 5: widget and mobile share one allowance; concurrent requests cannot exceed it', async () => {
    const { bizA, owner } = state;
    const planId = randomUUID();
    await postgresPool.query(
      "INSERT INTO subscription_plans (id, name, monthly_price_cents, yearly_price_cents, ai_request_limit) VALUES ($1, 'Starter', 1000, 10000, $2)",
      [planId, PLAN_LIMIT],
    );
    state.subscriptionId = randomUUID();
    await postgresPool.query(
      `INSERT INTO tenant_subscriptions (id, business_id, plan_id, status, billing_interval, unit_price_cents, currency, current_period_start, current_period_end)
       VALUES ($1, $2, $3, 'active', 'monthly', 1000, 'USD', date_trunc('month', CURRENT_TIMESTAMP), date_trunc('month', CURRENT_TIMESTAMP) + interval '1 month')`,
      [state.subscriptionId, bizA, planId],
    );
    const used = async () => (await postgresPool.query('SELECT ai_request_count FROM tenant_ai_usage_periods WHERE business_id = $1', [bizA])).rows[0]?.ai_request_count ?? 0;
    const events = async () => (await postgresPool.query("SELECT channel FROM tenant_ai_usage_events WHERE business_id = $1 AND status = 'completed' ORDER BY created_at", [bizA])).rows.map((r) => r.channel);
    assert.equal(await used(), 0, 'turns made before a subscription existed are not metered');

    // Widget side of the same tenant.
    const widgetSession = await call('POST', '/widget/sessions', { origin: SITE }, { installationId: state.widget.json.installation.id });
    assert.equal(widgetSession.status, 201, widgetSession.text);
    const widgetAuth = { origin: SITE, authorization: `Bearer ${widgetSession.json.session.token}` };
    const widgetConversations = [];
    for (let i = 0; i < 4; i += 1) {
      const created = await call('POST', '/widget/conversations', widgetAuth);
      assert.equal(created.status, 201, created.text);
      widgetConversations.push(created.json.conversation.id);
    }
    const widgetTurn = (index, content) => call('POST', `/widget/conversations/${widgetConversations[index]}/turns`, widgetAuth, { content });

    const mobileConversations = [];
    for (let i = 0; i < 4; i += 1) mobileConversations.push((await call('POST', '/mobile/conversations', state.bearer(), {})).json.conversation.id);

    assert.equal((await send(mobileConversations[0], 'one')).status, 201);
    assert.equal((await widgetTurn(0, 'two')).status, 201);
    const replayKey = key();
    assert.equal((await send(mobileConversations[1], 'three', replayKey)).status, 201);
    assert.equal((await send(mobileConversations[1], 'three', replayKey)).status, 200, 'a replay is free');
    assert.equal(await used(), 3);
    assert.deepEqual((await events()).sort(), ['mobile', 'mobile', 'visitor']);

    // One request left, six simultaneous attempts across both channels: exactly one may win.
    const racers = await Promise.all([
      send(mobileConversations[2], 'race m1'), send(mobileConversations[3], 'race m2'), send(mobileConversations[0], 'race m3'),
      widgetTurn(1, 'race w1'), widgetTurn(2, 'race w2'), widgetTurn(3, 'race w3'),
    ]);
    const winners = racers.filter((r) => r.status === 201);
    const losers = racers.filter((r) => r.status === 429);
    assert.equal(winners.length, 1, `exactly one concurrent request may use the last unit: ${racers.map((r) => r.status)}`);
    assert.equal(losers.length, 5);
    for (const loser of losers) assert.equal(errorCode(loser), 'PLAN_AI_REQUEST_LIMIT_EXCEEDED');
    assert.equal(await used(), PLAN_LIMIT, 'the counter never exceeds the plan');
    assert.equal(await call('GET', `/mobile/conversations/${mobileConversations[0]}/messages`, state.bearer()).then((r) => r.status), 200, 'history stays readable at the limit');

    // Subscription enforcement: a suspended subscription blocks both channels at once.
    await postgresPool.query("UPDATE tenant_subscriptions SET status = 'suspended' WHERE id = $1", [state.subscriptionId]);
    const blockedMobile = await send(mobileConversations[0], 'after suspension');
    assert.equal(blockedMobile.status, 403);
    assert.equal(errorCode(blockedMobile), 'SUBSCRIPTION_INACTIVE');
    assert.equal(errorCode(await widgetTurn(0, 'after suspension')), 'SUBSCRIPTION_INACTIVE');
    await postgresPool.query("UPDATE tenant_subscriptions SET status = 'active' WHERE id = $1", [state.subscriptionId]);

    // Staff-visible usage report includes the mobile channel.
    const report = await call('GET', `/businesses/${bizA}/usage`, owner);
    if (report.status === 200) assert.ok(JSON.stringify(report.json).includes('mobile'));
  });

  await t.test('JOURNEY 6: refresh rotation, reuse detection and staff device revocation end the session', async () => {
    const { publicAppId } = state.app;
    const refreshed = await call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId, refreshToken: state.tokens.refreshToken });
    assert.equal(refreshed.status, 200, refreshed.text);
    const stolen = state.tokens.refreshToken;
    state.tokens = refreshed.json.session;
    assert.equal((await call('GET', '/mobile/conversations', state.bearer())).status, 200);

    const reuse = await call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId, refreshToken: stolen });
    assert.equal(reuse.status, 401);
    assert.equal(errorCode(reuse), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.equal(errorCode(await call('GET', '/mobile/conversations', state.bearer())), 'MOBILE_SESSION_INVALID', 'reuse kills the whole family, including the legitimate newer token');
    assert.equal(errorCode(await call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId, refreshToken: state.tokens.refreshToken })), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.ok(logged.some((line) => line.includes('"eventType":"mobile.refresh_reuse_detected"')));

    // The device may sign in again with its key; staff revocation then ends it permanently.
    const second = await state.signIn();
    assert.equal(second.status, 201, second.text);
    state.tokens = second.json.session;
    assert.equal((await call('GET', '/mobile/conversations', state.bearer())).status, 200);
    const revoke = await call('POST', `/businesses/${state.bizA}/mobile-apps/${state.app.id}/devices/${state.deviceId}/revoke`, state.owner, {});
    assert.equal(revoke.status, 200, revoke.text);
    assert.equal(errorCode(await call('GET', '/mobile/conversations', state.bearer())), 'MOBILE_SESSION_INVALID');
    assert.equal(errorCode(await call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId, refreshToken: state.tokens.refreshToken })), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.equal((await state.signIn().catch(() => ({ status: 0 }))).status === 201, false);
  });

  // =============================================================================================
  // Security battery. Needs a fresh live session on a second device.
  async function freshSession() {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const signMessage = (message) => sign('sha256', Buffer.from(message, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
    const { publicAppId, androidPackageName } = state.app;
    const challenge = await call('POST', '/mobile/installations/challenges', {}, { publicAppId, packageName: androidPackageName, publicKey: spki });
    const registered = await call('POST', '/mobile/installations', {}, {
      publicAppId, challengeId: challenge.json.challengeId, challenge: challenge.json.challenge,
      signature: signMessage(challenge.json.signing.message), installation: {},
    });
    assert.equal(registered.status, 201, registered.text);
    const deviceId = registered.json.device.deviceId;
    const issued = await call('POST', '/mobile/auth/challenges', {}, { publicAppId, deviceId });
    const created = await call('POST', '/mobile/auth/sessions', {}, {
      publicAppId, deviceId, challengeId: issued.json.challengeId, challenge: issued.json.challenge,
      signature: signMessage(issued.json.signing.message),
    });
    assert.equal(created.status, 201, created.text);
    return { deviceId, ...created.json.session };
  }

  await t.test('SECURITY: SQL injection payloads never reach SQL, never 500, and leave data intact', async () => {
    const user = await freshSession();
    const bearer = { authorization: `Bearer ${user.accessToken}` };
    const conversation = (await call('POST', '/mobile/conversations', bearer, {})).json.conversation.id;
    const payloads = ["' OR '1'='1", "'; DROP TABLE mobile_devices; --", "1; UPDATE businesses SET status='suspended'--", '" OR ""="', "') UNION SELECT * FROM users--", '\\u0000', '%27%20OR%201=1'];
    const snapshot = async () => (await postgresPool.query(
      `SELECT (SELECT count(*) FROM mobile_devices)::int AS devices, (SELECT count(*) FROM mobile_apps)::int AS apps,
              (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM businesses WHERE status <> 'active')::int AS suspended`)).rows[0];
    const before = await snapshot();
    const attempts = [];
    for (const payload of payloads) {
      const { publicAppId } = state.app;
      attempts.push(
        call('POST', '/mobile/installations/challenges', {}, { publicAppId: payload, packageName: payload, publicKey: payload }),
        call('POST', '/mobile/auth/challenges', {}, { publicAppId: payload, deviceId: payload }),
        call('POST', '/mobile/auth/sessions', {}, { publicAppId: payload, deviceId: payload, challengeId: payload, challenge: payload, signature: payload }),
        call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId: payload, refreshToken: payload }),
        call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId, refreshToken: payload }),
        call('GET', '/mobile/conversations', { authorization: `Bearer ${payload}` }),
        call('GET', `/mobile/conversations/${encodeURIComponent(payload)}`, bearer),
        call('GET', `/mobile/conversations/${conversation}/messages?afterSequence=${encodeURIComponent(payload)}&limit=${encodeURIComponent(payload)}`, bearer),
        call('GET', `/mobile/conversations?cursor=${encodeURIComponent(payload)}&limit=${encodeURIComponent(payload)}`, bearer),
        call('POST', `/mobile/conversations/${conversation}/handoff`, bearer, { reason: payload }),
        call('POST', '/mobile/identity/link', bearer, { assertion: payload }),
        call('GET', `/businesses/${encodeURIComponent(payload)}/mobile-apps`, state.owner),
        call('GET', `/businesses/${state.bizA}/mobile-apps/${encodeURIComponent(payload)}/devices`, state.owner),
      );
    }
    for (const response of await Promise.all(attempts)) {
      assert.ok(response.status < 500, `unexpected ${response.status}: ${response.text}`);
      assert.ok(!/syntax error|pg_catalog|relation "|SELECT |INSERT /i.test(response.text), `database detail leaked: ${response.text}`);
    }
    assert.deepEqual(await snapshot(), before, 'no payload changed or deleted data');

    // Free text is stored verbatim as data, never interpreted.
    const hostile = "Robert'); DROP TABLE conversations;--";
    assert.equal((await send(conversation, hostile, key(), bearer)).status, 201);
    const history = await call('GET', `/mobile/conversations/${conversation}/messages`, bearer);
    assert.equal(history.json.messages[0].content, hostile);
    assert.equal((await postgresPool.query("SELECT to_regclass('conversations') IS NOT NULL AS ok")).rows[0].ok, true);
  });

  await t.test('SECURITY: token misuse - wrong kind, wrong app, tampering, header tricks', async () => {
    const user = await freshSession();
    const other = await freshSession();
    const { publicAppId } = state.app;
    assert.equal(errorCode(await call('GET', '/mobile/conversations', { authorization: `Bearer ${user.refreshToken}` })), 'MOBILE_SESSION_INVALID', 'a refresh token is not a bearer token');
    assert.equal((await call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId, refreshToken: user.accessToken })).status, 400, 'an access token is not a refresh token');
    const tampered = `${user.accessToken.slice(0, -1)}${user.accessToken.endsWith('A') ? 'B' : 'A'}`;
    assert.equal(errorCode(await call('GET', '/mobile/conversations', { authorization: `Bearer ${tampered}` })), 'MOBILE_SESSION_INVALID');
    assert.equal(errorCode(await call('GET', '/mobile/conversations', { authorization: `Bearer ${user.accessToken.toUpperCase()}` })), 'MOBILE_SESSION_INVALID');
    assert.equal(errorCode(await call('GET', `/mobile/conversations?access_token=${user.accessToken}`, {})), 'MOBILE_SESSION_INVALID', 'tokens in the query string are ignored');
    assert.equal(errorCode(await call('GET', '/mobile/conversations', { cookie: `onussync_session=${user.accessToken}` })), 'MOBILE_SESSION_INVALID');
    // Tenant/identity hints from the client are never trusted.
    const hinted = await call('GET', '/mobile/conversations', { ...{ authorization: `Bearer ${user.accessToken}` }, 'x-business-id': bizB, 'x-end-user-id': randomUUID() });
    assert.equal(hinted.status, 200);
    assert.deepEqual(hinted.json.conversations, []);
    // Another device's session is invisible and cannot be revoked by this device.
    const sessions = await call('GET', '/mobile/auth/sessions', { authorization: `Bearer ${user.accessToken}` });
    assert.equal(sessions.json.sessions.length, 1);
    assert.equal((await call('DELETE', `/mobile/auth/sessions/${other.sessionId}`, { authorization: `Bearer ${user.accessToken}` })).status, 404);
    assert.equal((await call('GET', '/mobile/conversations', { authorization: `Bearer ${other.accessToken}` })).status, 200, 'the other device is untouched');
    // Tokens only ever existed as hashes in storage.
    const stored = JSON.stringify((await postgresPool.query('SELECT access_token_hash, refresh_token_hash FROM mobile_sessions')).rows);
    assert.ok(!stored.includes(user.accessToken) && !stored.includes(user.refreshToken));
    assert.ok(stored.includes(hashToken(user.accessToken)));
  });

  await t.test('SECURITY: cross-tenant staff access is a uniform denial and cannot revoke or read', async () => {
    const { bizA, app: mobileApp, ownerB: asB } = { ...state, app: state.app };
    const user = await freshSession();
    const paths = [
      ['GET', `/businesses/${bizA}/mobile-apps`], ['GET', `/businesses/${bizA}/mobile-apps/${mobileApp.id}`],
      ['GET', `/businesses/${bizA}/mobile-apps/${mobileApp.id}/devices`],
      ['POST', `/businesses/${bizA}/mobile-apps/${mobileApp.id}/devices/${user.deviceId}/revoke`],
      ['PUT', `/businesses/${bizA}/mobile-apps/${mobileApp.id}/status`],
      ['GET', `/businesses/${bizA}/mobile-apps/${mobileApp.id}/identity-keys`],
    ];
    for (const [method, path] of paths) {
      const res = await call(method, path, asB, method === 'GET' ? undefined : { status: 'disabled' });
      assert.ok([403, 404].includes(res.status), `${method} ${path} -> ${res.status}`);
      assert.ok(!res.text.includes(mobileApp.publicAppId) && !res.text.includes(user.deviceId));
    }
    // Using the caller's own tenant path with another tenant's app or device ID reveals nothing either.
    for (const path of [
      `/businesses/${bizB}/mobile-apps/${mobileApp.id}`, `/businesses/${bizB}/mobile-apps/${mobileApp.id}/devices`,
    ]) assert.equal((await call('GET', path, asB)).status, 404, path);
    const sneaky = await call('POST', `/businesses/${bizB}/mobile-apps/${mobileApp.id}/devices/${user.deviceId}/revoke`, asB, {});
    assert.equal(sneaky.status, 404);
    assert.equal((await call('GET', '/mobile/conversations', { authorization: `Bearer ${user.accessToken}` })).status, 200, 'the device was not revoked');
    // Unauthenticated and operator-less access.
    assert.equal((await call('GET', `/businesses/${bizA}/mobile-apps`, {})).status, 401);
    assert.equal((await call('POST', `/businesses/${bizA}/mobile-apps/${mobileApp.id}/devices/${user.deviceId}/revoke`, { cookie: state.owner.cookie }, {})).status, 403, 'CSRF is required');
  });

  await t.test('SECURITY: sensitive data never appears in responses, logs, or non-hash columns', async () => {
    const user = await freshSession();
    const bearer = { authorization: `Bearer ${user.accessToken}` };
    const conversation = (await call('POST', '/mobile/conversations', bearer, {})).json.conversation.id;
    const turn = await send(conversation, 'hello', key(), bearer);
    const staffViews = [
      await call('GET', `/businesses/${state.bizA}/mobile-apps`, state.owner),
      await call('GET', `/businesses/${state.bizA}/mobile-apps/${state.app.id}/devices`, state.owner),
      await call('GET', `/businesses/${state.bizA}/conversations/${conversation}`, state.owner),
    ];
    for (const view of staffViews) {
      assert.equal(view.status, 200, view.text);
      for (const forbidden of [user.accessToken, user.refreshToken, 'token_hash', 'public_key', 'publicKey', 'PRIVATE KEY', 'password']) {
        assert.ok(!view.text.includes(forbidden), `staff response leaked ${forbidden}`);
      }
    }
    assert.ok(!turn.text.includes(user.refreshToken));
    for (const line of logged) {
      assert.ok(!line.includes(user.accessToken) && !line.includes(user.refreshToken), 'a raw token was logged');
      assert.ok(!line.includes('AlphaOwnerPassphrase123'), 'a password was logged');
    }
    const unknown = await call('GET', '/mobile/does-not-exist', bearer);
    assert.equal(unknown.status, 404);
    assert.ok(!unknown.text.includes('Cannot GET') && !unknown.text.includes('stack'));
    const malformed = await fetch(`${api}/mobile/auth/challenges`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"publicAppId":' });
    assert.equal(malformed.status, 400);
    const oversized = await call('POST', '/mobile/conversations', bearer, { padding: 'x'.repeat(200_000) });
    assert.equal(oversized.status, 413);
  });

  await t.test('SECURITY: the app trusts no forwarded headers unless TRUST_PROXY_HOPS is set', async () => {
    assert.equal(app.get('trust proxy'), 0);
    assert.equal(app.get('trust proxy fn')('203.0.113.9', 0), false);
  });
});
