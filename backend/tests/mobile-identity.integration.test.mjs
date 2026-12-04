// Mobile 08: optional verified customer identity and cross-device conversation history, against an
// isolated schema. Covers staff key management, assertion verification and expiry, nonce binding
// and replay, anonymous-to-identified linking, multi-device identity and history, unlink,
// unauthorized linking and takeover attempts, cross-tenant/app isolation, suspension,
// subscription and disabled-app enforcement, concurrency, and that no secret reaches the database
// or the logs. Skipped unless TEST_DATABASE_URL is set (local Docker test database only).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { makeBusinessKey, signAssertion } from './helpers/mobile-identity-assertions.mjs';
import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test('live mobile customer identity', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 240_000 }, async (t) => {
  const schema = `onussync_test_mobile_identity_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  Object.assign(process.env, {
    DATABASE_URL: withSearchPath(databaseUrl, schema),
    AI_SERVICE_URL: 'http://127.0.0.1:8001',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
    MOBILE_AUTH_CHALLENGES_PER_DEVICE_PER_HOUR: '40',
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

  const call = async (method, path, headers = {}, body) => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null, text };
  };
  const code = (res) => res.json?.error?.code;
  const sha256 = (value) => createHash('sha256').update(value).digest('hex');

  // --- Fixtures --------------------------------------------------------------------------------
  const [bizA, bizB, bizS, bizM] = Array.from({ length: 4 }, () => randomUUID());
  const [ownerA, opA, ownerB] = Array.from({ length: 3 }, () => randomUUID());
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'mi-owner-a@test.local'], [opA, 'mi-op-a@test.local'], [ownerB, 'mi-owner-b@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta'), ($3, 'Gamma'), ($4, 'Delta')", [bizA, bizB, bizS, bizM]);
  await postgresPool.query(
    "INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($1, $4, 'operator'), ($2, $5, 'owner')",
    [bizA, bizB, ownerA, opA, ownerB],
  );

  async function staffLogin(email) {
    const res = await call('POST', '/auth/login', {}, { email, password: 'StrongPassword123!' });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  }
  const asOwnerA = await staffLogin('mi-owner-a@test.local');
  const asOpA = await staffLogin('mi-op-a@test.local');
  const asOwnerB = await staffLogin('mi-owner-b@test.local');

  async function publishedAssistant(business, headers) {
    const created = await call('POST', `/businesses/${business}/assistants`, headers, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Help', fallbackMessage: 'Sorry',
    });
    assert.equal(created.status, 201, created.text);
    assert.equal((await call('POST', `/businesses/${business}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, headers, {})).status, 200);
    return created.json.assistant.id;
  }
  const assistantA = await publishedAssistant(bizA, asOwnerA);
  const assistantB = await publishedAssistant(bizB, asOwnerB);
  const [asstS, asstM] = [randomUUID(), randomUUID()];
  await postgresPool.query('INSERT INTO assistants (id, business_id, location_id) VALUES ($1, $3, NULL), ($2, $4, NULL)', [asstS, asstM, bizS, bizM]);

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
  const appA2 = await makeApp(bizA, assistantA, 'com.alpha.other');
  const appD = await makeApp(bizA, assistantA, 'com.alpha.disabled');
  const appB = await makeApp(bizB, assistantB, 'com.beta.app');
  const appS = await makeApp(bizS, asstS, 'com.gamma.app');
  const appM = await makeApp(bizM, asstM, 'com.delta.app');

  // --- Device and session helpers (Mobile 05/06 have their own suites) -------------------------
  async function newUser(appInfo) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = publicKey.export({ format: 'der', type: 'spki' });
    const deviceId = (await postgresPool.query(
      `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint, android_package_name)
       VALUES ($1, $2, $3, 'ecdsa-p256', $4, $5) RETURNING id`,
      [appInfo.businessId, appInfo.id, der.toString('base64'), sha256(der), appInfo.packageName],
    )).rows[0].id;
    const issued = (await call('POST', '/mobile/auth/challenges', {}, { publicAppId: appInfo.publicAppId, deviceId })).json;
    const signature = sign('sha256', Buffer.from(issued.signing.message, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
    const created = await call('POST', '/mobile/auth/sessions', {}, {
      publicAppId: appInfo.publicAppId, deviceId, challengeId: issued.challengeId, challenge: issued.challenge, signature,
    });
    assert.equal(created.status, 201, created.text);
    const session = created.json.session;
    const headers = () => ({ authorization: `Bearer ${session.accessToken}` });
    const user = {
      deviceId, app: appInfo, session,
      endUserId: async () => (await postgresPool.query('SELECT mobile_end_user_id FROM mobile_devices WHERE id = $1', [deviceId])).rows[0].mobile_end_user_id,
      status: () => call('GET', '/mobile/identity', headers()),
      nonce: () => call('POST', '/mobile/identity/nonces', headers(), {}),
      link: (assertion, extra = {}) => call('POST', '/mobile/identity/link', headers(), { assertion, ...extra }),
      unlink: () => call('POST', '/mobile/identity/unlink', headers(), {}),
      createConversation: () => call('POST', '/mobile/conversations', { ...headers(), 'idempotency-key': randomUUID() }, {}),
      list: () => call('GET', '/mobile/conversations?limit=50', headers()),
      get: (id) => call('GET', `/mobile/conversations/${id}`, headers()),
      history: (id, query = '') => call('GET', `/mobile/conversations/${id}/messages${query}`, headers()),
    };
    return user;
  }
  const secrets = new Set();
  /** The business backend: ask the device for a nonce, then sign an assertion containing it. */
  async function assertionFor(user, key, sub, { claims, header, publicAppId = user.app.publicAppId, nonce } = {}) {
    const issued = nonce ?? (await user.nonce()).json.nonce;
    const token = signAssertion(key, { publicAppId, sub, nonce: issued, claims, header });
    secrets.add(token); secrets.add(issued);
    return token;
  }
  const linkAs = async (user, key, sub) => user.link(await assertionFor(user, key, sub));
  async function conversationWithMessages(user, text) {
    const created = await user.createConversation();
    assert.equal(created.status, 201, created.text);
    const id = created.json.conversation.id;
    await postgresPool.query(
      `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content)
       VALUES ($1, $2, 1, 'user', $3), ($1, $2, 2, 'assistant', $4)`,
      [user.app.businessId, id, text, `reply to ${text}`],
    );
    await postgresPool.query('UPDATE conversations SET message_count = 2, last_message_at = now() WHERE id = $1', [id]);
    return id;
  }
  const listedIds = async (user) => (await user.list()).json.conversations.map((c) => c.id).sort();
  const audit = async (appInfo, action) => (await postgresPool.query(
    'SELECT * FROM mobile_app_audit_events WHERE mobile_app_id = $1 AND action = $2 ORDER BY created_at, id', [appInfo.id, action],
  )).rows;
  const endUsersOf = async (appInfo, sub) => (await postgresPool.query(
    'SELECT id FROM mobile_end_users WHERE mobile_app_id = $1 AND external_user_id = $2', [appInfo.id, sub],
  )).rows;

  // --- Register verification keys through the staff API ----------------------------------------
  const keyA = makeBusinessKey('ES256', 'alpha-prod-1');
  const keyAed = makeBusinessKey('EdDSA', 'alpha-ed-1');
  const keyB = makeBusinessKey('ES256', 'beta-prod-1');
  const keysUrl = (business, appInfo) => `/businesses/${business}/mobile-apps/${appInfo.id}/identity-keys`;
  const registerKey = (headers, business, appInfo, key) => call('POST', keysUrl(business, appInfo), headers, {
    keyId: key.keyId, algorithm: key.algorithm, publicKey: key.publicKeyBase64,
  });

  // =============================================================================================
  await t.test('staff key management: owners register and revoke, operators only view, tenants are isolated', async () => {
    const created = await registerKey(asOwnerA, bizA, appA, keyA);
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(Object.keys(created.json.key).sort(), ['algorithm', 'createdAt', 'keyId', 'publicKeyFingerprint', 'revokedAt', 'status']);
    assert.ok(!created.text.includes(keyA.publicKeyBase64), 'the stored key material is not echoed back');
    assert.equal((await registerKey(asOwnerA, bizA, appA, keyAed)).status, 201);
    assert.equal((await registerKey(asOwnerB, bizB, appB, keyB)).status, 201);

    // Same keyId: conflict. The same keyId is free in another app.
    assert.equal(code(await registerKey(asOwnerA, bizA, appA, keyA)), 'IDENTITY_KEY_EXISTS');

    // Operators may list, never register or revoke.
    assert.equal((await call('GET', keysUrl(bizA, appA), asOpA)).json.keys.length, 2);
    assert.equal((await registerKey(asOpA, bizA, appA, makeBusinessKey('ES256', 'op-key'))).status, 403);
    assert.equal((await call('DELETE', `${keysUrl(bizA, appA)}/alpha-ed-1`, asOpA)).status, 403);

    // CSRF and authentication are required.
    assert.equal((await call('POST', keysUrl(bizA, appA), { cookie: asOwnerA.cookie }, { keyId: 'x', algorithm: 'ES256', publicKey: keyA.publicKeyBase64 })).status, 403);
    assert.equal((await call('GET', keysUrl(bizA, appA))).status, 401);

    // Another tenant's owner sees and changes nothing, and cannot probe for existence.
    assert.equal((await call('GET', keysUrl(bizA, appA), asOwnerB)).status, 403, 'not a member of tenant A');
    assert.equal((await call('GET', keysUrl(bizB, appA), asOwnerB)).status, 404, 'tenant A app via tenant B URL');
    assert.equal((await registerKey(asOwnerB, bizB, appA, makeBusinessKey('ES256', 'evil'))).status, 404);
    assert.equal((await call('DELETE', `${keysUrl(bizB, appA)}/alpha-prod-1`, asOwnerB)).status, 404);

    // Invalid material and client-supplied tenants are refused.
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const priv = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'pkcs8' });
    for (const bad of [{ publicKey: rsa }, { publicKey: priv }, { algorithm: 'HS256' }, { keyId: 'bad id' }, { businessId: bizB }]) {
      const res = await call('POST', keysUrl(bizA, appA), asOwnerA, { keyId: 'zz', algorithm: 'ES256', publicKey: keyA.publicKeyBase64, ...bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }

    // Active keys are capped per app.
    for (let i = 0; i < 3; i += 1) assert.equal((await registerKey(asOwnerA, bizA, appA2, makeBusinessKey('ES256', `cap-${i}`))).status, 201);
    assert.equal((await registerKey(asOwnerA, bizA, appA2, makeBusinessKey('EdDSA', 'cap-3'))).status, 201);
    assert.equal((await registerKey(asOwnerA, bizA, appA2, makeBusinessKey('EdDSA', 'cap-4'))).status, 201);
    assert.equal(code(await registerKey(asOwnerA, bizA, appA2, makeBusinessKey('EdDSA', 'cap-5'))), 'IDENTITY_KEY_LIMIT_REACHED');

    const events = await audit(appA, 'mobile_identity_key.created');
    assert.equal(events.length, 2);
    assert.equal(events[0].actor_user_id, ownerA);
    assert.ok(!JSON.stringify(events).includes(keyA.publicKeyBase64));
  });

  await t.test('anonymous users keep working and the identity API requires a device session', async () => {
    const anon = await newUser(appA);
    assert.deepEqual((await anon.status()).json, { identified: false });
    const conversation = await conversationWithMessages(anon, 'hello as anonymous');
    assert.equal((await anon.history(conversation)).status, 200);
    assert.equal((await postgresPool.query('SELECT external_user_id FROM mobile_end_users WHERE id = $1', [await anon.endUserId()])).rows[0].external_user_id, null);

    for (const [method, path] of [['GET', '/mobile/identity'], ['POST', '/mobile/identity/nonces'], ['POST', '/mobile/identity/link'], ['POST', '/mobile/identity/unlink']]) {
      for (const headers of [{}, { authorization: 'Bearer oma_' + 'A'.repeat(43) }, { authorization: `Bearer ${anon.session.refreshToken}` }, asOwnerA]) {
        const res = await call(method, path, headers, method === 'GET' ? undefined : {});
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal(code(res), 'MOBILE_SESSION_INVALID');
      }
    }
  });

  await t.test('anonymous -> identified: the same end user becomes the customer and keeps its conversations', async () => {
    const user = await newUser(appA);
    const before = await user.endUserId();
    const conversation = await conversationWithMessages(user, 'before login');

    const nonce = await user.nonce();
    assert.equal(nonce.status, 201);
    assert.match(nonce.json.nonce, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(new Date(nonce.json.expiresAt).getTime() > Date.now());
    const stored = (await postgresPool.query('SELECT * FROM mobile_identity_nonces WHERE nonce_hash = $1', [sha256(nonce.json.nonce)])).rows[0];
    assert.equal(stored.mobile_device_id, user.deviceId);
    assert.equal(stored.business_id, bizA);
    assert.ok(!JSON.stringify(stored).includes(nonce.json.nonce), 'the raw nonce is not stored');

    // Concurrent nonce issuance respects per-device hourly cap without racing past it.
    const { createIdentityNonce } = await import('../dist/modules/mobile-identity/mobile-identity.repository.js');
    const raceUser = await newUser(appA);
    const raceResults = await Promise.all(
      Array.from({ length: 10 }, () => createIdentityNonce({
        scope: { businessId: bizA, mobileAppId: appA.id, mobileDeviceId: raceUser.deviceId },
        nonceHash: sha256(randomUUID()),
        ttlSeconds: 300,
        perDeviceCap: 3,
      })),
    );
    assert.equal(raceResults.filter((r) => r !== null).length, 3, 'at most perDeviceCap nonces are issued concurrently');

    const token = await assertionFor(user, keyA, 'cust-100', { nonce: nonce.json.nonce });
    const linked = await user.link(token);
    assert.equal(linked.status, 200, linked.text);
    assert.deepEqual(linked.json, { identified: true, mergedWithExistingCustomer: false, movedConversations: 0, alreadyLinked: false });
    assert.ok(!linked.text.includes('cust-100') && !linked.text.includes(bizA), 'nothing identifying is echoed');

    assert.equal(await user.endUserId(), before, 'first device: converted in place');
    const row = (await postgresPool.query('SELECT * FROM mobile_end_users WHERE id = $1', [before])).rows[0];
    assert.equal(row.external_user_id, 'cust-100');
    assert.equal(row.business_id, bizA);
    assert.deepEqual((await user.status()).json, { identified: true });
    assert.equal((await user.get(conversation)).status, 200, 'pre-login conversation is still owned');

    const [event] = await audit(appA, 'mobile_customer.linked');
    assert.equal(event.changes.deviceId, user.deviceId);
    assert.equal(event.changes.mode, 'converted');
    assert.match(event.changes.customerRef, /^[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(event).includes('cust-100'), 'the audit trail holds only a hash reference');
    assert.equal(event.actor_user_id, null);

    // Linking again with a fresh nonce for the same customer is idempotent.
    const again = await linkAs(user, keyA, 'cust-100');
    assert.deepEqual(again.json, { identified: true, mergedWithExistingCustomer: false, movedConversations: 0, alreadyLinked: true });
    assert.equal((await audit(appA, 'mobile_customer.linked')).length, 1);
    // An EdDSA key works the same way.
    assert.equal((await linkAs(await newUser(appA), keyAed, 'cust-ed')).status, 200);
  });

  await t.test('assertions are verified: signature, algorithm, audience, expiry, lifetime, subject, nonce and replay', async () => {
    const victimKeyless = makeBusinessKey('ES256', 'alpha-prod-1'); // same kid as keyA, different private key
    const user = await newUser(appA);
    const rejected = async (token, expectedCode, expectedStatus = 403) => {
      const res = await user.link(token);
      assert.equal(res.status, expectedStatus, `${expectedCode}: ${res.text}`);
      assert.equal(code(res), expectedCode);
      assert.deepEqual((await user.status()).json, { identified: false }, 'a rejected assertion never links');
      return res;
    };
    const invalid = 'MOBILE_IDENTITY_ASSERTION_INVALID';
    const now = Math.floor(Date.now() / 1000);

    await rejected(await assertionFor(user, victimKeyless, 'cust-x'), invalid);                       // signed by an unregistered private key
    await rejected(await assertionFor(user, makeBusinessKey('ES256', 'unknown-kid'), 'cust-x'), invalid); // unknown key id
    await rejected(await assertionFor(user, keyB, 'cust-x'), invalid);                                  // another tenant's key
    await rejected(await assertionFor(user, keyA, 'cust-x', { header: { alg: 'none' } }), invalid);
    await rejected(await assertionFor(user, keyA, 'cust-x', { header: { alg: 'EdDSA' } }), invalid);
    await rejected(await assertionFor(user, keyA, 'cust-x', { publicAppId: appA2.publicAppId }), invalid); // issued for another app
    await rejected(await assertionFor(user, keyA, 'cust-x', { publicAppId: appB.publicAppId }), invalid);
    await rejected(await assertionFor(user, keyA, 'cust-x', { claims: { sub: 'victim@example.com' } }), invalid);
    await rejected(await assertionFor(user, keyA, 'cust-x', { claims: { sub: undefined } }), invalid);
    await rejected(await assertionFor(user, keyA, 'cust-x', { claims: { exp: now + 3600, iat: now } }), invalid); // lifetime too long
    await rejected(await assertionFor(user, keyA, 'cust-x', { claims: { iat: now + 3600, exp: now + 3660 } }), invalid);
    await rejected(await assertionFor(user, keyA, 'cust-x', { header: { jku: 'https://evil.test/jwks' } }), invalid);
    const tampered = (await assertionFor(user, keyA, 'cust-x')).split('.');
    tampered[1] = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(tampered[1], 'base64url').toString()), sub: 'cust-victim' })).toString('base64url');
    await rejected(tampered.join('.'), invalid);
    await rejected('not-a-jwt-at-all-but-long-enough', invalid);

    // Expired assertion: a distinct code so the SDK can fetch a fresh one.
    await rejected(await assertionFor(user, keyA, 'cust-x', { claims: { iat: now - 200, exp: now - 5 } }), 'MOBILE_IDENTITY_ASSERTION_EXPIRED', 400);

    // Nonce: missing, invented, expired, wrong format.
    for (const nonce of ['A'.repeat(43), 'short']) {
      await rejected(await assertionFor(user, keyA, 'cust-x', { nonce }), nonce === 'short' ? invalid : 'MOBILE_IDENTITY_NONCE_INVALID', nonce === 'short' ? 403 : 400);
    }
    await rejected(await assertionFor(user, keyA, 'cust-x', { claims: { nonce: undefined } }), invalid);
    const stale = await user.nonce();
    await postgresPool.query(
      "UPDATE mobile_identity_nonces SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE nonce_hash = $1",
      [sha256(stale.json.nonce)],
    );
    await rejected(await assertionFor(user, keyA, 'cust-x', { nonce: stale.json.nonce }), 'MOBILE_IDENTITY_NONCE_INVALID', 400);

    // Valid once, never twice: a replay of the very same assertion fails (nonce spent).
    const good = await assertionFor(user, keyA, 'cust-replay');
    assert.equal((await user.link(good)).status, 200);
    const replay = await user.link(good);
    assert.equal(replay.status, 400);
    assert.equal(code(replay), 'MOBILE_IDENTITY_NONCE_INVALID');
    assert.equal((await endUsersOf(appA, 'cust-replay')).length, 1);

    // Every rejection left an audit row without the assertion or nonce.
    const rejections = await audit(appA, 'mobile_customer.link_rejected');
    assert.ok(rejections.length >= 15);
    assert.ok(rejections.every((event) => event.changes.deviceId === user.deviceId && typeof event.changes.reason === 'string'));
  });

  await t.test('the client can never state who the customer is or which tenant it belongs to', async () => {
    const user = await newUser(appA);
    const token = await assertionFor(user, keyA, 'cust-field-test');
    for (const extra of [{ externalUserId: 'victim' }, { customerId: 'victim' }, { businessId: bizB }, { mobileAppId: appB.id }, { publicAppId: appB.publicAppId }]) {
      const res = await user.link(token, extra);
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(code(res), 'VALIDATION_ERROR');
    }
    assert.equal((await call('POST', '/mobile/identity/link', { authorization: `Bearer ${user.session.accessToken}` }, { externalUserId: 'victim' })).status, 400);
    assert.equal((await call('POST', '/mobile/identity/nonces', { authorization: `Bearer ${user.session.accessToken}` }, { businessId: bizB })).status, 400);
    assert.deepEqual((await user.status()).json, { identified: false });
    assert.equal((await endUsersOf(appA, 'victim')).length, 0);
    assert.equal((await user.link(token)).status, 200, 'the untouched assertion is still good');
  });

  await t.test('nonces are bound to the device: a stolen assertion cannot link another device', async () => {
    const victim = await newUser(appA);
    const attacker = await newUser(appA);
    const stolen = await assertionFor(victim, keyA, 'cust-victim-account');

    const attempt = await attacker.link(stolen);
    assert.equal(attempt.status, 400);
    assert.equal(code(attempt), 'MOBILE_IDENTITY_NONCE_INVALID');
    assert.deepEqual((await attacker.status()).json, { identified: false });
    assert.equal((await endUsersOf(appA, 'cust-victim-account')).length, 0);
    assert.equal((await attacker.list()).json.conversations.length, 0);
    assert.ok((await audit(appA, 'mobile_customer.link_rejected')).some((event) => event.changes.deviceId === attacker.deviceId));

    // A failed attempt by the attacker did not spend the victim's nonce.
    assert.equal((await victim.link(stolen)).status, 200);
    // And an attacker cannot link by minting an assertion with a nonce of their own and a
    // victim's customer ID unless they hold the business's private key.
    const forged = await assertionFor(attacker, makeBusinessKey('ES256', 'alpha-prod-1'), 'cust-victim-account');
    assert.equal((await attacker.link(forged)).status, 403);
    assert.deepEqual((await attacker.status()).json, { identified: false });
  });

  await t.test('multi-device: a second device joins the same customer and sees one shared history', async () => {
    const phone = await newUser(appA);
    const tablet = await newUser(appA);
    const phoneConversation = await conversationWithMessages(phone, 'question from phone');
    assert.equal((await linkAs(phone, keyA, 'cust-multi')).status, 200);
    const tabletAnonConversation = await conversationWithMessages(tablet, 'anonymous question on tablet');
    const tabletAnonUser = await tablet.endUserId();
    assert.deepEqual(await listedIds(tablet), [tabletAnonConversation], 'before linking the tablet only sees its own');

    const linked = await linkAs(tablet, keyA, 'cust-multi');
    assert.equal(linked.status, 200, linked.text);
    assert.deepEqual(linked.json, { identified: true, mergedWithExistingCustomer: true, movedConversations: 1, alreadyLinked: false });

    // One customer identity, shared by both devices; the throwaway anonymous user is gone.
    const customers = await endUsersOf(appA, 'cust-multi');
    assert.equal(customers.length, 1, 'no duplicate customer identity');
    assert.equal(await phone.endUserId(), customers[0].id);
    assert.equal(await tablet.endUserId(), customers[0].id);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM mobile_end_users WHERE id = $1', [tabletAnonUser])).rows[0].n, 0);

    // History across devices, through the unchanged Mobile 07 API.
    const expected = [phoneConversation, tabletAnonConversation].sort();
    assert.deepEqual(await listedIds(phone), expected);
    assert.deepEqual(await listedIds(tablet), expected);
    const fromTablet = await tablet.history(phoneConversation);
    assert.equal(fromTablet.status, 200);
    assert.deepEqual(fromTablet.json.messages.map((m) => m.content), ['question from phone', 'reply to question from phone']);
    assert.deepEqual((await phone.history(tabletAnonConversation)).json.messages.map((m) => m.content), ['anonymous question on tablet', 'reply to anonymous question on tablet']);
    // Pagination still works on the shared history.
    const page = await tablet.history(phoneConversation, '?limit=1');
    assert.equal(page.json.messages.length, 1);
    assert.equal(page.json.hasMore, true);
    const next = await tablet.history(phoneConversation, `?limit=1&afterSequence=${page.json.messages[0].sequenceNumber ?? 1}`);
    assert.equal(next.json.messages.length, 1);
    assert.equal(next.json.hasMore, false);
    assert.equal((await tablet.list()).json.conversations.length, 2);

    // The tablet's existing access token and refresh rotation both keep working under the customer.
    const refreshed = await call('POST', '/mobile/auth/sessions/refresh', {}, { publicAppId: appA.publicAppId, refreshToken: tablet.session.refreshToken });
    assert.equal(refreshed.status, 200, refreshed.text);
    const afterRefresh = await call('GET', '/mobile/conversations?limit=50', { authorization: `Bearer ${refreshed.json.session.accessToken}` });
    assert.deepEqual(afterRefresh.json.conversations.map((c) => c.id).sort(), expected);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM mobile_sessions WHERE mobile_device_id = $1 AND mobile_end_user_id <> $2', [tablet.deviceId, customers[0].id])).rows[0].n, 0);

    const merged = (await audit(appA, 'mobile_customer.linked')).find((event) => event.changes.deviceId === tablet.deviceId);
    assert.equal(merged.changes.mode, 'merged');
    assert.equal(merged.changes.movedConversations, 1);
  });

  await t.test('a different customer never sees someone else\'s conversations', async () => {
    const alice1 = await newUser(appA);
    const alice2 = await newUser(appA);
    const bob = await newUser(appA);
    const stranger = await newUser(appA);
    const aliceConversation = await conversationWithMessages(alice1, 'alice private');
    await linkAs(alice1, keyA, 'cust-alice');
    await linkAs(alice2, keyA, 'cust-alice');
    const bobConversation = await conversationWithMessages(bob, 'bob private');
    await linkAs(bob, keyA, 'cust-bob');

    assert.deepEqual(await listedIds(alice2), [aliceConversation]);
    assert.deepEqual(await listedIds(bob), [bobConversation]);
    assert.deepEqual(await listedIds(stranger), [], 'anonymous users see nothing of any customer');
    for (const viewer of [bob, stranger]) {
      for (const probe of [await viewer.get(aliceConversation), await viewer.history(aliceConversation)]) {
        assert.equal(probe.status, 404);
        assert.equal(code(probe), 'CONVERSATION_NOT_FOUND');
      }
    }
    assert.ok(!(await bob.list()).text.includes('alice private'));

    // Bob's device cannot be re-pointed at Alice's account, even with a valid assertion for her.
    const takeover = await linkAs(bob, keyA, 'cust-alice');
    assert.equal(takeover.status, 409);
    assert.equal(code(takeover), 'MOBILE_IDENTITY_ALREADY_LINKED');
    assert.deepEqual(await listedIds(bob), [bobConversation]);
    assert.equal((await endUsersOf(appA, 'cust-alice')).length, 1);
    // An anonymous device with Alice's valid assertion (e.g. her own second phone) does join her.
    assert.deepEqual(await listedIds(alice1), [aliceConversation]);
  });

  await t.test('unlink: the device gets a fresh anonymous identity and the customer\'s history stays with the customer', async () => {
    const phone = await newUser(appA);
    const tablet = await newUser(appA);
    const conversation = await conversationWithMessages(phone, 'kept for the customer');
    await linkAs(phone, keyA, 'cust-unlink');
    await linkAs(tablet, keyA, 'cust-unlink');
    const customerEndUser = await phone.endUserId();

    const unlinked = await tablet.unlink();
    assert.deepEqual(unlinked.json, { identified: false, unlinked: true });
    assert.notEqual(await tablet.endUserId(), customerEndUser);
    assert.deepEqual((await tablet.status()).json, { identified: false });
    assert.deepEqual(await listedIds(tablet), [], 'the next user of this device sees no customer history');
    assert.equal((await tablet.get(conversation)).status, 404);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM mobile_sessions WHERE mobile_device_id = $1 AND mobile_end_user_id = $2', [tablet.deviceId, customerEndUser])).rows[0].n, 0);
    // The other device and the customer identity are untouched.
    assert.deepEqual(await listedIds(phone), [conversation]);
    assert.equal((await endUsersOf(appA, 'cust-unlink')).length, 1);
    // Unlinking an anonymous device is a harmless no-op and writes no audit row.
    const eventsBefore = (await audit(appA, 'mobile_customer.unlinked')).length;
    assert.deepEqual((await tablet.unlink()).json, { identified: false, unlinked: false });
    assert.equal((await audit(appA, 'mobile_customer.unlinked')).length, eventsBefore);
    const [event] = (await audit(appA, 'mobile_customer.unlinked')).filter((e) => e.changes.deviceId === tablet.deviceId);
    assert.match(event.changes.customerRef, /^[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(event).includes('cust-unlink'));

    // After unlinking, the same device may sign in as a different customer.
    assert.equal((await linkAs(tablet, keyA, 'cust-someone-else')).status, 200);
    assert.deepEqual(await listedIds(tablet), []);
    // And the original customer returns on a brand-new device with the old history intact.
    const replacement = await newUser(appA);
    assert.equal((await linkAs(replacement, keyA, 'cust-unlink')).status, 200);
    assert.deepEqual(await listedIds(replacement), [conversation]);
  });

  await t.test('tenant and app isolation: identities, keys and history never cross tenants or apps', async () => {
    const aUser = await newUser(appA);
    const bUser = await newUser(appB);
    const a2User = await newUser(appA2);
    const aConversation = await conversationWithMessages(aUser, 'tenant a secret');
    await linkAs(aUser, keyA, 'cust-shared-id');

    // Same external customer ID in another tenant is an unrelated identity.
    assert.equal((await linkAs(bUser, keyB, 'cust-shared-id')).status, 200);
    const [rowA] = await endUsersOf(appA, 'cust-shared-id');
    const [rowB] = await endUsersOf(appB, 'cust-shared-id');
    assert.notEqual(rowA.id, rowB.id);
    assert.equal((await postgresPool.query('SELECT business_id FROM mobile_end_users WHERE id = $1', [rowB.id])).rows[0].business_id, bizB);
    assert.deepEqual(await listedIds(bUser), []);
    assert.equal((await bUser.get(aConversation)).status, 404);

    // A key registered for tenant A's app does not verify for another app, in this or another tenant.
    const rejectedA2 = await a2User.link(await assertionFor(a2User, keyA, 'cust-cross-app'));
    assert.equal(rejectedA2.status, 403, 'same tenant, different app');
    const rejectedB = await bUser.link(await assertionFor(bUser, keyA, 'cust-cross-tenant'));
    assert.equal(rejectedB.status, 403, 'different tenant');
    // Even with an identical key ID, tenant B's registered key is a different key.
    const sameKidInB = makeBusinessKey('ES256', 'alpha-prod-1');
    assert.equal((await registerKey(asOwnerB, bizB, appB, sameKidInB)).status, 201);
    assert.equal((await bUser.link(await assertionFor(bUser, keyA, 'cust-cross-tenant'))).status, 403);
    assert.equal((await bUser.unlink()).json.unlinked, true);
    assert.equal((await linkAs(bUser, sameKidInB, 'cust-in-b')).status, 200);
    assert.equal((await endUsersOf(appA, 'cust-cross-tenant')).length + (await endUsersOf(appB, 'cust-cross-tenant')).length, 0);

    // The same customer ID in two apps of one tenant is two app-scoped identities.
    assert.equal((await registerKey(asOwnerA, bizA, appD, keyA)).status, 201);
    assert.equal((await linkAs(a2User, makeBusinessKey('ES256', 'cap-0'), 'cust-shared-id')).status, 403, 'a2 only trusts its own registered keys');

    // A nonce issued in one tenant is useless in another.
    const nonceB = (await bUser.nonce()).json.nonce;
    assert.equal(code(await aUser.link(await assertionFor(aUser, keyA, 'cust-nonce-cross', { nonce: nonceB }))), 'MOBILE_IDENTITY_NONCE_INVALID');
  });

  await t.test('revoking an identity key stops new links but does not unlink existing devices', async () => {
    const key = makeBusinessKey('ES256', 'to-revoke');
    assert.equal((await registerKey(asOwnerA, bizA, appD, key)).status, 201);
    const before = await newUser(appD);
    assert.equal((await linkAs(before, key, 'cust-rev')).status, 200);

    assert.equal((await call('DELETE', `${keysUrl(bizA, appD)}/to-revoke`, asOwnerA)).status, 204);
    assert.equal((await call('DELETE', `${keysUrl(bizA, appD)}/to-revoke`, asOwnerA)).status, 404, 'already revoked');
    const listed = (await call('GET', keysUrl(bizA, appD), asOwnerA)).json.keys.find((k) => k.keyId === 'to-revoke');
    assert.equal(listed.status, 'revoked');
    assert.ok(listed.revokedAt);
    assert.equal((await linkAs(await newUser(appD), key, 'cust-rev-2')).status, 403);
    assert.deepEqual((await before.status()).json, { identified: true });
    assert.equal((await audit(appD, 'mobile_identity_key.revoked')).length, 1);
    // A revoked keyId cannot be re-registered with different material.
    assert.equal(code(await registerKey(asOwnerA, bizA, appD, makeBusinessKey('ES256', 'to-revoke'))), 'IDENTITY_KEY_EXISTS');
  });

  await t.test('suspended tenants, inactive subscriptions and disabled apps cannot identify customers', async () => {
    // Suspended tenant: refused by session authentication on every identity route.
    const suspended = await newUser(appS);
    assert.equal((await suspended.status()).status, 200);
    await postgresPool.query("UPDATE businesses SET status = 'suspended', suspended_at = now(), suspended_reason = 'test' WHERE id = $1", [bizS]);
    for (const res of [await suspended.status(), await suspended.nonce(), await suspended.unlink(), await suspended.link('x'.repeat(40))]) {
      assert.equal(res.status, 403);
      assert.equal(code(res), 'TENANT_SUSPENDED');
    }

    // Disabled app.
    const disabled = await newUser(appA2);
    await postgresPool.query("UPDATE mobile_apps SET status = 'disabled' WHERE id = $1", [appA2.id]);
    for (const res of [await disabled.status(), await disabled.nonce(), await disabled.link('x'.repeat(40))]) {
      assert.equal(code(res), 'MOBILE_APP_DISABLED');
    }
    await postgresPool.query("UPDATE mobile_apps SET status = 'active' WHERE id = $1", [appA2.id]);

    // Subscription: an inactive plan stops new identification; existing identity data is kept.
    const planId = randomUUID();
    await postgresPool.query(
      "INSERT INTO subscription_plans (id, name, monthly_price_cents, yearly_price_cents, ai_request_limit) VALUES ($1, 'Starter', 1000, 10000, 3)", [planId],
    );
    const subscriptionId = randomUUID();
    await postgresPool.query(
      `INSERT INTO tenant_subscriptions (id, business_id, plan_id, status, billing_interval, unit_price_cents, currency, current_period_start, current_period_end)
       VALUES ($1, $2, $3, 'active', 'monthly', 1000, 'USD', CURRENT_TIMESTAMP - interval '1 day', CURRENT_TIMESTAMP + interval '29 days')`,
      [subscriptionId, bizM, planId],
    );
    const keyM = makeBusinessKey('ES256', 'delta-1');
    await postgresPool.query(
      `INSERT INTO mobile_identity_keys (business_id, mobile_app_id, key_id, algorithm, public_key, public_key_fingerprint)
       VALUES ($1, $2, $3, 'ES256', $4, $5)`,
      [bizM, appM.id, keyM.keyId, keyM.publicKeyBase64, sha256(Buffer.from(keyM.publicKeyBase64, 'base64'))],
    );
    const metered = await newUser(appM);
    const second = await newUser(appM);
    assert.equal((await linkAs(metered, keyM, 'cust-metered')).status, 200);
    await postgresPool.query("UPDATE tenant_subscriptions SET status = 'suspended' WHERE id = $1", [subscriptionId]);
    const blocked = await linkAs(second, keyM, 'cust-metered');
    assert.equal(blocked.status, 403);
    assert.equal(code(blocked), 'SUBSCRIPTION_INACTIVE');
    assert.deepEqual((await second.status()).json, { identified: false });
    assert.deepEqual((await metered.status()).json, { identified: true });
    assert.equal((await metered.unlink()).status, 200, 'leaving an identity is always allowed');
  });

  await t.test('concurrency: parallel links never create duplicate customers or reuse a nonce', async () => {
    // Two new devices link the same new customer at the same time.
    const [d1, d2, d3] = await Promise.all([newUser(appA), newUser(appA), newUser(appA)]);
    const tokens = await Promise.all([d1, d2, d3].map((d) => assertionFor(d, keyA, 'cust-race')));
    const results = await Promise.all([d1, d2, d3].map((d, i) => d.link(tokens[i])));
    assert.deepEqual(results.map((r) => r.status), [200, 200, 200], results.map((r) => r.text).join(' | '));
    const customers = await endUsersOf(appA, 'cust-race');
    assert.equal(customers.length, 1);
    for (const d of [d1, d2, d3]) assert.equal(await d.endUserId(), customers[0].id);
    assert.equal(results.filter((r) => r.json.mergedWithExistingCustomer).length, 2, 'exactly one device created the customer');

    // The same assertion sent twice at once is accepted exactly once.
    const solo = await newUser(appA);
    const token = await assertionFor(solo, keyA, 'cust-double');
    const pair = await Promise.all([solo.link(token), solo.link(token)]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 400]);
    assert.equal((await endUsersOf(appA, 'cust-double')).length, 1);

    // Link and unlink racing on one device leave a consistent single end user.
    const racer = await newUser(appA);
    await linkAs(racer, keyA, 'cust-flip');
    const flip = await assertionFor(racer, keyA, 'cust-flip');
    await Promise.all([racer.unlink(), racer.link(flip)]);
    const final = (await racer.status()).json.identified;
    const owner = (await postgresPool.query('SELECT external_user_id FROM mobile_end_users WHERE id = $1', [await racer.endUserId()])).rows[0];
    assert.equal(final, owner.external_user_id === 'cust-flip');
  });

  await t.test('a revoked device can no longer link, and nonce issuance is capped per device', async () => {
    const user = await newUser(appA);
    const nonces = [];
    for (let i = 0; i < 40; i += 1) nonces.push((await user.nonce()).status);
    assert.deepEqual(nonces, Array(40).fill(201));
    const capped = await user.nonce();
    assert.equal(capped.status, 429);
    assert.equal(capped.headers.get('retry-after'), '300');

    const victim = await newUser(appA);
    await postgresPool.query("UPDATE mobile_devices SET status = 'revoked', revoked_at = now() WHERE id = $1", [victim.deviceId]);
    assert.equal(code(await victim.nonce()), 'MOBILE_SESSION_INVALID');
  });

  await t.test('no assertion, nonce, key material or customer ID reaches logs, audit rows or API responses', async () => {
    const dump = JSON.stringify((await postgresPool.query('SELECT * FROM mobile_app_audit_events')).rows)
      + JSON.stringify((await postgresPool.query('SELECT * FROM mobile_identity_nonces')).rows)
      + logged.join('\n');
    for (const secret of secrets) assert.ok(!dump.includes(secret), 'a secret value was persisted or logged');
    assert.ok(!dump.includes('cust-alice') && !dump.includes('cust-multi'), 'raw customer IDs are not in audit rows or logs');
    assert.ok(!dump.includes('PRIVATE KEY'));
  });
});
