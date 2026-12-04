// Mobile 07: live mobile conversation API against an isolated schema with a mocked AI service.
// Covers token authentication on every request, conversation creation/list/history/pagination,
// message processing through the shared turn engine, cross-tenant and cross-user isolation,
// suspended tenants and disabled apps, plan/usage enforcement, rate limiting, consent, approval
// and handoff behaviour, duplicate-message protection, limits, and secret hygiene.
// Skipped unless TEST_DATABASE_URL is set (local Docker test database only).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const LEAD_CONSENT = { granted: true, consentText: 'Yes, you may contact me.', scope: ['lead_capture'] };
const BOOKING_CONSENT = { granted: true, consentText: 'Yes, book it for me.', scope: ['appointment_booking'] };
const TOKENS_PER_TURN = 10;

test('live mobile conversations', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 240_000 }, async (t) => {
  // --- Mock AI service: the "model" proposes tools from keywords in the user message.
  const respondCalls = [];
  const resumeCalls = [];
  const decode = (req) => {
    const payload = (req.headers.authorization ?? '').split(' ')[1]?.split('.')[1];
    return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).delegation : null;
  };
  const aiServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      const base = {
        contractVersion: '1.0', requestId: body?.requestId, mode: 'gemini', model: 'internal-model-name',
        promptVersion: 'respond-v1', grounded: false, status: 'completed', citations: [],
        usage: { inputTokens: 5, outputTokens: 5, totalTokens: TOKENS_PER_TURN, latencyMs: 3 },
      };
      if (req.url === '/api/v1/internal/respond/resume') {
        resumeCalls.push({ body, delegation: decode(req) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...base, answer: 'Your booking is confirmed.', toolProposals: [] }));
        return;
      }
      if (req.url === '/api/v1/internal/respond') {
        respondCalls.push({ body, delegation: decode(req) });
        const message = body.conversation.userMessage;
        if (message.includes('boom')) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'AI_FAILED', message: 'upstream failure' } }));
          return;
        }
        const toolProposals = [];
        let pendingInterrupt = null;
        if (message.includes('lead')) {
          toolProposals.push({ toolName: 'request_lead_capture', argumentsJson: JSON.stringify({ contact_name: 'Mia Mobile', contact_email: 'mia@example.com', consent_granted: true }) });
        }
        const bookMatch = /book ([0-9a-f-]{36})/.exec(message);
        if (bookMatch) {
          toolProposals.push({ toolName: 'request_appointment_booking', argumentsJson: JSON.stringify({ slot_id: bookMatch[1], customer_name: 'Mia Mobile', customer_email: 'mia@example.com', consent_granted: true }) });
          pendingInterrupt = {
            interruptId: `int-${body.requestId}`, threadId: `tenant:${body.scope.businessId}:conv:${body.scope.conversationId}`,
            workflowRunId: `wf-${body.requestId}`, actionVersion: 1, kind: 'booking_approval', proposalCount: 1,
          };
        }
        if (message.includes('handoff')) {
          toolProposals.push({ toolName: 'request_human_handoff', argumentsJson: JSON.stringify({ reason: 'Model decided' }) });
        }
        if (message.includes('slow')) {
          setTimeout(() => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ...base, answer: `Answer to: ${message}`, toolProposals }));
          }, 400);
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          ...base, answer: `Answer to: ${message}`,
          citations: message.includes('cite') ? [{ sourceId: 'doc-1', chunkId: 'chunk-1', title: 'Hours' }] : [],
          toolProposals, ...(pendingInterrupt ? { pendingInterrupt } : {}),
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ deleted: true, threadId: 'mock' }));
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_mobile_conv_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  Object.assign(process.env, {
    DATABASE_URL: withSearchPath(databaseUrl, schema),
    AI_SERVICE_URL: `http://127.0.0.1:${aiServer.address().port}`,
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
    MOBILE_ACCESS_TOKEN_TTL_SECONDS: '900',
    MOBILE_MAX_CONVERSATIONS_PER_USER: '20',
    MOBILE_MAX_MESSAGES_PER_CONVERSATION: '12',
    MOBILE_MESSAGE_RATE_LIMIT_MAX: '3',
    MOBILE_API_RATE_LIMIT_MAX: '5',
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
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null, text };
  }
  const errorCode = (res) => res.json?.error?.code;

  // --- Staff fixtures: tenants A and B, plus a metered tenant (M) and a suspendable tenant (S).
  const [bizA, bizB, bizM, bizS, bizX] = Array.from({ length: 5 }, () => randomUUID());
  const [ownerA, opA, ownerB, ownerM, ownerS] = Array.from({ length: 5 }, () => randomUUID());
  const passwordHash = await hashPassword('StrongPassword123!');
  const staff = { [ownerA]: 'owner-a', [opA]: 'op-a', [ownerB]: 'owner-b', [ownerM]: 'owner-m', [ownerS]: 'owner-s' };
  for (const [id, name] of Object.entries(staff)) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, `${name}@mc.test.local`]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta'), ($3, 'Metered'), ($4, 'Suspendable'), ($5, 'StaffOnly')", [bizA, bizB, bizM, bizS, bizX]);
  await postgresPool.query("INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')", [bizX, ownerB]);
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role)
     VALUES ($1, $5, 'owner'), ($1, $6, 'operator'), ($2, $7, 'owner'), ($3, $8, 'owner'), ($4, $9, 'owner')`,
    [bizA, bizB, bizM, bizS, ownerA, opA, ownerB, ownerM, ownerS],
  );

  async function staffLogin(email) {
    const res = await fetch(`${api}/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: `${email}@mc.test.local`, password: 'StrongPassword123!' }),
    });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  }
  const asOwnerA = await staffLogin('owner-a');
  const asOpA = await staffLogin('op-a');
  const asOwnerB = await staffLogin('owner-b');
  const asOwnerM = await staffLogin('owner-m');
  const asOwnerS = await staffLogin('owner-s');

  async function publishedAssistant(business, headers, overrides) {
    const created = await call('POST', `/businesses/${business}/assistants`, headers, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Help', fallbackMessage: 'Sorry', ...overrides,
    });
    assert.equal(created.status, 201, created.text);
    assert.equal((await call('POST', `/businesses/${business}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, headers, {})).status, 200);
    return created.json.assistant.id;
  }
  async function futureSlot(business, headers, startsAt) {
    const resource = await call('POST', `/businesses/${business}/appointments/resources`, headers, { name: `Room ${randomUUID().slice(0, 8)}`, serviceType: 'Consultation' });
    assert.equal(resource.status, 201, resource.text);
    const endsAt = new Date(new Date(startsAt).getTime() + 30 * 60_000).toISOString();
    const slot = await call('POST', `/businesses/${business}/appointments/slots`, headers, { resourceId: resource.json.resource.id, startsAt, endsAt, capacity: 1 });
    assert.equal(slot.status, 201, slot.text);
    return slot.json.slot.id;
  }

  // A allows every tool (handoff and staff-only knowledge included): mobile must still be restricted.
  const everyTool = ['lookup_availability', 'request_lead_capture', 'request_appointment_booking', 'request_human_handoff'];
  const assistantA = await publishedAssistant(bizA, asOwnerA, { allowedKnowledgeScopes: ['public', 'staff_only'], allowedTools: everyTool });
  const assistantB = await publishedAssistant(bizB, asOwnerB, { allowedKnowledgeScopes: ['public'] });
  const assistantM = await publishedAssistant(bizM, asOwnerM, { allowedKnowledgeScopes: ['public'] });
  const assistantS = await publishedAssistant(bizS, asOwnerS, { allowedKnowledgeScopes: ['public'] });
  // An assistant that only has staff-only knowledge cannot serve mobile customers.
  const assistantStaffOnly = await publishedAssistant(bizX, asOwnerB, { allowedKnowledgeScopes: ['staff_only'] });
  const slotA = await futureSlot(bizA, asOwnerA, '2027-05-01T10:00:00.000Z');
  const slotB = await futureSlot(bizB, asOwnerB, '2027-05-02T10:00:00.000Z');

  // --- Mobile fixtures (Mobile 05 registration and Mobile 06 login have their own suites).
  const makeApp = async (businessId, assistantId, packageName) => {
    const publicAppId = `ma_${randomBytes(24).toString('base64url')}`;
    const id = (await postgresPool.query(
      `INSERT INTO mobile_apps (business_id, assistant_id, public_app_id, name, android_package_name)
       VALUES ($1, $2, $3, 'App', $4) RETURNING id`,
      [businessId, assistantId, publicAppId, packageName],
    )).rows[0].id;
    return { id, publicAppId, businessId, packageName };
  };
  const appA = await makeApp(bizA, assistantA, 'com.alpha.app');
  const appA2 = await makeApp(bizA, assistantA, 'com.alpha.secondapp');
  const appStaffOnly = await makeApp(bizX, assistantStaffOnly, 'com.alpha.staffonly');
  const appDisable = await makeApp(bizA, assistantA, 'com.alpha.disable');
  const appB = await makeApp(bizB, assistantB, 'com.beta.app');
  const appM = await makeApp(bizM, assistantM, 'com.metered.app');
  const appS = await makeApp(bizS, assistantS, 'com.suspend.app');

  const authApi = `${api}/mobile/auth`;
  const authCall = async (path, body) => {
    const res = await fetch(`${authApi}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  async function newUser(appInfo, { revokedDevice = false } = {}) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = publicKey.export({ format: 'der', type: 'spki' });
    const deviceId = (await postgresPool.query(
      `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint, android_package_name)
       VALUES ($1, $2, $3, 'ecdsa-p256', $4, $5) RETURNING id`,
      [appInfo.businessId, appInfo.id, der.toString('base64'), sha256(der), appInfo.packageName],
    )).rows[0].id;
    const issued = await authCall('/challenges', { publicAppId: appInfo.publicAppId, deviceId });
    assert.equal(issued.status, 201, JSON.stringify(issued.json));
    const signature = sign('sha256', Buffer.from(issued.json.signing.message, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
    const session = await authCall('/sessions', {
      publicAppId: appInfo.publicAppId, deviceId, challengeId: issued.json.challengeId, challenge: issued.json.challenge, signature,
    });
    assert.equal(session.status, 201, JSON.stringify(session.json));
    const { accessToken, refreshToken } = session.json.session;
    const endUserId = (await postgresPool.query('SELECT mobile_end_user_id FROM mobile_devices WHERE id = $1', [deviceId])).rows[0].mobile_end_user_id;
    const headers = (extra = {}) => ({ authorization: `Bearer ${accessToken}`, ...extra });
    const user = {
      app: appInfo, deviceId, endUserId, accessToken, refreshToken, sessionId: session.json.session.sessionId, headers,
      create: (key = nextKey()) => call('POST', '/mobile/conversations', headers({ 'idempotency-key': key }), {}),
      list: (query = '') => call('GET', `/mobile/conversations${query}`, headers()),
      get: (id) => call('GET', `/mobile/conversations/${id}`, headers()),
      history: (id, query = '') => call('GET', `/mobile/conversations/${id}/messages${query}`, headers()),
      send: (id, body, key) => call('POST', `/mobile/conversations/${id}/messages`, headers(key ? { 'idempotency-key': key } : {}), body),
      handoff: (id, body = {}) => call('POST', `/mobile/conversations/${id}/handoff`, headers(), body),
      returnToAi: (id) => call('POST', `/mobile/conversations/${id}/handoff/return-to-ai`, headers(), {}),
    };
    return user;
  }
  async function withConversation(user) {
    const created = await user.create();
    assert.equal(created.status, 201, created.text);
    return { ...user, conversationId: created.json.conversation.id };
  }
  let keySeq = 0;
  const nextKey = () => `k-${++keySeq}-${randomUUID().slice(0, 8)}`;
  const aiCalls = () => respondCalls.length;

  const userA1 = await newUser(appA);
  const userA2 = await newUser(appA);
  const userB1 = await newUser(appB);

  // =============================================================================================
  await t.test('authentication: a valid Mobile 06 access token is required on every route', async () => {
    const owned = await withConversation(userA1);
    const routes = [
      ['GET', '/mobile/conversations'], ['POST', '/mobile/conversations'],
      ['GET', `/mobile/conversations/${owned.conversationId}`], ['GET', `/mobile/conversations/${owned.conversationId}/messages`],
      ['POST', `/mobile/conversations/${owned.conversationId}/messages`], ['POST', `/mobile/conversations/${owned.conversationId}/handoff`],
      ['POST', `/mobile/conversations/${owned.conversationId}/handoff/return-to-ai`],
    ];
    const badTokens = [undefined, 'Bearer', 'Bearer nonsense', `Bearer oma_${'a'.repeat(43)}`, `Bearer omr_${'a'.repeat(43)}`, `Basic ${owned.accessToken}`, `Bearer ${owned.refreshToken}`];
    const before = aiCalls();
    for (const [method, path] of routes) {
      for (const token of badTokens) {
        const res = await call(method, path, token ? { authorization: token } : {}, method === 'POST' ? {} : undefined);
        assert.equal(res.status, 401, `${method} ${path} with ${token}`);
        assert.equal(errorCode(res), 'MOBILE_SESSION_INVALID');
        assert.equal(res.headers.get('www-authenticate'), 'Bearer');
      }
    }
    assert.equal(aiCalls(), before);
    // A staff cookie session or a widget-style token is not a mobile session.
    assert.equal(errorCode(await call('GET', '/mobile/conversations', asOwnerA)), 'MOBILE_SESSION_INVALID');
    // Responses are never cacheable.
    assert.equal((await userA1.list()).headers.get('cache-control'), 'no-store');
  });

  await t.test('session lifecycle: expired, revoked, rotated, revoked-device sessions are refused', async () => {
    const expired = await withConversation(await newUser(appA));
    await postgresPool.query("UPDATE mobile_sessions SET access_expires_at = now() - interval '1 second', created_at = now() - interval '1 hour' WHERE family_id = $1", [expired.sessionId]);
    assert.equal(errorCode(await expired.get(expired.conversationId)), 'MOBILE_SESSION_INVALID');

    const loggedOut = await withConversation(await newUser(appA));
    assert.equal((await call('POST', '/mobile/auth/logout', loggedOut.headers(), {})).status, 204);
    assert.equal(errorCode(await loggedOut.get(loggedOut.conversationId)), 'MOBILE_SESSION_INVALID');
    assert.equal(errorCode(await loggedOut.send(loggedOut.conversationId, { content: 'hi' }, nextKey())), 'MOBILE_SESSION_INVALID');

    const rotated = await withConversation(await newUser(appA));
    const refreshed = await authCall('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: rotated.refreshToken });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
    assert.equal(errorCode(await rotated.get(rotated.conversationId)), 'MOBILE_SESSION_INVALID', 'the old access token is dead after rotation');
    const newHeaders = { authorization: `Bearer ${refreshed.json.session.accessToken}` };
    const afterRefresh = await call('GET', `/mobile/conversations/${rotated.conversationId}`, newHeaders);
    assert.equal(afterRefresh.status, 200, 'the same end user keeps access to its conversation after rotation');

    const deviceRevoked = await withConversation(await newUser(appA));
    await postgresPool.query("UPDATE mobile_devices SET status = 'revoked', revoked_at = now() WHERE id = $1", [deviceRevoked.deviceId]);
    assert.equal(errorCode(await deviceRevoked.get(deviceRevoked.conversationId)), 'MOBILE_SESSION_INVALID');
  });

  await t.test('disabled apps and suspended tenants are refused on every route', async () => {
    const disabled = await withConversation(await newUser(appDisable));
    assert.equal((await disabled.get(disabled.conversationId)).status, 200);
    assert.equal((await call('PUT', `/businesses/${bizA}/mobile-apps/${appDisable.id}/status`, asOwnerA, { status: 'disabled' })).status, 200);
    const before = aiCalls();
    for (const res of [
      await disabled.create(), await disabled.list(), await disabled.get(disabled.conversationId),
      await disabled.history(disabled.conversationId), await disabled.send(disabled.conversationId, { content: 'hi' }, nextKey()),
      await disabled.handoff(disabled.conversationId),
    ]) {
      assert.ok([401, 403].includes(res.status), `status ${res.status}`);
      assert.ok(['MOBILE_APP_DISABLED', 'MOBILE_SESSION_INVALID'].includes(errorCode(res)), errorCode(res));
    }
    assert.equal(aiCalls(), before);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1', [disabled.conversationId])).rows[0].n, 0);

    const suspended = await withConversation(await newUser(appS));
    assert.equal((await suspended.get(suspended.conversationId)).status, 200);
    await postgresPool.query("UPDATE businesses SET status = 'suspended', suspended_at = now(), suspended_reason = 'test' WHERE id = $1", [bizS]);
    for (const res of [
      await suspended.create(), await suspended.list(), await suspended.get(suspended.conversationId),
      await suspended.send(suspended.conversationId, { content: 'hi' }, nextKey()),
    ]) {
      assert.equal(res.status, 403);
      assert.equal(errorCode(res), 'TENANT_SUSPENDED');
    }
    assert.equal(aiCalls(), before);
  });

  await t.test('creating a conversation: server-resolved tenant, assistant and owner; minimal response', async () => {
    const res = await userA1.create();
    assert.equal(res.status, 201, res.text);
    assert.deepEqual(Object.keys(res.json.conversation).sort(), ['createdAt', 'id', 'lastMessageAt', 'messageCount', 'status']);
    assert.equal(res.json.conversation.status, 'active');
    assert.equal(res.json.conversation.messageCount, 0);
    const row = (await postgresPool.query('SELECT * FROM conversations WHERE id = $1', [res.json.conversation.id])).rows[0];
    assert.equal(row.business_id, bizA);
    assert.equal(row.channel, 'mobile');
    assert.equal(row.mobile_end_user_id, userA1.endUserId);
    assert.equal(row.assistant_id, assistantA);
    assert.equal(row.created_by_user_id, null);
    assert.equal(row.visitor_session_id, null);
    assert.ok(new Date(row.retain_until) > new Date());

    // The client cannot choose tenant, assistant, channel, owner or status.
    for (const body of [{ businessId: bizB }, { assistantId: assistantB }, { channel: 'playground' }, { mobileEndUserId: userA2.endUserId }, { status: 'closed' }]) {
      const rejected = await call('POST', '/mobile/conversations', userA1.headers(), body);
      assert.equal(rejected.status, 400, JSON.stringify(body));
      assert.equal(errorCode(rejected), 'VALIDATION_ERROR');
    }
    assert.equal(errorCode(await call('POST', '/mobile/conversations', userA1.headers(), [])), 'VALIDATION_ERROR');
    assert.equal(errorCode(await call('POST', '/mobile/conversations', userA1.headers({ 'idempotency-key': 'bad key' }), {})), 'IDEMPOTENCY_KEY_REQUIRED');
    // Security event, without identifiers beyond the tenant.
    assert.ok(logged.some((line) => line.includes('"eventType":"mobile.conversation_created"') && line.includes(bizA)));

    // An assistant with only staff-only knowledge cannot serve mobile customers.
    const staffOnly = await newUser(appStaffOnly);
    const unavailable = await staffOnly.create();
    assert.equal(unavailable.status, 409);
    assert.equal(errorCode(unavailable), 'MOBILE_ASSISTANT_UNAVAILABLE');
  });

  await t.test('mobile conversation creation is idempotent across replay, concurrency, apps and end users', async () => {
    const beforeCount = (await postgresPool.query(
      'SELECT count(*)::int AS n FROM conversations WHERE business_id = $1 AND mobile_end_user_id = $2 AND idempotency_key IS NOT NULL',
      [bizA, userA1.endUserId],
    )).rows[0].n;
    const key = nextKey();
    const first = await userA1.create(key);
    assert.equal(first.status, 201, first.text);
    assert.equal(first.json.idempotentReplay, false);

    const replay = await userA1.create(key);
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.json.idempotentReplay, true);
    assert.equal(replay.json.conversation.id, first.json.conversation.id);

    const concurrentKey = nextKey();
    const simultaneous = await Promise.all([userA1.create(concurrentKey), userA1.create(concurrentKey)]);
    assert.ok(simultaneous.every((response) => response.status === 200 || response.status === 201));
    assert.equal(simultaneous[0].json.conversation.id, simultaneous[1].json.conversation.id);
    assert.equal((await postgresPool.query(
      'SELECT count(*)::int AS n FROM conversations WHERE business_id = $1 AND mobile_end_user_id = $2 AND idempotency_key IS NOT NULL',
      [bizA, userA1.endUserId],
    )).rows[0].n, beforeCount + 2, 'one row per logical creation key');

    const otherUser = await userA2.create(key);
    const otherApp = await (await newUser(appA2)).create(key);
    const otherTenant = await userB1.create(key);
    assert.notEqual(otherUser.json.conversation.id, first.json.conversation.id);
    assert.notEqual(otherApp.json.conversation.id, first.json.conversation.id);
    assert.notEqual(otherTenant.json.conversation.id, first.json.conversation.id);
  });

  await t.test('messages: shared turn engine, customer policy at the AI boundary, safe response', async () => {
    const u = await withConversation(userA1);
    assert.equal(errorCode(await u.send(u.conversationId, { content: 'hello' })), 'IDEMPOTENCY_KEY_REQUIRED');
    const before = aiCalls();
    const key = nextKey();
    const sent = await u.send(u.conversationId, { content: 'what are your hours? cite' }, key);
    assert.equal(sent.status, 201, sent.text);
    assert.equal(sent.json.mode, 'ai');
    assert.equal(sent.json.idempotentReplay, false);
    assert.equal(sent.json.userMessage.role, 'user');
    assert.equal(sent.json.assistantMessage.role, 'assistant');
    assert.equal(sent.json.assistantMessage.content, 'Answer to: what are your hours? cite');
    assert.deepEqual(sent.json.assistantMessage.citations, [{ sourceId: 'doc-1', title: 'Hours' }]);
    assert.deepEqual(sent.json.answer, { grounded: false, status: 'completed' });
    assert.deepEqual(sent.json.actions, []);
    // Nothing internal reaches the device.
    for (const secret of ['internal-model-name', 'respond-v1', 'chunk-1', 'totalTokens', 'requestId', 'promptVersion', 'model"']) {
      assert.ok(!sent.text.includes(secret), `response leaked ${secret}`);
    }

    // The shared AI client was used once, with the customer policy: public knowledge only, no
    // handoff tool, visitor actor type bound to the verified end user, mobile app's tenant.
    assert.equal(aiCalls(), before + 1);
    const { body, delegation } = respondCalls.at(-1);
    assert.equal(body.scope.businessId, bizA);
    assert.equal(body.scope.conversationId, u.conversationId);
    assert.equal(body.scope.channel, 'visitor');
    assert.equal(body.scope.actorType, 'visitor');
    assert.equal(body.scope.actorId, u.endUserId);
    assert.deepEqual(body.assistant.allowedKnowledgeScopes, ['public']);
    assert.deepEqual(body.assistant.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking']);
    assert.deepEqual(delegation.allowedKnowledgeScopes, ['public']);
    assert.deepEqual(delegation.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking']);
    assert.equal(delegation.channel, 'visitor');
    assert.equal(delegation.actorType, 'visitor');
    assert.equal(delegation.actorId, u.endUserId);

    // Stored through the shared tables: user message has no author, counts and timestamps update.
    const rows = (await postgresPool.query('SELECT role, author_user_id, content, idempotency_key FROM conversation_messages WHERE conversation_id = $1 ORDER BY sequence_number', [u.conversationId])).rows;
    assert.deepEqual(rows.map((r) => r.role), ['user', 'assistant']);
    assert.equal(rows[0].author_user_id, null);
    const conv = (await postgresPool.query('SELECT message_count, last_message_at FROM conversations WHERE id = $1', [u.conversationId])).rows[0];
    assert.equal(conv.message_count, 2);
    assert.ok(conv.last_message_at);

    // A model proposing the handoff tool is refused: handoff is a deliberate user action.
    const handoffByModel = await u.send(u.conversationId, { content: 'handoff now' }, nextKey());
    assert.deepEqual(handoffByModel.json.actions, [{ toolName: 'request_human_handoff', status: 'rejected', code: 'TOOL_NOT_ALLOWED' }]);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_handoffs WHERE conversation_id = $1', [u.conversationId])).rows[0].n, 0);
    assert.equal((await u.get(u.conversationId)).json.conversation.status, 'active');
  });

  await t.test('duplicate processing: replay returns the stored turn; concurrent duplicates run once', async () => {
    const u = await withConversation(userA1);
    const key = nextKey();
    const first = await u.send(u.conversationId, { content: 'replay me' }, key);
    assert.equal(first.status, 201);
    const calls = aiCalls();
    const usageBefore = (await postgresPool.query('SELECT ai_request_count FROM tenant_ai_usage_periods WHERE business_id = $1', [bizA])).rowCount;
    const replay = await u.send(u.conversationId, { content: 'replay me' }, key);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotentReplay, true);
    assert.equal(replay.json.assistantMessage.id, first.json.assistantMessage.id);
    assert.equal(aiCalls(), calls, 'a replay does not call the AI');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM tenant_ai_usage_periods WHERE business_id = $1', [bizA])).rows[0].n, usageBefore);
    assert.equal(errorCode(await u.send(u.conversationId, { content: 'different text' }, key)), 'IDEMPOTENCY_KEY_CONFLICT');
    assert.equal(
      errorCode(await u.send(u.conversationId, {
        content: 'replay me',
        consent: { granted: true, consentText: 'Yes, contact me', scope: ['lead_capture'] },
      }, key)),
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    // Two simultaneous sends of the same message: the AI runs exactly once, two rows are stored.
    const racing = await withConversation(userA1);
    const raceKey = nextKey();
    const raceBefore = aiCalls();
    const results = await Promise.all([
      racing.send(racing.conversationId, { content: 'slow request' }, raceKey),
      racing.send(racing.conversationId, { content: 'slow request' }, raceKey),
    ]);
    assert.equal(aiCalls() - raceBefore, 1);
    assert.ok(results.some((r) => r.status === 201), JSON.stringify(results.map((r) => [r.status, errorCode(r)])));
    for (const r of results) assert.ok([200, 201, 409].includes(r.status));
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1', [racing.conversationId])).rows[0].n, 2);
  });

  await t.test('history, pagination and limits', async () => {
    const u = await newUser(appA);
    const conversations = [];
    for (let i = 0; i < 4; i += 1) conversations.push((await u.create()).json.conversation.id);

    const page1 = await u.list('?limit=3');
    assert.equal(page1.status, 200);
    assert.deepEqual(page1.json.conversations.map((c) => c.id), [conversations[3], conversations[2], conversations[1]], 'newest first');
    assert.ok(page1.json.nextCursor);
    const page2 = await u.list(`?limit=3&cursor=${page1.json.nextCursor}`);
    assert.deepEqual(page2.json.conversations.map((c) => c.id), [conversations[0]]);
    assert.equal(page2.json.nextCursor, null);
    for (const bad of ['?limit=0', '?limit=51', '?limit=abc', '?limit=-1', '?cursor=not-a-cursor', `?cursor=${Buffer.from('{"t":"x","i":"y"}').toString('base64url')}`, '?offset=3', '?userId=1']) {
      const res = await u.list(bad);
      assert.equal(res.status, 400, bad);
      assert.equal(errorCode(res), 'VALIDATION_ERROR');
    }

    const target = conversations[3];
    for (let i = 0; i < 3; i += 1) assert.equal((await u.send(target, { content: `question ${i}` }, nextKey())).status, 201);
    const first = await u.history(target, '?limit=4');
    assert.equal(first.status, 200);
    assert.equal(first.json.messages.length, 4);
    assert.equal(first.json.hasMore, true);
    assert.deepEqual(first.json.messages.map((m) => m.sequenceNumber), [1, 2, 3, 4]);
    assert.equal(first.json.nextAfterSequence, 4);
    const second = await u.history(target, `?limit=4&afterSequence=${first.json.nextAfterSequence}`);
    assert.deepEqual(second.json.messages.map((m) => m.sequenceNumber), [5, 6]);
    assert.equal(second.json.hasMore, false);
    assert.equal(second.json.nextAfterSequence, null);
    assert.deepEqual(first.json.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
    for (const bad of ['?limit=0', '?limit=101', '?afterSequence=-1', '?afterSequence=x', '?role=system']) {
      assert.equal((await u.history(target, bad)).status, 400, bad);
    }
    // System messages are never returned.
    await postgresPool.query("INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content) VALUES ($1, $2, 99, 'system', 'internal note')", [bizA, target]);
    assert.ok(!(await u.history(target, '?limit=100')).text.includes('internal note'));
    // Bad ids.
    assert.equal(errorCode(await u.get('not-a-uuid')), 'VALIDATION_ERROR');
    assert.equal(errorCode(await u.get(randomUUID())), 'CONVERSATION_NOT_FOUND');
  });

  await t.test('input validation: content, roles, extra fields, consent, idempotency key', async () => {
    const u = await withConversation(userA1);
    const before = aiCalls();
    const bad = [
      [{ content: '' }, 'VALIDATION_ERROR'], [{ content: '   ' }, 'VALIDATION_ERROR'], [{ content: 'x'.repeat(100_000) }, 'VALIDATION_ERROR'],
      [{ content: 5 }, 'VALIDATION_ERROR'], [{}, 'VALIDATION_ERROR'], [[], 'VALIDATION_ERROR'],
      [{ content: 'hi', role: 'assistant' }, 'VALIDATION_ERROR'], [{ content: 'hi', metadata: {} }, 'VALIDATION_ERROR'],
      [{ content: 'hi', idempotencyKey: 'in-body' }, 'VALIDATION_ERROR'], [{ content: 'hi', businessId: bizB }, 'VALIDATION_ERROR'],
      [{ content: 'hi', consent: 'yes' }, 'VALIDATION_ERROR'], [{ content: 'hi', consent: { granted: 'yes' } }, 'VALIDATION_ERROR'],
      [{ content: 'hi', consent: { granted: true, scope: ['everything'] } }, 'VALIDATION_ERROR'],
    ];
    for (const [body, code] of bad) {
      const res = await u.send(u.conversationId, body, nextKey());
      assert.equal(errorCode(res), code, JSON.stringify(body).slice(0, 80));
      assert.ok([400, 403].includes(res.status));
    }
    assert.equal(errorCode(await u.send(u.conversationId, { content: 'hi' }, 'x'.repeat(300))), 'VALIDATION_ERROR');
    assert.equal(aiCalls(), before, 'invalid input never reaches the AI');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1', [u.conversationId])).rows[0].n, 0);
  });

  await t.test('isolation: cross-user, cross-tenant, and non-mobile conversations are all "not found"', async () => {
    const victim = await withConversation(userA1);
    assert.equal((await victim.send(victim.conversationId, { content: 'my secret question' }, nextKey())).status, 201);
    const playground = (await postgresPool.query(
      `INSERT INTO conversations (business_id, assistant_id, assistant_version_id, channel, status, retain_until)
       SELECT $1, assistant_id, id, 'playground', 'active', now() + interval '1 day' FROM assistant_versions WHERE assistant_id = $2 LIMIT 1 RETURNING id`,
      [bizA, assistantA],
    )).rows[0].id;
    const foreignMobile = await withConversation(userB1);
    const calls = aiCalls();
    const rowsBefore = (await postgresPool.query('SELECT count(*)::int AS n FROM conversation_messages WHERE business_id = $1', [bizA])).rows[0].n;

    const attackers = [
      ['same tenant, other user', userA2], ['other tenant', userB1],
    ];
    for (const [label, attacker] of attackers) {
      const id = victim.conversationId;
      const attempts = [
        await attacker.get(id), await attacker.history(id), await attacker.send(id, { content: 'injected' }, nextKey()),
        await attacker.handoff(id), await attacker.returnToAi(id),
      ];
      for (const res of attempts) {
        assert.equal(res.status, 404, `${label}: ${res.text}`);
        assert.equal(errorCode(res), 'CONVERSATION_NOT_FOUND');
        assert.ok(!res.text.includes('my secret question'));
      }
      assert.ok(!(await attacker.list()).text.includes(id), `${label}: list does not show it`);
    }
    // Non-mobile conversations and other tenants' mobile conversations through a valid session.
    for (const id of [playground, foreignMobile.conversationId]) {
      assert.equal(errorCode(await userA1.get(id)), 'CONVERSATION_NOT_FOUND');
      assert.equal(errorCode(await userA1.send(id, { content: 'x' }, nextKey())), 'CONVERSATION_NOT_FOUND');
    }
    assert.equal(aiCalls(), calls, 'no foreign request reached the AI');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_messages WHERE business_id = $1', [bizA])).rows[0].n, rowsBefore, 'nothing was written');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_handoffs WHERE conversation_id = $1', [victim.conversationId])).rows[0].n, 0);
    assert.ok(logged.some((line) => line.includes('"eventType":"mobile.conversation_denied"') && line.includes('CONVERSATION_NOT_FOUND')));

    // Same device on a re-authenticated session keeps its own conversations (owner is the end user).
    assert.equal((await userA1.get(victim.conversationId)).status, 200);
    // The conversation also never appears through another user's list or the other tenant's.
    assert.ok((await userA1.list('?limit=50')).json.conversations.some((c) => c.id === victim.conversationId));
  });

  await t.test('limits: per-user conversation cap and per-conversation message cap', async () => {
    const u = await newUser(appA);
    const created = await Promise.all(Array.from({ length: 25 }, () => u.create()));
    assert.equal(created.filter((r) => r.status === 201).length, 20, 'cap is exact even under concurrency');
    const limited = created.find((r) => r.status === 429);
    assert.equal(errorCode(limited), 'MOBILE_CONVERSATION_LIMIT_REACHED');
    assert.equal((await postgresPool.query("SELECT count(*)::int AS n FROM conversations WHERE mobile_end_user_id = $1", [u.endUserId])).rows[0].n, 20);
    // Another user is unaffected.
    assert.equal((await userA2.create()).status, 201);

    const w = await withConversation(await newUser(appA));
    for (let i = 0; i < 6; i += 1) assert.equal((await w.send(w.conversationId, { content: `m${i}` }, nextKey())).status, 201);
    const calls = aiCalls();
    const capped = await w.send(w.conversationId, { content: 'one too many' }, nextKey());
    assert.equal(capped.status, 429);
    assert.equal(errorCode(capped), 'CONVERSATION_MESSAGE_LIMIT_REACHED');
    assert.equal(aiCalls(), calls);
    // A replay of an earlier turn is still served.
    const [firstKey] = (await postgresPool.query("SELECT idempotency_key FROM conversation_messages WHERE conversation_id = $1 AND role = 'user' ORDER BY sequence_number LIMIT 1", [w.conversationId])).rows.map((r) => r.idempotency_key);
    assert.equal((await w.send(w.conversationId, { content: 'm0' }, firstKey)).status, 200);
  });

  await t.test('consent, booking approval, and no approval capability for mobile users', async () => {
    const u = await withConversation(await newUser(appA));
    const leadsFor = async (id) => (await postgresPool.query('SELECT business_id, created_by_user_id, source, consent_text, idempotency_key FROM leads WHERE conversation_id = $1', [id])).rows;

    const noConsent = await u.send(u.conversationId, { content: 'save my lead please' }, nextKey());
    assert.deepEqual(noConsent.json.actions, [{ toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED' }]);
    const wrongScope = await u.send(u.conversationId, { content: 'save my lead please', consent: BOOKING_CONSENT }, nextKey());
    assert.deepEqual(wrongScope.json.actions.map((a) => a.code), ['CONSENT_REQUIRED']);
    assert.deepEqual(await leadsFor(u.conversationId), []);
    const captured = await u.send(u.conversationId, { content: 'save my lead please', consent: LEAD_CONSENT }, 'lead-key');
    assert.deepEqual(captured.json.actions, [{ toolName: 'request_lead_capture', status: 'executed', resourceType: 'lead' }]);
    assert.ok(!captured.text.includes('resourceId'));
    const [lead] = await leadsFor(u.conversationId);
    assert.equal(lead.business_id, bizA);
    assert.equal(lead.created_by_user_id, null, 'no staff identity');
    assert.equal(lead.consent_text, LEAD_CONSENT.consentText);
    assert.match(lead.idempotency_key, /^v:[0-9a-f]{64}:t0:lead$/, 'conversation-scoped hashed key');
    // Another mobile user re-using the same key gets its own lead.
    const other = await withConversation(await newUser(appA));
    assert.equal((await other.send(other.conversationId, { content: 'save my lead please', consent: LEAD_CONSENT }, 'lead-key')).json.actions[0].status, 'executed');
    assert.equal((await leadsFor(other.conversationId)).length, 1);

    // Bookings: another tenant's slot is invisible; consent is required; staff approval is still needed.
    const foreign = await u.send(u.conversationId, { content: `book ${slotB}`, consent: BOOKING_CONSENT }, nextKey());
    assert.deepEqual(foreign.json.actions, [{ toolName: 'request_appointment_booking', status: 'rejected', code: 'SLOT_NOT_FOUND' }]);
    const requested = await u.send(u.conversationId, { content: `book ${slotA}`, consent: BOOKING_CONSENT }, nextKey());
    assert.deepEqual(requested.json.actions, [{ toolName: 'request_appointment_booking', status: 'executed', resourceType: 'booking_request', bookingStatus: 'pending_approval' }]);
    const booking = (await postgresPool.query('SELECT * FROM booking_requests WHERE conversation_id = $1', [u.conversationId])).rows[0];
    assert.equal(booking.status, 'pending_approval');
    assert.equal(booking.created_by_user_id, null);
    const approval = (await postgresPool.query('SELECT * FROM approval_requests WHERE target_resource_id = $1', [booking.id])).rows[0];
    assert.equal(approval.status, 'pending');
    assert.equal(approval.requested_by_user_id, null);

    // A mobile token cannot approve, and the mobile API has no approval routes.
    for (const path of [`/businesses/${bizA}/approvals/${approval.id}/approve`, `/businesses/${bizA}/approvals/${approval.id}/reject`]) {
      assert.equal(errorCode(await call('POST', path, u.headers(), {})), 'AUTHENTICATION_REQUIRED');
    }
    for (const path of [`/mobile/approvals/${approval.id}/approve`, `/mobile/conversations/${u.conversationId}/approvals/${approval.id}/approve`]) {
      assert.equal(errorCode(await call('POST', path, u.headers(), {})), 'NOT_FOUND');
    }
    assert.equal((await postgresPool.query('SELECT status FROM booking_requests WHERE id = $1', [booking.id])).rows[0].status, 'pending_approval');

    // Staff approve; the workflow resumes as the mobile end user with the customer policy.
    const approved = await call('POST', `/businesses/${bizA}/approvals/${approval.id}/approve`, { ...asOpA, 'idempotency-key': 'approve-mobile-1' }, {});
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.resumeSucceeded, true);
    assert.equal((await postgresPool.query('SELECT status FROM booking_requests WHERE id = $1', [booking.id])).rows[0].status, 'confirmed');
    const resume = resumeCalls.at(-1);
    assert.equal(resume.body.scope.channel, 'visitor');
    assert.equal(resume.body.scope.actorType, 'visitor');
    assert.equal(resume.body.scope.actorId, u.endUserId);
    assert.deepEqual(resume.body.assistant.allowedKnowledgeScopes, ['public']);
    assert.deepEqual(resume.body.assistant.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking']);
    assert.equal(resume.delegation.actorType, 'visitor');
    assert.deepEqual(resume.delegation.allowedKnowledgeScopes, ['public']);
    const history = await u.history(u.conversationId, '?limit=100');
    assert.equal(history.json.messages.at(-1).role, 'assistant');
    assert.equal(history.json.messages.at(-1).content, 'Your booking is confirmed.');
  });

  await t.test('handoff: request, human messages without AI, operator replies, return to AI', async () => {
    const u = await withConversation(await newUser(appA));
    const intruder = await newUser(appA);
    assert.equal(errorCode(await u.handoff(u.conversationId, { reason: '' })), 'VALIDATION_ERROR');
    assert.equal(errorCode(await u.handoff(u.conversationId, { reason: 'x', urgent: true })), 'VALIDATION_ERROR');
    assert.equal(errorCode(await intruder.handoff(u.conversationId)), 'CONVERSATION_NOT_FOUND');

    const requested = await u.handoff(u.conversationId, { reason: 'I need a person' });
    assert.equal(requested.status, 201, requested.text);
    assert.equal(requested.json.conversation.status, 'pending_human');
    assert.equal(requested.json.handoff.status, 'pending');
    assert.equal(requested.json.created, true);
    const handoffRow = (await postgresPool.query('SELECT requested_by_actor_type, requested_by_user_id, reason FROM conversation_handoffs WHERE conversation_id = $1', [u.conversationId])).rows;
    assert.deepEqual(handoffRow, [{ requested_by_actor_type: 'visitor', requested_by_user_id: null, reason: 'I need a person' }]);
    const again = await u.handoff(u.conversationId);
    assert.equal(again.status, 200);
    assert.equal(again.json.created, false);
    assert.ok(logged.some((line) => line.includes('"eventType":"mobile.handoff_requested"')));

    // Staff queue sees it; messages during the handoff are stored without an AI call.
    const queue = await call('GET', `/businesses/${bizA}/conversations/${u.conversationId}`, asOpA);
    assert.equal(queue.json.conversation.status, 'pending_human');
    const calls = aiCalls();
    const key = nextKey();
    const human = await u.send(u.conversationId, { content: 'Is anyone there?' }, key);
    assert.equal(human.status, 201, human.text);
    assert.equal(human.json.mode, 'human');
    assert.equal(human.json.assistantMessage, null);
    assert.equal(aiCalls(), calls);
    const replay = await u.send(u.conversationId, { content: 'Is anyone there?' }, key);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotentReplay, true);
    assert.equal(replay.json.userMessage.id, human.json.userMessage.id);
    assert.equal(errorCode(await u.send(u.conversationId, { content: 'different' }, key)), 'IDEMPOTENCY_KEY_CONFLICT');
    assert.equal(errorCode(await intruder.send(u.conversationId, { content: 'injected' }, nextKey())), 'CONVERSATION_NOT_FOUND');
    assert.equal((await postgresPool.query("SELECT author_user_id FROM conversation_messages WHERE conversation_id = $1 AND idempotency_key = $2", [u.conversationId, key])).rows[0].author_user_id, null);

    // Operator accepts and replies; the user sees the reply; return-to-AI is no longer allowed.
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${u.conversationId}/handoff/accept`, asOpA, {})).status, 200);
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${u.conversationId}/operator-messages`, asOpA, { content: 'Hi, Priya here.' })).status, 201);
    assert.equal(errorCode(await u.returnToAi(u.conversationId)), 'HANDOFF_ALREADY_ACCEPTED');
    assert.equal((await u.send(u.conversationId, { content: 'Thanks Priya' }, nextKey())).json.mode, 'human');
    const history = await u.history(u.conversationId);
    assert.deepEqual(history.json.messages.map((m) => [m.role, m.content]), [['user', 'Is anyone there?'], ['operator', 'Hi, Priya here.'], ['user', 'Thanks Priya']]);
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${u.conversationId}/handoff/return-to-ai`, asOpA, {})).status, 200);
    assert.equal((await u.send(u.conversationId, { content: 'back with the AI' }, nextKey())).json.mode, 'ai');

    // The user can cancel a pending handoff; a closed conversation refuses everything.
    const v = await withConversation(await newUser(appA));
    assert.equal((await v.handoff(v.conversationId)).status, 201);
    assert.equal((await v.send(v.conversationId, { content: 'x' }, nextKey())).json.mode, 'human');
    const back = await v.returnToAi(v.conversationId);
    assert.equal(back.status, 200);
    assert.equal(back.json.conversation.status, 'active');
    assert.equal((await postgresPool.query("SELECT status FROM conversation_handoffs WHERE conversation_id = $1", [v.conversationId])).rows[0].status, 'cancelled');
    assert.equal((await v.returnToAi(v.conversationId)).status, 200, 'returning an already-active conversation is a no-op');
    await postgresPool.query("UPDATE conversations SET status = 'closed' WHERE id = $1", [v.conversationId]);
    assert.equal(errorCode(await v.send(v.conversationId, { content: 'hello?' }, nextKey())), 'CONVERSATION_CLOSED');
    assert.equal(errorCode(await v.handoff(v.conversationId)), 'CONVERSATION_CLOSED');
    assert.equal(errorCode(await v.returnToAi(v.conversationId)), 'CONVERSATION_CLOSED');
  });

  await t.test('usage and plan enforcement reuse the tenant subscription meter', async () => {
    const planId = randomUUID();
    await postgresPool.query(
      `INSERT INTO subscription_plans (id, name, monthly_price_cents, yearly_price_cents, ai_request_limit) VALUES ($1, 'Starter', 1000, 10000, 3)`,
      [planId],
    );
    const subscriptionId = randomUUID();
    await postgresPool.query(
      `INSERT INTO tenant_subscriptions (id, business_id, plan_id, status, billing_interval, unit_price_cents, currency, current_period_start, current_period_end)
       VALUES ($1, $2, $3, 'active', 'monthly', 1000, 'USD', CURRENT_TIMESTAMP - interval '1 day', CURRENT_TIMESTAMP + interval '29 days')`,
      [subscriptionId, bizM, planId],
    );
    const usage = async () => (await postgresPool.query('SELECT ai_request_count, ai_token_count::int AS ai_token_count FROM tenant_ai_usage_periods WHERE business_id = $1', [bizM])).rows;
    const u = await withConversation(await newUser(appM));
    const v = await withConversation(await newUser(appM));

    assert.equal((await u.send(u.conversationId, { content: 'one' }, nextKey())).status, 201);
    assert.deepEqual(await usage(), [{ ai_request_count: 1, ai_token_count: TOKENS_PER_TURN }], 'a mobile turn is metered against the tenant');
    // A failed AI call is refunded and stores nothing.
    const failed = await u.send(u.conversationId, { content: 'boom' }, nextKey());
    assert.ok(failed.status >= 500 || failed.status === 502 || failed.status === 503 || failed.status === 504, `AI failure status ${failed.status}`);
    assert.deepEqual(await usage(), [{ ai_request_count: 1, ai_token_count: TOKENS_PER_TURN }], 'failed AI call is refunded');
    // Replays are free.
    const key = nextKey();
    assert.equal((await v.send(v.conversationId, { content: 'two' }, key)).status, 201);
    assert.equal((await v.send(v.conversationId, { content: 'two' }, key)).status, 200);
    assert.deepEqual(await usage(), [{ ai_request_count: 2, ai_token_count: 2 * TOKENS_PER_TURN }]);
    assert.equal((await u.send(u.conversationId, { content: 'three' }, nextKey())).status, 201);
    // Mobile 09: every mobile turn is attributed to the mobile channel in the usage ledger.
    const ledger = (await postgresPool.query(
      `SELECT channel, status, input_tokens::int AS input_tokens, output_tokens::int AS output_tokens
         FROM tenant_ai_usage_events WHERE business_id = $1 ORDER BY created_at, id`, [bizM])).rows;
    assert.deepEqual(ledger.map((e) => [e.channel, e.status]), [['mobile', 'completed'], ['mobile', 'released'], ['mobile', 'completed'], ['mobile', 'completed']]);
    assert.deepEqual([ledger[0].input_tokens, ledger[0].output_tokens], [5, 5]);

    const calls = aiCalls();
    const limited = await v.send(v.conversationId, { content: 'four' }, nextKey());
    assert.equal(limited.status, 429);
    assert.equal(errorCode(limited), 'PLAN_AI_REQUEST_LIMIT_EXCEEDED');
    assert.equal(aiCalls(), calls, 'the AI service was not called');
    assert.deepEqual(await usage(), [{ ai_request_count: 3, ai_token_count: 3 * TOKENS_PER_TURN }]);
    // Reading history and listing remain available; creating a conversation does not use AI quota.
    assert.equal((await v.history(v.conversationId)).status, 200);

    await postgresPool.query("UPDATE tenant_subscriptions SET status = 'suspended' WHERE id = $1", [subscriptionId]);
    for (const res of [await v.create(), await v.send(v.conversationId, { content: 'five' }, nextKey())]) {
      assert.equal(res.status, 403);
      assert.equal(errorCode(res), 'SUBSCRIPTION_INACTIVE');
    }
    assert.equal(aiCalls(), calls);
  });

  await t.test('rate limiting: per end user, per IP, with Retry-After and no cross-user effect', async () => {
    const { default: express } = await import('express');
    const { createMobileConversationLimiters, createMobileConversationsRouter } = await import('../dist/modules/mobile-conversations/mobile-conversations.routes.js');
    const { errorHandler } = await import('../dist/middlewares/error-handler.js');
    const counts = new Map();
    const keys = [];
    const evaluator = {
      async consume(key, max) {
        keys.push(key);
        const used = (counts.get(key) ?? 0) + 1;
        counts.set(key, used);
        return { allowed: used <= 2, limit: 2, remaining: Math.max(0, 2 - used), retryAfterSeconds: 9 };
      },
    };
    const limited = express();
    limited.use(express.json());
    limited.use('/mobile/conversations', createMobileConversationsRouter(createMobileConversationLimiters({ evaluator, isEnabled: () => true })));
    limited.use(errorHandler);
    const limitedServer = limited.listen(0, '127.0.0.1');
    await once(limitedServer, 'listening');
    t.after(() => new Promise((resolve) => limitedServer.close(() => resolve())));
    const base = `http://127.0.0.1:${limitedServer.address().port}/mobile/conversations`;
    const hit = async (user) => {
      const res = await fetch(base, { headers: user.headers() });
      return { status: res.status, retryAfter: res.headers.get('retry-after'), body: await res.json() };
    };
    const a = await newUser(appA);
    const b = await newUser(appA);
    // The IP bucket (shared by both users, same test client) is the first to run dry at 2 requests.
    const first = await hit(a);
    const second = await hit(a);
    const third = await hit(a);
    assert.deepEqual([first.status, second.status, third.status], [200, 200, 429]);
    assert.equal(third.body.error.code, 'RATE_LIMIT_EXCEEDED');
    assert.equal(third.retryAfter, '9');
    assert.ok(keys.some((k) => k.includes('mobile_conv_ip')));
    // Unauthenticated callers are throttled before any token lookup.
    const anon = await fetch(base);
    assert.equal(anon.status, 429);

    // Per-user buckets are independent (use a fresh evaluator that only limits the user policies).
    const perUser = new Map();
    const userEvaluator = {
      async consume(key) {
        const used = (perUser.get(key) ?? 0) + 1;
        perUser.set(key, used);
        const isUser = key.includes(':u:');
        return { allowed: !isUser || used <= 2, limit: 2, remaining: 0, retryAfterSeconds: 4 };
      },
    };
    const app2 = express();
    app2.use(express.json());
    app2.use('/mobile/conversations', createMobileConversationsRouter(createMobileConversationLimiters({ evaluator: userEvaluator, isEnabled: () => true })));
    app2.use(errorHandler);
    const server2 = app2.listen(0, '127.0.0.1');
    await once(server2, 'listening');
    t.after(() => new Promise((resolve) => server2.close(() => resolve())));
    const hit2 = async (user) => (await fetch(`http://127.0.0.1:${server2.address().port}/mobile/conversations`, { headers: user.headers() })).status;
    assert.deepEqual([await hit2(a), await hit2(a), await hit2(a)], [200, 200, 429]);
    assert.equal(await hit2(b), 200, 'another user is not affected');
    assert.ok([...perUser.keys()].some((k) => k.includes(`u:${a.endUserId}`)), 'keyed by the verified end user');
  });

  await t.test('safe errors and secret hygiene', async () => {
    const res = await call('POST', '/mobile/conversations/not-a-uuid/messages', userA1.headers({ 'idempotency-key': nextKey() }), { content: 'x' });
    assert.equal(res.status, 400);
    for (const line of logged) {
      assert.ok(!line.includes(userA1.accessToken) && !line.includes(userA1.refreshToken), 'a raw token was logged');
    }
    const output = logged.join('\n');
    assert.ok(!/stack|at .*\(.*\.js:\d+/.test(JSON.stringify(res.json)));
    assert.ok(!output.includes('my secret question'), 'message content is never logged');
    assert.ok(logged.some((line) => line.includes('"eventType":"mobile.message_rejected"')));
    // Unknown mobile paths terminate in the mobile router.
    assert.equal(errorCode(await call('GET', '/mobile/conversations/' + randomUUID() + '/nope', userA1.headers())), 'NOT_FOUND');
    assert.equal(errorCode(await call('DELETE', '/mobile/conversations/' + randomUUID(), userA1.headers())), 'NOT_FOUND');
  });
});
