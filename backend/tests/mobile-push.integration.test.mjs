// Mobile 11: push token management and handoff-reply delivery against an isolated schema in the
// local Docker test database. FCM is a MOCK sender (scripted outcomes); no real Firebase is used.
// Skipped unless TEST_DATABASE_URL is set (127.0.0.1:5434/onussync_test only).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const newToken = () => `${randomBytes(8).toString('hex')}:APA91b${randomBytes(40).toString('base64url')}`;

test('live mobile push', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 240_000 }, async (t) => {
  const schema = `onussync_test_mobile_push_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  Object.assign(process.env, {
    DATABASE_URL: withSearchPath(databaseUrl, schema),
    AI_SERVICE_URL: 'http://127.0.0.1:9',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:5173', REDIS_ENABLED: 'false',
    MOBILE_PUSH_MAX_ATTEMPTS: '3', MOBILE_PUSH_RETRY_BASE_SECONDS: '30',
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
  const { runPushDeliveryBatch } = await import('../dist/modules/mobile-push/mobile-push.worker.js');
  const { enqueuePushDeliveries } = await import('../dist/modules/mobile-push/mobile-push.repository.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function call(method, path, headers, body) {
    const res = await fetch(`${api}${path}`, {
      method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null, text };
  }
  const errorCode = (res) => res.json?.error?.code;
  const q = async (sql, params = []) => (await postgresPool.query(sql, params)).rows;

  // --- Mock FCM: records every send and returns scripted outcomes (default: sent).
  const sent = [];
  let script = [];
  const mockSender = { async send(message) { sent.push(message); return script.shift() ?? { outcome: 'sent' }; } };
  const runBatch = () => runPushDeliveryBatch({ sender: mockSender, workerId: 'test-worker' });
  const settle = async (conversationId, count, eventType) => {
    for (let i = 0; i < 50; i += 1) {
      const rows = await q(`SELECT 1 FROM mobile_push_deliveries WHERE conversation_id = $1 ${eventType ? `AND event_type = '${eventType}'` : ''}`, [conversationId]);
      if (rows.length >= count) return rows.length;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return (await q('SELECT 1 FROM mobile_push_deliveries WHERE conversation_id = $1', [conversationId])).length;
  };
  const makeDue = () => q("UPDATE mobile_push_deliveries SET next_attempt_at = now() - interval '1 second' WHERE status = 'queued'");

  // --- Staff, tenants, assistants, apps.
  const [bizA, bizB, bizS] = Array.from({ length: 3 }, () => randomUUID());
  const [ownerA, opA, ownerB, ownerS] = Array.from({ length: 4 }, () => randomUUID());
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, name] of [[ownerA, 'owner-a'], [opA, 'op-a'], [ownerB, 'owner-b'], [ownerS, 'owner-s']]) {
    await q('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, `${name}@mp.test.local`]);
    await q('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await q("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta'), ($3, 'Suspendable')", [bizA, bizB, bizS]);
  await q(
    `INSERT INTO business_members (business_id, user_id, role)
     VALUES ($1, $4, 'owner'), ($1, $5, 'operator'), ($2, $6, 'owner'), ($3, $7, 'owner')`,
    [bizA, bizB, bizS, ownerA, opA, ownerB, ownerS],
  );
  async function staffLogin(email) {
    const res = await fetch(`${api}/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: `${email}@mp.test.local`, password: 'StrongPassword123!' }),
    });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  }
  const asOwnerA = await staffLogin('owner-a');
  const asOpA = await staffLogin('op-a');
  const asOwnerB = await staffLogin('owner-b');
  async function publishedAssistant(business, headers) {
    const created = await call('POST', `/businesses/${business}/assistants`, headers, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Help', fallbackMessage: 'Sorry', allowedKnowledgeScopes: ['public'],
    });
    assert.equal(created.status, 201, created.text);
    assert.equal((await call('POST', `/businesses/${business}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, headers, {})).status, 200);
    return created.json.assistant.id;
  }
  const assistantA = await publishedAssistant(bizA, asOwnerA);
  const assistantB = await publishedAssistant(bizB, asOwnerB);
  const makeApp = async (businessId, assistantId, packageName) => {
    const publicAppId = `ma_${randomBytes(24).toString('base64url')}`;
    const id = (await q(
      `INSERT INTO mobile_apps (business_id, assistant_id, public_app_id, name, android_package_name) VALUES ($1, $2, $3, 'App', $4) RETURNING id`,
      [businessId, assistantId, publicAppId, packageName],
    ))[0].id;
    return { id, publicAppId, businessId, packageName };
  };
  const appA = await makeApp(bizA, assistantA, 'com.alpha.push');
  const appA2 = await makeApp(bizA, assistantA, 'com.alpha.push2');
  const appB = await makeApp(bizB, assistantB, 'com.beta.push');

  const authCall = async (path, body) => {
    const res = await fetch(`${api}/mobile/auth${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  async function newDevice(appInfo) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = publicKey.export({ format: 'der', type: 'spki' });
    const deviceId = (await q(
      `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint, android_package_name)
       VALUES ($1, $2, $3, 'ecdsa-p256', $4, $5) RETURNING id`,
      [appInfo.businessId, appInfo.id, der.toString('base64'), sha256(der), appInfo.packageName],
    ))[0].id;
    const login = async () => {
      const issued = await authCall('/challenges', { publicAppId: appInfo.publicAppId, deviceId });
      assert.equal(issued.status, 201, JSON.stringify(issued.json));
      const signature = sign('sha256', Buffer.from(issued.json.signing.message, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
      const session = await authCall('/sessions', { publicAppId: appInfo.publicAppId, deviceId, challengeId: issued.json.challengeId, challenge: issued.json.challenge, signature });
      assert.equal(session.status, 201, JSON.stringify(session.json));
      return session.json.session;
    };
    const session = await login();
    const device = {
      app: appInfo, deviceId, login, session,
      endUserId: (await q('SELECT mobile_end_user_id FROM mobile_devices WHERE id = $1', [deviceId]))[0].mobile_end_user_id,
      headers: () => ({ authorization: `Bearer ${device.session.accessToken}` }),
      register: (body) => call('PUT', '/mobile/push/token', device.headers(), body),
      status: () => call('GET', '/mobile/push/token', device.headers()),
      unregister: () => call('DELETE', '/mobile/push/token', device.headers()),
      prefs: (body) => call('PATCH', '/mobile/push/preferences', device.headers(), body),
      logout: () => call('POST', '/mobile/auth/logout', device.headers(), {}),
      tokenRow: async () => (await q('SELECT * FROM mobile_push_tokens WHERE mobile_device_id = $1', [deviceId]))[0],
    };
    return device;
  }
  /** A device with a registered token and a conversation it owns (optionally already in handoff). */
  async function readyDevice(appInfo = appA, { handoff = false } = {}) {
    const device = await newDevice(appInfo);
    const token = newToken();
    assert.equal((await device.register({ token })).status, 201);
    const created = await call('POST', '/mobile/conversations', device.headers(), {});
    assert.equal(created.status, 201, created.text);
    const conversationId = created.json.conversation.id;
    if (handoff) assert.equal((await call('POST', `/mobile/conversations/${conversationId}/handoff`, device.headers(), { reason: 'Need a person' })).status, 201);
    return { device, token, conversationId };
  }
  const pushRows = (conversationId) => q('SELECT event_type, event_key, status, attempt_count, last_error_code FROM mobile_push_deliveries WHERE conversation_id = $1 ORDER BY created_at', [conversationId]);

  // =============================================================================================
  await t.test('authentication: a live Mobile 06 session is required on every push route', async () => {
    const d = await newDevice(appA);
    for (const [method, path, body] of [
      ['PUT', '/mobile/push/token', { token: newToken() }], ['GET', '/mobile/push/token'],
      ['DELETE', '/mobile/push/token'], ['PATCH', '/mobile/push/preferences', { handoffReplies: false }],
    ]) {
      for (const authorization of [undefined, 'Bearer nonsense', `Bearer ${d.session.refreshToken}`]) {
        const res = await call(method, path, authorization ? { authorization } : {}, body);
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal(errorCode(res), 'MOBILE_SESSION_INVALID');
      }
    }
    assert.equal(errorCode(await call('PUT', '/mobile/push/token', asOwnerA, { token: newToken() })), 'MOBILE_SESSION_INVALID', 'staff cookies are not a mobile session');
    assert.equal((await d.status()).headers.get('cache-control'), 'no-store');
  });

  await t.test('registration, update and rotation bind the token to the verified device; the token is never echoed', async () => {
    const d = await newDevice(appA);
    const first = newToken();
    const created = await d.register({ token: first, appVersionName: '1.0.0' });
    assert.equal(created.status, 201);
    assert.equal(created.json.status, 'registered');
    assert.ok(!created.text.includes(first), 'the token is not echoed');
    const row = await d.tokenRow();
    assert.equal(row.business_id, bizA);
    assert.equal(row.mobile_app_id, appA.id);
    assert.equal(row.fcm_token_hash, sha256(first));

    const same = await d.register({ token: first, preferences: { handoffStatus: false } });
    assert.equal(same.status, 200);
    assert.equal(same.json.status, 'updated');
    assert.deepEqual(same.json.preferences, { handoffReplies: true, handoffStatus: false, conversationUpdates: true });

    const second = newToken();
    const rotated = await d.register({ token: second });
    assert.equal(rotated.json.status, 'rotated');
    assert.equal((await q('SELECT count(*)::int AS n FROM mobile_push_tokens WHERE mobile_device_id = $1', [d.deviceId]))[0].n, 1);
    assert.equal((await d.tokenRow()).fcm_token_hash, sha256(second));
    assert.equal((await d.tokenRow()).notify_handoff_status, false, 'preferences survive rotation');

    const status = await d.status();
    assert.equal(status.json.registered, true);
    assert.ok(!status.text.includes(second));
    const actions = (await q("SELECT action FROM mobile_app_audit_events WHERE changes->>'deviceId' = $1 AND action LIKE 'mobile_push_token.%' ORDER BY created_at", [d.deviceId])).map((r) => r.action);
    assert.deepEqual(actions, ['mobile_push_token.registered', 'mobile_push_token.updated', 'mobile_push_token.rotated']);
    const audit = JSON.stringify(await q('SELECT changes FROM mobile_app_audit_events WHERE action LIKE $1', ['mobile_push_token.%']));
    assert.ok(![first, second, sha256(first), sha256(second)].some((secret) => audit.includes(secret)), 'audit rows carry no token or hash');
    assert.ok(!logged.some((line) => line.includes(first) || line.includes(second)), 'tokens are never logged');
  });

  await t.test('validation: client-supplied tenant, app, device, or customer identifiers are rejected', async () => {
    const d = await newDevice(appA);
    for (const extra of [{ businessId: bizB }, { tenantId: bizB }, { mobileAppId: appB.id }, { mobileDeviceId: randomUUID() }, { customerId: 'c-1' }, { userId: randomUUID() }]) {
      assert.equal(errorCode(await d.register({ token: newToken(), ...extra })), 'VALIDATION_ERROR');
    }
    for (const body of [{}, { token: 'short' }, { token: 'has space ' + 'x'.repeat(30) }, { token: newToken(), preferences: { evil: true } }]) {
      assert.equal(errorCode(await d.register(body)), 'VALIDATION_ERROR');
    }
    assert.equal(errorCode(await d.prefs({})), 'VALIDATION_ERROR');
    assert.equal(errorCode(await d.prefs({ handoffReplies: 'no' })), 'VALIDATION_ERROR');
    assert.equal(errorCode(await d.prefs({ handoffReplies: false })), 'PUSH_TOKEN_NOT_REGISTERED');
    assert.equal(await d.tokenRow(), undefined);
  });

  await t.test('cross-tenant isolation: tokens cannot be taken over, read, or enqueued across tenants', async () => {
    const a = await readyDevice(appA, { handoff: true });
    const b = await newDevice(appB);
    // Device B (another tenant) presenting A's token is refused and A's registration is untouched.
    const stolen = await b.register({ token: a.token });
    assert.equal(stolen.status, 409);
    assert.equal(errorCode(stolen), 'PUSH_TOKEN_CONFLICT');
    assert.ok(!stolen.text.includes(bizA));
    assert.equal((await a.device.tokenRow()).fcm_token_hash, sha256(a.token));
    assert.equal(await b.tokenRow(), undefined);
    // Same tenant, different app/device: also refused.
    assert.equal((await (await newDevice(appA2)).register({ token: a.token })).status, 409);
    // B's own status shows nothing of A's.
    assert.equal((await b.status()).json.registered, false);
    // A's conversation id is not reachable by B's session for notification purposes.
    assert.equal(await enqueuePushDeliveries({ businessId: bizB, conversationId: a.conversationId, eventType: 'handoff_reply', eventKey: 'x:1' }), 0);
    // B unregistering/updating affects only B.
    assert.equal((await b.unregister()).status, 204);
    assert.ok(await a.device.tokenRow());
    assert.equal((await b.prefs({ handoffReplies: false })).status, 404);
    // A token whose old holder's device was revoked can move to a new device.
    await q("UPDATE mobile_devices SET status = 'revoked', revoked_at = now() WHERE id = $1", [a.device.deviceId]);
    const heir = await newDevice(appA);
    assert.equal((await heir.register({ token: a.token })).status, 201);
    assert.equal(await a.device.tokenRow(), undefined);
  });

  await t.test('handoff reply: generic push to the owner only, sent once, with no sensitive payload', async () => {
    const owner = await readyDevice(appA, { handoff: true });
    const bystander = await readyDevice(appA, { handoff: true });
    const secretReply = 'Your appointment code is 998877, call me on +15551234567 or mail jane@example.com';
    await settle(owner.conversationId, 0);
    sent.length = 0;

    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${owner.conversationId}/handoff/accept`, asOpA, {})).status, 200);
    assert.equal(await settle(owner.conversationId, 1, 'handoff_status'), 1);
    const key = `reply-${randomUUID()}`;
    const reply = await call('POST', `/businesses/${bizA}/conversations/${owner.conversationId}/operator-messages`, { ...asOpA, 'idempotency-key': key }, { content: secretReply });
    assert.equal(reply.status, 201, reply.text);
    // The same request replayed (network retry / double click) stores nothing new and queues nothing.
    const replay = await call('POST', `/businesses/${bizA}/conversations/${owner.conversationId}/operator-messages`, { ...asOpA, 'idempotency-key': key }, { content: secretReply });
    assert.equal(replay.status, 200);
    assert.equal(await settle(owner.conversationId, 2), 2);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual((await pushRows(owner.conversationId)).map((r) => r.event_type), ['handoff_status', 'handoff_reply']);

    const result = await runBatch();
    assert.equal(result.sent, 2);
    assert.equal(sent.length, 2);
    assert.ok(sent.every((message) => message.token === owner.token && message.conversationId === owner.conversationId));
    assert.deepEqual(sent.map((m) => m.eventType).sort(), ['handoff_reply', 'handoff_status']);
    assert.deepEqual(await pushRows(bystander.conversationId), [], 'another customer in the same tenant gets nothing');
    // The stored outbox row holds identifiers only; the reply text exists in no push table.
    const stored = JSON.stringify(await q('SELECT * FROM mobile_push_deliveries'));
    assert.ok(!/998877|5551234567|jane@example/.test(stored));

    // Re-running the worker never re-sends a delivered event.
    await runBatch();
    assert.equal(sent.length, 2);
    // The reply itself is fetched through the authenticated conversation API.
    const history = await call('GET', `/mobile/conversations/${owner.conversationId}/messages`, owner.device.headers());
    assert.ok(history.json.messages.some((m) => m.role === 'operator' && m.content === secretReply));
    assert.equal((await owner.device.tokenRow()).last_sent_at !== null, true);
  });

  await t.test('duplicate prevention at the database: the same event key never queues twice per device', async () => {
    const d = await readyDevice(appA, { handoff: true });
    const params = { businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:fixed-key' };
    assert.equal(await enqueuePushDeliveries(params), 1);
    assert.equal(await enqueuePushDeliveries(params), 0);
    assert.equal(await enqueuePushDeliveries({ ...params, eventKey: 'reply:other-key' }), 1);
    // Concurrent producers of the same fact still yield one row.
    const key = { ...params, eventKey: 'reply:race' };
    const counts = await Promise.all(Array.from({ length: 6 }, () => enqueuePushDeliveries(key)));
    assert.equal(counts.reduce((a, b) => a + b, 0), 1);
    // Two workers cannot claim the same row.
    sent.length = 0;
    await Promise.all([runBatch(), runBatch(), runBatch()]);
    assert.equal(sent.filter((m) => m.conversationId === d.conversationId).length, 3);
  });

  await t.test('transient FCM failures retry with bounded attempts and backoff, then fail', async () => {
    const d = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped'");
    sent.length = 0;
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:retry' });
    script = [{ outcome: 'retryable', code: 'fcm_unavailable', retryAfterSeconds: null }, { outcome: 'retryable', code: 'fcm_rate_limited', retryAfterSeconds: 90 }];
    assert.equal((await runBatch()).retried, 1);
    let [row] = await pushRows(d.conversationId);
    assert.deepEqual([row.status, row.attempt_count, row.last_error_code], ['queued', 1, 'fcm_unavailable']);
    const waiting = (await q("SELECT next_attempt_at > now() + interval '10 seconds' AS later FROM mobile_push_deliveries WHERE conversation_id = $1", [d.conversationId]))[0];
    assert.equal(waiting.later, true, 'the retry is scheduled in the future');
    assert.equal((await runBatch()).claimed, 0, 'not due yet: nothing is sent');
    await makeDue();
    assert.equal((await runBatch()).retried, 1);
    const hinted = (await q("SELECT next_attempt_at > now() + interval '80 seconds' AS later FROM mobile_push_deliveries WHERE conversation_id = $1", [d.conversationId]))[0];
    assert.equal(hinted.later, true, 'Retry-After is honored');
    // The third (final) attempt fails transiently: the budget is spent, so the delivery fails.
    script = [{ outcome: 'retryable', code: 'fcm_unavailable', retryAfterSeconds: null }];
    await makeDue();
    assert.equal((await runBatch()).failed, 1);
    [row] = await pushRows(d.conversationId);
    assert.deepEqual([row.status, row.attempt_count], ['failed', 3]);
    await makeDue();
    assert.equal((await runBatch()).claimed, 0);
    assert.ok(await d.device.tokenRow(), 'a transient failure never removes the token');

    // A success after a retry completes normally.
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:retry-then-ok' });
    script = [{ outcome: 'retryable', code: 'fcm_network_error', retryAfterSeconds: null }];
    await runBatch(); await makeDue(); await runBatch();
    assert.equal((await pushRows(d.conversationId)).find((r) => r.event_key === 'reply:retry-then-ok').status, 'sent');
  });

  await t.test('a crashed worker lease is recovered and the delivery is retried', async () => {
    const d = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:lease' });
    await q("UPDATE mobile_push_deliveries SET status = 'leased', lease_token = gen_random_uuid(), lease_expires_at = now() - interval '1 second', attempt_count = 1 WHERE conversation_id = $1", [d.conversationId]);
    sent.length = 0;
    const result = await runBatch();
    assert.equal(result.recovered, 1);
    assert.equal(result.sent, 1);
  });

  await t.test('invalid or unregistered tokens are removed; a rotated token is not undone', async () => {
    const d = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:bad-1' });
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_status', eventKey: 'status:bad-2' });
    // One delivery per batch: the second is still queued when the first reveals the dead token.
    const dead = { async send() { return { outcome: 'invalid_token', code: 'fcm_unregistered' }; } };
    const result = await runPushDeliveryBatch({ sender: dead, workerId: 'dead', limit: 1 });
    assert.equal(result.failed, 1);
    assert.equal(await d.device.tokenRow(), undefined, 'the dead token is deleted');
    const rows = await pushRows(d.conversationId);
    assert.deepEqual(rows.map((r) => r.status).sort(), ['failed', 'skipped'].sort(), 'other queued deliveries for the dead token are skipped');
    assert.equal((await q("SELECT count(*)::int AS n FROM mobile_app_audit_events WHERE action = 'mobile_push_token.invalidated' AND changes->>'deviceId' = $1", [d.device.deviceId]))[0].n, 1);
    assert.equal((await d.device.status()).json.registered, false, 'the SDK sees it must re-register');

    // The device registers a fresh token after the old one was rejected; nothing is left over.
    assert.equal((await d.device.register({ token: newToken() })).status, 201);

    // Race: FCM rejects the OLD token after the device already rotated to a new one.
    const r = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    await enqueuePushDeliveries({ businessId: bizA, conversationId: r.conversationId, eventType: 'handoff_reply', eventKey: 'reply:race' });
    const racing = { async send() { await r.device.register({ token: newToken() }); return { outcome: 'invalid_token', code: 'fcm_unregistered' }; } };
    await runPushDeliveryBatch({ sender: racing, workerId: 'race' });
    assert.ok(await r.device.tokenRow(), 'the freshly rotated token survives the stale rejection');
  });

  await t.test('logout, logout-all, session revoke and device revocation remove the token and cancel queued pushes', async () => {
    // Logout of the only session.
    const one = await readyDevice(appA, { handoff: true });
    await enqueuePushDeliveries({ businessId: bizA, conversationId: one.conversationId, eventType: 'handoff_reply', eventKey: 'reply:before-logout' });
    assert.equal((await one.device.logout()).status, 204);
    assert.equal(await one.device.tokenRow(), undefined);
    assert.ok((await pushRows(one.conversationId)).every((row) => row.status !== 'queued'));
    sent.length = 0;
    await runBatch();
    assert.equal(sent.filter((m) => m.conversationId === one.conversationId).length, 0);
    assert.ok((await q("SELECT 1 FROM mobile_app_audit_events WHERE action = 'mobile_push_token.removed' AND changes->>'deviceId' = $1", [one.device.deviceId])).length === 1);

    // Two live sessions on one device: logging one out keeps the token; the last removes it.
    const two = await readyDevice(appA);
    const second = await two.device.login();
    assert.equal((await call('POST', '/mobile/auth/logout', { authorization: `Bearer ${second.accessToken}` }, {})).status, 204);
    assert.ok(await two.device.tokenRow(), 'another session is still signed in');
    assert.equal((await two.device.logout()).status, 204);
    assert.equal(await two.device.tokenRow(), undefined);

    // Logout-all.
    const all = await readyDevice(appA);
    await all.device.login();
    assert.equal((await call('POST', '/mobile/auth/logout-all', all.device.headers(), {})).status, 200);
    assert.equal(await all.device.tokenRow(), undefined);

    // Staff device revocation.
    const revoked = await readyDevice(appA);
    assert.equal((await call('POST', `/businesses/${bizA}/mobile-apps/${appA.id}/devices/${revoked.device.deviceId}/revoke`, asOwnerA, {})).status, 200);
    assert.equal(await revoked.device.tokenRow(), undefined);
    assert.equal(errorCode(await revoked.device.register({ token: newToken() })), 'MOBILE_SESSION_INVALID', 'a revoked device cannot register a token');

    // Staff session sign-out (non-revoking) removes the token too.
    const signedOut = await readyDevice(appA);
    assert.equal((await call('POST', `/businesses/${bizA}/mobile-apps/${appA.id}/devices/${signedOut.device.deviceId}/sessions/revoke`, asOwnerA, {})).status, 200);
    assert.equal(await signedOut.device.tokenRow(), undefined);

    // Explicit unregister is idempotent.
    const explicit = await readyDevice(appA);
    assert.equal((await explicit.device.unregister()).status, 204);
    assert.equal((await explicit.device.unregister()).status, 204);
    assert.equal((await explicit.device.status()).json.registered, false);
    // Unregistering does not log the device out.
    assert.equal((await call('GET', '/mobile/conversations', explicit.device.headers())).status, 200);

    // Refresh-token reuse (session compromise) removes the token as well.
    const stolen = await readyDevice(appA);
    const refreshed = await authCall('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: stolen.device.session.refreshToken });
    assert.equal(refreshed.status, 200);
    assert.ok(await stolen.device.tokenRow(), 'normal rotation keeps the token');
    await authCall('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: stolen.device.session.refreshToken });
    assert.equal(await stolen.device.tokenRow(), undefined, 'reuse detection revokes the family and the token');
  });

  await t.test('suspended tenants and disabled apps: no registration, no delivery', async () => {
    // Suspension after enqueue: the worker re-checks and skips; FCM is never called.
    const s = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    await enqueuePushDeliveries({ businessId: bizA, conversationId: s.conversationId, eventType: 'handoff_reply', eventKey: 'reply:suspend' });
    await q("UPDATE businesses SET status = 'suspended', suspended_at = now(), suspended_reason = 'test' WHERE id = $1", [bizA]);
    sent.length = 0;
    assert.equal((await runBatch()).skipped, 1);
    assert.equal(sent.length, 0);
    assert.equal((await pushRows(s.conversationId))[0].last_error_code, 'tenant_suspended');
    assert.equal(await enqueuePushDeliveries({ businessId: bizA, conversationId: s.conversationId, eventType: 'handoff_reply', eventKey: 'reply:suspended-2' }), 0, 'nothing is queued for a suspended tenant');
    assert.equal(errorCode(await s.device.register({ token: newToken() })), 'TENANT_SUSPENDED');
    await q("UPDATE businesses SET status = 'active', suspended_at = NULL, suspended_reason = NULL WHERE id = $1", [bizA]);

    // Disabling the app through the staff API removes its tokens and skips queued pushes.
    const appDisable = await makeApp(bizA, assistantA, 'com.alpha.disable');
    const dd = await readyDevice(appDisable, { handoff: true });
    await enqueuePushDeliveries({ businessId: bizA, conversationId: dd.conversationId, eventType: 'handoff_reply', eventKey: 'reply:disable' });
    assert.equal((await call('PUT', `/businesses/${bizA}/mobile-apps/${appDisable.id}/status`, asOwnerA, { status: 'disabled' })).status, 200);
    assert.equal(await dd.device.tokenRow(), undefined);
    assert.ok((await pushRows(dd.conversationId)).every((row) => row.status !== 'queued'));
    assert.ok(['MOBILE_APP_DISABLED', 'MOBILE_SESSION_INVALID'].includes(errorCode(await dd.device.register({ token: newToken() }))));

    // Defense in depth: even if a disabled app slipped a row through, send-time checks skip it.
    const late = await readyDevice(appA2, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    await enqueuePushDeliveries({ businessId: bizA, conversationId: late.conversationId, eventType: 'handoff_reply', eventKey: 'reply:late' });
    await q("UPDATE mobile_apps SET status = 'disabled' WHERE id = $1", [appA2.id]);
    sent.length = 0;
    await runBatch();
    assert.equal(sent.length, 0);
    assert.equal((await pushRows(late.conversationId))[0].last_error_code, 'app_disabled');
  });

  await t.test('notification preferences are respected at enqueue and at send time', async () => {
    const d = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    assert.equal((await d.device.prefs({ handoffReplies: false })).status, 200);
    assert.equal(await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:off' }), 0);
    assert.equal(await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_status', eventKey: 'status:on' }), 1);
    // Turned off after enqueue.
    assert.equal((await d.device.prefs({ handoffStatus: false })).status, 200);
    sent.length = 0;
    await runBatch();
    assert.equal(sent.length, 0);
    assert.equal((await pushRows(d.conversationId)).at(-1).last_error_code, 'preference_off');
    // Conversation updates (closing) honor their own preference.
    assert.equal(await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'conversation_update', eventKey: 'closed:x:1' }), 1);
  });

  await t.test('session expiry: no live session means no push; refresh rotation keeps delivery working', async () => {
    const d = await readyDevice(appA, { handoff: true });
    await q("UPDATE mobile_push_deliveries SET status = 'skipped' WHERE status = 'queued'");
    // A refresh rotation does not interrupt delivery.
    const refreshed = await authCall('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: d.device.session.refreshToken });
    assert.equal(refreshed.status, 200);
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:after-refresh' });
    sent.length = 0;
    assert.equal((await runBatch()).sent, 1);
    // Refresh token expires with no re-login: the device is skipped, FCM untouched.
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:expired' });
    await q("UPDATE mobile_sessions SET refresh_expires_at = now() - interval '1 second', access_expires_at = now() - interval '2 seconds', created_at = now() - interval '1 hour' WHERE mobile_device_id = $1", [d.device.deviceId]);
    sent.length = 0;
    assert.equal((await runBatch()).skipped, 1);
    assert.equal(sent.length, 0);
    assert.equal((await pushRows(d.conversationId)).at(-1).last_error_code, 'no_live_session');
    // After a fresh login the token (still registered) works again for new events.
    const relog = await d.device.login();
    d.device.session = relog;
    await enqueuePushDeliveries({ businessId: bizA, conversationId: d.conversationId, eventType: 'handoff_reply', eventKey: 'reply:relogin' });
    assert.equal((await runBatch()).sent, 1);
  });

  await t.test('conversation actions never wait for, or fail because of, push delivery', async () => {
    const d = await readyDevice(appA, { handoff: true });
    // No worker running and no FCM configured at all: staff actions still succeed instantly.
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${d.conversationId}/handoff/accept`, asOpA, {})).status, 200);
    const started = Date.now();
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${d.conversationId}/operator-messages`, asOpA, { content: 'Hello' })).status, 201);
    assert.ok(Date.now() - started < 2000);
    // Closing notifies once (idempotent status writes do not double up).
    assert.equal((await call('PATCH', `/businesses/${bizA}/conversations/${d.conversationId}`, asOpA, { status: 'closed' })).status, 200);
    assert.equal(await settle(d.conversationId, 1, 'conversation_update'), 1);
    assert.equal((await call('PATCH', `/businesses/${bizA}/conversations/${d.conversationId}`, asOpA, { status: 'closed' })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await pushRows(d.conversationId)).filter((r) => r.event_type === 'conversation_update').length, 1);
    // Return to AI after a handoff notifies too.
    const e = await readyDevice(appA, { handoff: true });
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${e.conversationId}/handoff/return-to-ai`, asOpA, {})).status, 200);
    assert.equal(await settle(e.conversationId, 1, 'handoff_status'), 1);
    // A non-mobile (playground) conversation never produces push rows.
    const playground = await call('POST', `/businesses/${bizA}/conversations`, asOwnerA, { assistantId: assistantA });
    if (playground.status === 201) {
      assert.equal(await enqueuePushDeliveries({ businessId: bizA, conversationId: playground.json.conversation.id, eventType: 'handoff_reply', eventKey: 'reply:pg' }), 0);
    }
  });

  await t.test('rate limiting: per verified device and per IP, with no cross-device effect', async () => {
    const { default: express } = await import('express');
    const { createMobilePushLimiters, createMobilePushRouter } = await import('../dist/modules/mobile-push/mobile-push.routes.js');
    const { errorHandler } = await import('../dist/middlewares/error-handler.js');
    const counts = new Map();
    const keys = [];
    const evaluator = {
      async consume(key) {
        keys.push(key);
        const used = (counts.get(key) ?? 0) + 1;
        counts.set(key, used);
        const limit = key.includes(':d:') ? 2 : 100;
        return { allowed: used <= limit, limit, remaining: 0, retryAfterSeconds: 7 };
      },
    };
    const limited = express();
    limited.use(express.json());
    limited.use('/mobile/push', createMobilePushRouter(createMobilePushLimiters({ evaluator, isEnabled: () => true })));
    limited.use(errorHandler);
    const limitedServer = limited.listen(0, '127.0.0.1');
    await once(limitedServer, 'listening');
    t.after(() => new Promise((resolve) => limitedServer.close(() => resolve())));
    const hit = async (device) => {
      const res = await fetch(`http://127.0.0.1:${limitedServer.address().port}/mobile/push/token`, { headers: device.headers() });
      return { status: res.status, retryAfter: res.headers.get('retry-after'), body: await res.json() };
    };
    const x = await newDevice(appA);
    const y = await newDevice(appA);
    assert.deepEqual([(await hit(x)).status, (await hit(x)).status], [200, 200]);
    const blocked = await hit(x);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'RATE_LIMIT_EXCEEDED');
    assert.equal(blocked.retryAfter, '7');
    assert.equal((await hit(y)).status, 200, 'another device has its own bucket');
    assert.ok(keys.some((k) => k.includes('mobile_push_ip')) && keys.some((k) => k.includes('mobile_push_device')));
  });
});
