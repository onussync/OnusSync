// Mobile 06: live Android device authentication and session management against an isolated schema.
// Covers challenge/proof-of-possession login, opaque hashed tokens, access expiry, refresh
// rotation, reuse detection, concurrent refresh, logout and revocation (device-side and staff),
// disabled apps, suspended tenants, revoked devices, cross-tenant isolation, rate limiting,
// audit events, and that no raw secret reaches the database or the logs.
// Skipped unless TEST_DATABASE_URL is set (local Docker test database only).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test('live mobile device authentication and sessions', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 180_000 }, async (t) => {
  const schema = `onussync_test_mobile_auth_${randomUUID().replaceAll('-', '')}`;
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
    MOBILE_ACCESS_TOKEN_TTL_SECONDS: '900',
    MOBILE_REFRESH_TOKEN_TTL_SECONDS: '86400',
    MOBILE_AUTH_CHALLENGES_PER_DEVICE_PER_HOUR: '8',
  });

  // Everything the process logs is captured so the test can prove no secret is ever written.
  const logged = [];
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => { logged.push(args.map(String).join(' ')); original(...args); };
  }

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const root = `http://127.0.0.1:${server.address().port}/api/v1`;
  const authApi = `${root}/mobile/auth`;

  const call = async (url, method, body, headers = {}) => {
    const res = await fetch(url, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, text };
  };
  const post = (path, body, headers) => call(`${authApi}${path}`, 'POST', body, headers);
  const get = (path, headers) => call(`${authApi}${path}`, 'GET', undefined, headers);
  const del = (path, headers) => call(`${authApi}${path}`, 'DELETE', undefined, headers);
  const bearer = (token) => ({ authorization: `Bearer ${token}` });
  const code = (res) => res.body?.error?.code;
  const sha256 = (value) => createHash('sha256').update(value).digest('hex');

  // --- Fixtures: tenants A, B and a suspended tenant; staff users for A (owner, operator) and B.
  const [bizA, bizB, bizS, asstA, asstB, asstS] = Array.from({ length: 6 }, () => randomUUID());
  const [ownerA, opA, ownerB] = Array.from({ length: 3 }, () => randomUUID());
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'ma-owner-a@test.local'], [opA, 'ma-op-a@test.local'], [ownerB, 'ma-owner-b@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta'), ($3, 'Gamma')", [bizA, bizB, bizS]);
  await postgresPool.query(
    "INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($1, $4, 'operator'), ($2, $5, 'owner')",
    [bizA, bizB, ownerA, opA, ownerB],
  );
  await postgresPool.query('INSERT INTO assistants (id, business_id, location_id) VALUES ($1, $4, NULL), ($2, $5, NULL), ($3, $6, NULL)', [asstA, asstB, asstS, bizA, bizB, bizS]);

  const makeApp = async (businessId, assistantId, packageName) => {
    const publicAppId = `ma_${randomBytes(24).toString('base64url')}`;
    const id = (await postgresPool.query(
      `INSERT INTO mobile_apps (business_id, assistant_id, public_app_id, name, android_package_name)
       VALUES ($1, $2, $3, 'App', $4) RETURNING id`,
      [businessId, assistantId, publicAppId, packageName],
    )).rows[0].id;
    return { id, publicAppId, businessId, packageName };
  };
  const appA = await makeApp(bizA, asstA, 'com.alpha.app');
  const appA2 = await makeApp(bizA, asstA, 'com.alpha.other');
  const appB = await makeApp(bizB, asstB, 'com.beta.app');
  const appS = await makeApp(bizS, asstS, 'com.gamma.app');

  /** Register a device row directly (Mobile 05 registration has its own suite). */
  async function addDevice(appInfo, { status = 'active' } = {}) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = publicKey.export({ format: 'der', type: 'spki' });
    const id = (await postgresPool.query(
      `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint,
                                   android_package_name, status, revoked_at)
       VALUES ($1, $2, $3, 'ecdsa-p256', $4, $5, $6, CASE WHEN $6 = 'revoked' THEN now() END) RETURNING id`,
      [appInfo.businessId, appInfo.id, der.toString('base64'), sha256(der), appInfo.packageName, status],
    )).rows[0].id;
    return { id, privateKey, app: appInfo };
  }
  const signWith = (key, message) => sign('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'der' }).toString('base64');
  const challengeFor = (device) => post('/challenges', { publicAppId: device.app.publicAppId, deviceId: device.id });
  const proofBody = (device, issued, overrides = {}) => ({
    publicAppId: device.app.publicAppId, deviceId: device.id, challengeId: issued.challengeId,
    challenge: issued.challenge, signature: signWith(device.privateKey, issued.signing.message), ...overrides,
  });
  async function login(device) {
    const issued = await challengeFor(device);
    assert.equal(issued.status, 201, issued.text);
    const res = await post('/sessions', proofBody(device, issued.body));
    assert.equal(res.status, 201, res.text);
    return res.body.session;
  }
  const refresh = (device, session, operationId = session.refreshOperationId) => post(
    '/sessions/refresh',
    { publicAppId: device.app.publicAppId, refreshToken: session.refreshToken },
    operationId ? { 'x-refresh-operation-id': operationId } : undefined,
  );
  const probe = (session) => get('/sessions', bearer(session.accessToken));
  const secrets = new Set();
  const track = (session) => { secrets.add(session.accessToken); secrets.add(session.refreshToken); return session; };
  const auditActions = async (appId) => (await postgresPool.query(
    'SELECT action, actor_user_id, changes, request_id FROM mobile_app_audit_events WHERE mobile_app_id = $1 ORDER BY created_at, id', [appId],
  )).rows;
  const familyRows = async (sessionId) => (await postgresPool.query('SELECT * FROM mobile_sessions WHERE family_id = $1 ORDER BY created_at, id', [sessionId])).rows;

  // =============================================================================================
  await t.test('authentication succeeds with proof of possession and returns opaque tokens only', async () => {
    const device = await addDevice(appA);
    const issued = await challengeFor(device);
    assert.equal(issued.status, 201);
    assert.equal(issued.headers.get('cache-control'), 'no-store');
    assert.match(issued.body.challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.match(issued.body.signing.message, /^onussync\.mobile\.authentication\.v1\n/);

    const row = (await postgresPool.query('SELECT * FROM mobile_attestation_challenges WHERE id = $1', [issued.body.challengeId])).rows[0];
    assert.equal(row.purpose, 'device_authentication');
    assert.equal(row.mobile_device_id, device.id);
    assert.equal(row.business_id, bizA, 'tenant comes from the app');
    assert.ok(!JSON.stringify(row).includes(issued.body.challenge), 'raw challenge is not stored');

    const res = await post('/sessions', proofBody(device, issued.body));
    assert.equal(res.status, 201, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const session = track(res.body.session);
    assert.match(session.accessToken, /^oma_[A-Za-z0-9_-]{43}$/);
    assert.match(session.refreshToken, /^omr_[A-Za-z0-9_-]{43}$/);
    assert.equal(session.tokenType, 'Bearer');
    const accessTtl = new Date(session.accessTokenExpiresAt).getTime() - Date.now();
    assert.ok(accessTtl > 800_000 && accessTtl <= 900_000, `access ttl was ${accessTtl}`);
    assert.ok(new Date(session.refreshTokenExpiresAt).getTime() > new Date(session.accessTokenExpiresAt).getTime());
    assert.ok(!JSON.stringify(res.body).includes(bizA), 'no tenant identifier is returned to the device');

    // Only hashes are stored, anywhere.
    const rows = await familyRows(session.sessionId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].access_token_hash, sha256(session.accessToken));
    assert.equal(rows[0].refresh_token_hash, sha256(session.refreshToken));
    assert.equal(rows[0].business_id, bizA);
    const dump = JSON.stringify((await postgresPool.query('SELECT * FROM mobile_sessions')).rows)
      + JSON.stringify((await postgresPool.query('SELECT * FROM mobile_app_audit_events')).rows);
    assert.ok(!dump.includes(session.accessToken) && !dump.includes(session.refreshToken));
    assert.ok(!dump.includes(issued.body.challenge) && !dump.includes(proofBody(device, issued.body).signature));
    assert.ok(!dump.includes('PRIVATE'));

    // The device now has a stable anonymous end user, reused by later sessions.
    const endUser = (await postgresPool.query('SELECT mobile_end_user_id FROM mobile_devices WHERE id = $1', [device.id])).rows[0].mobile_end_user_id;
    assert.equal(rows[0].mobile_end_user_id, endUser);
    const second = track(await login(device));
    assert.equal((await familyRows(second.sessionId))[0].mobile_end_user_id, endUser);
    assert.notEqual(second.sessionId, session.sessionId);
    assert.equal((await postgresPool.query('SELECT count(*) FROM mobile_end_users WHERE id = $1 AND external_user_id IS NULL', [endUser])).rows[0].count, '1');

    // The access token authenticates; it is not interchangeable with the refresh token.
    assert.equal((await probe(session)).status, 200);
    assert.equal((await get('/sessions', bearer(session.refreshToken))).status, 401);
    assert.ok((await auditActions(appA.id)).some((event) => event.action === 'mobile_session.created' && event.changes.deviceId === device.id));
  });

  await t.test('requests may not carry tenant identifiers or unknown fields', async () => {
    const device = await addDevice(appA);
    for (const extra of [{ businessId: bizA }, { business_id: bizA }, { tenantId: bizA }]) {
      const res = await post('/challenges', { publicAppId: appA.publicAppId, deviceId: device.id, ...extra });
      assert.equal(res.status, 400);
      assert.equal(code(res), 'VALIDATION_ERROR');
    }
    const issued = (await challengeFor(device)).body;
    assert.equal((await post('/sessions', { ...proofBody(device, issued), publicKey: 'x'.repeat(100) })).status, 400, 'no key can be supplied');
    assert.equal((await post('/sessions', { ...proofBody(device, issued), businessId: bizA })).status, 400);
    for (const bad of [{ deviceId: 'not-a-uuid' }, { publicAppId: 'short' }, { deviceId: undefined }]) {
      assert.equal((await post('/challenges', { publicAppId: appA.publicAppId, deviceId: device.id, ...bad })).status, 400);
    }
    assert.equal((await post('/challenges', [])).status, 400);
    assert.equal((await post('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: 'omr_short' })).status, 400);
    assert.equal((await post('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: `oma_${'a'.repeat(43)}` })).status, 400);
    // A valid challenge was not spent by the rejected requests.
    assert.equal((await post('/sessions', proofBody(device, issued))).status, 201);
  });

  await t.test('invalid proof of possession is rejected and burns the challenge', async () => {
    const device = await addDevice(appA);
    const impostor = await addDevice(appA);
    const issued = (await challengeFor(device)).body;
    const forged = await post('/sessions', proofBody(device, issued, { signature: signWith(impostor.privateKey, issued.signing.message) }));
    assert.equal(forged.status, 403);
    assert.equal(code(forged), 'MOBILE_PROOF_INVALID');
    assert.equal((await post('/sessions', proofBody(device, issued))).body.error.code, 'MOBILE_CHALLENGE_REPLAYED');
    assert.equal((await postgresPool.query('SELECT count(*) FROM mobile_sessions WHERE mobile_device_id = $1', [device.id])).rows[0].count, '0');

    const tampered = (await challengeFor(device)).body;
    const good = proofBody(device, tampered).signature;
    const flipped = Buffer.from(good, 'base64'); flipped[flipped.length - 1] ^= 0xff;
    assert.equal(code(await post('/sessions', proofBody(device, tampered, { signature: flipped.toString('base64') }))), 'MOBILE_PROOF_INVALID');

    const junk = (await challengeFor(device)).body;
    assert.equal(code(await post('/sessions', proofBody(device, junk, { signature: 'AAAAAAAAAAAA' }))), 'MOBILE_PROOF_INVALID');
    // A signature over another message (e.g. one made for a different challenge) is rejected.
    const other = (await challengeFor(device)).body;
    assert.equal(code(await post('/sessions', proofBody(device, other, { signature: signWith(device.privateKey, 'something else') }))), 'MOBILE_PROOF_INVALID');
  });

  await t.test('signatures are bound to the device: another device\'s valid key cannot take its place', async () => {
    const victim = await addDevice(appA);
    const attacker = await addDevice(appA);
    const issued = (await challengeFor(victim)).body;
    // The attacker signs the exact message with its own (registered) key and submits as the victim.
    const res = await post('/sessions', proofBody(victim, issued, { signature: signWith(attacker.privateKey, issued.signing.message) }));
    assert.equal(code(res), 'MOBILE_PROOF_INVALID');
    // A challenge issued to the victim cannot be spent for the attacker's device id.
    const issued2 = (await challengeFor(victim)).body;
    const res2 = await post('/sessions', { ...proofBody(attacker, issued2) });
    assert.equal(code(res2), 'MOBILE_CHALLENGE_INVALID');
  });

  await t.test('expired and replayed challenges are rejected; concurrent use has exactly one winner', async () => {
    const device = await addDevice(appA);
    const flow = (await challengeFor(device)).body;
    await postgresPool.query("UPDATE mobile_attestation_challenges SET expires_at = now() - interval '1 second', created_at = now() - interval '10 minutes' WHERE id = $1", [flow.challengeId]);
    const expired = await post('/sessions', proofBody(device, flow));
    assert.equal(expired.status, 400);
    assert.equal(code(expired), 'MOBILE_CHALLENGE_EXPIRED');

    const replay = (await challengeFor(device)).body;
    track(await (async () => { const r = await post('/sessions', proofBody(device, replay)); assert.equal(r.status, 201); return r.body.session; })());
    assert.equal(code(await post('/sessions', proofBody(device, replay))), 'MOBILE_CHALLENGE_REPLAYED');

    const race = (await challengeFor(device)).body;
    const results = await Promise.all(Array.from({ length: 6 }, () => post('/sessions', proofBody(device, race))));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    results.filter((r) => r.status === 201).forEach((r) => track(r.body.session));
    assert.ok(results.filter((r) => r.status !== 201).every((r) => code(r) === 'MOBILE_CHALLENGE_REPLAYED'));

    // A wrong challenge value is invalid and does not burn the real challenge.
    const fresh = (await challengeFor(device)).body;
    assert.equal(code(await post('/sessions', proofBody(device, fresh, { challenge: 'A'.repeat(43) }))), 'MOBILE_CHALLENGE_INVALID');
    assert.equal((await post('/sessions', proofBody(device, fresh))).status, 201);
  });

  await t.test('installation-registration challenges and auth challenges are not interchangeable', async () => {
    const device = await addDevice(appA);
    const issued = (await challengeFor(device)).body;
    // An auth challenge cannot be spent by the registration endpoint.
    const asRegistration = await call(`${root}/mobile/installations`, 'POST', {
      publicAppId: appA.publicAppId, challengeId: issued.challengeId, challenge: issued.challenge,
      signature: signWith(device.privateKey, issued.signing.message),
    });
    assert.equal(asRegistration.status, 400);
    assert.equal(code(asRegistration), 'MOBILE_CHALLENGE_INVALID');
    assert.equal((await post('/sessions', proofBody(device, issued))).status, 201, 'the auth challenge is still unspent');

    // A registration challenge cannot be spent for authentication.
    const reg = await call(`${root}/mobile/installations/challenges`, 'POST', {
      publicAppId: appA.publicAppId, packageName: appA.packageName,
      publicKey: (await postgresPool.query('SELECT public_key FROM mobile_devices WHERE id = $1', [device.id])).rows[0].public_key,
    });
    assert.equal(reg.status, 201, reg.text);
    const asAuth = await post('/sessions', { publicAppId: appA.publicAppId, deviceId: device.id, challengeId: reg.body.challengeId, challenge: reg.body.challenge, signature: signWith(device.privateKey, reg.body.signing.message) });
    assert.equal(code(asAuth), 'MOBILE_CHALLENGE_INVALID');
  });

  await t.test('full flow through Mobile 05 registration then Mobile 06 authentication', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const inst = `${root}/mobile/installations`;
    const challenge = (await call(`${inst}/challenges`, 'POST', { publicAppId: appA.publicAppId, packageName: appA.packageName, publicKey: spki })).body;
    const registered = await call(inst, 'POST', { publicAppId: appA.publicAppId, challengeId: challenge.challengeId, challenge: challenge.challenge, signature: signWith(privateKey, challenge.signing.message) });
    assert.equal(registered.status, 201, registered.text);
    const device = { id: registered.body.device.deviceId, privateKey, app: appA };
    const session = track(await login(device));
    assert.equal((await probe(session)).status, 200);
  });

  await t.test('unregistered, revoked, and other-tenant devices are refused with one fixed error', async () => {
    const mine = await addDevice(appA);
    const revoked = await addDevice(appA, { status: 'revoked' });
    const theirs = await addDevice(appB);
    const attempts = [
      { publicAppId: appA.publicAppId, deviceId: randomUUID() },       // never registered
      { publicAppId: appA.publicAppId, deviceId: revoked.id },          // revoked
      { publicAppId: appA.publicAppId, deviceId: theirs.id },           // belongs to tenant B
      { publicAppId: appB.publicAppId, deviceId: mine.id },             // A's device under B's app
      { publicAppId: appA2.publicAppId, deviceId: mine.id },            // same tenant, other app
    ];
    const bodies = [];
    for (const attempt of attempts) {
      const res = await post('/challenges', attempt);
      assert.equal(res.status, 403);
      assert.equal(code(res), 'MOBILE_DEVICE_NOT_AUTHORIZED');
      bodies.push(res.text);
    }
    assert.equal(new Set(bodies).size, 1, 'responses are indistinguishable');
    const unknownApp = await post('/challenges', { publicAppId: `ma_${randomBytes(24).toString('base64url')}`, deviceId: mine.id });
    assert.equal(unknownApp.status, 404);
    assert.equal(code(unknownApp), 'MOBILE_APP_NOT_FOUND');

    // A challenge obtained before revocation cannot create a session afterwards.
    const late = await addDevice(appA);
    const issued = (await challengeFor(late)).body;
    await postgresPool.query("UPDATE mobile_devices SET status = 'revoked', revoked_at = now() WHERE id = $1", [late.id]);
    const res = await post('/sessions', proofBody(late, issued));
    assert.equal(res.status, 403);
    assert.equal(code(res), 'MOBILE_DEVICE_NOT_AUTHORIZED');
    assert.equal((await postgresPool.query('SELECT count(*) FROM mobile_sessions WHERE mobile_device_id = $1', [late.id])).rows[0].count, '0');
    await new Promise((resolve) => setTimeout(resolve, 200)); // rejection audit rows are written best-effort, after the response
    const rejected = (await auditActions(appA.id)).filter((event) => event.action === 'mobile_session.auth_rejected');
    assert.ok(rejected.length >= 2);
    assert.ok(rejected.every((event) => typeof event.changes.reason === 'string' && event.actor_user_id === null));
  });

  await t.test('bearer authentication: missing, malformed, unknown, and expired access tokens are refused', async () => {
    const device = await addDevice(appA);
    const session = track(await login(device));
    for (const headers of [{}, { authorization: 'Bearer' }, { authorization: 'Basic abc' }, { authorization: 'Bearer oma_short' },
      { authorization: `Bearer ${session.accessToken} extra` }, bearer(`oma_${'A'.repeat(43)}`)]) {
      const res = await get('/sessions', headers);
      assert.equal(res.status, 401);
      assert.equal(code(res), 'MOBILE_SESSION_INVALID');
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    assert.equal((await probe(session)).status, 200);

    // Access expiry is enforced by the server, not just advertised to the client.
    await postgresPool.query(
      "UPDATE mobile_sessions SET created_at = now() - interval '2 hours', access_expires_at = now() - interval '1 minute' WHERE access_token_hash = $1",
      [sha256(session.accessToken)],
    );
    const expired = await probe(session);
    assert.equal(expired.status, 401);
    assert.equal(code(expired), 'MOBILE_SESSION_INVALID');
    // The refresh token outlives the access token and still renews it.
    const renewed = await refresh(device, session);
    assert.equal(renewed.status, 200, renewed.text);
    assert.equal((await probe(track(renewed.body.session))).status, 200);
  });

  await t.test('refresh rotates both tokens, invalidates the old pair, and never extends the family lifetime', async () => {
    const device = await addDevice(appA);
    const first = track(await login(device));
    const res = await refresh(device, first);
    assert.equal(res.status, 200, res.text);
    const second = track(res.body.session);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(second.sessionId, first.sessionId, 'the session identifier is stable across rotation');
    assert.notEqual(second.accessToken, first.accessToken);
    assert.notEqual(second.refreshToken, first.refreshToken);
    assert.equal(second.refreshTokenExpiresAt, first.refreshTokenExpiresAt, 'rotation does not slide the absolute expiry');
    assert.equal((await probe(first)).status, 401, 'old access token dies on rotation');
    assert.equal((await probe(second)).status, 200);

    const rows = await familyRows(first.sessionId);
    assert.equal(rows.length, 2);
    assert.ok(rows[0].rotated_at && !rows[0].revoked_at);
    assert.equal(rows[1].rotated_at, null);
    assert.equal(rows[1].refresh_token_hash, sha256(second.refreshToken));
    assert.ok(!JSON.stringify(rows).includes(second.refreshToken));
    assert.ok((await auditActions(appA.id)).some((event) => event.action === 'mobile_session.refreshed' && event.changes.sessionId === first.sessionId));

    // The new pair keeps rotating.
    const third = track((await refresh(device, second)).body.session);
    assert.equal((await probe(third)).status, 200);
  });

  await t.test('refresh-token reuse revokes the whole session and is audited', async () => {
    const device = await addDevice(appA);
    const first = track(await login(device));
    const second = track((await refresh(device, first)).body.session);

    const reuse = await refresh(device, first, randomUUID()); // a different operation ID is token theft/reuse
    assert.equal(reuse.status, 401);
    assert.equal(code(reuse), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.equal((await probe(second)).status, 401, 'the legitimate access token is revoked too');
    assert.equal((await refresh(device, second)).status, 401, 'and so is the legitimate refresh token');

    const rows = await familyRows(first.sessionId);
    assert.ok(rows.every((row) => row.revoked_at && row.revoke_reason === 'refresh_reuse'));
    const events = (await auditActions(appA.id)).filter((event) => event.action === 'mobile_session.refresh_reuse_detected' && event.changes.sessionId === first.sessionId);
    assert.equal(events.length, 1);
    assert.equal(events[0].changes.deviceId, device.id);
    // The device can still authenticate from scratch (the key is intact), receiving a new session.
    const fresh = track(await login(device));
    assert.notEqual(fresh.sessionId, first.sessionId);
    assert.equal((await probe(fresh)).status, 200);
  });

  await t.test('concurrent refreshes of one token and operation ID replay one response without forking', async () => {
    const device = await addDevice(appA);
    const session = track(await login(device));
    const results = await Promise.all(Array.from({ length: 8 }, () => refresh(device, session)));
    assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join(','));
    const returned = results.map((r) => r.body.session);
    assert.ok(returned.every((s) => s.accessToken === returned[0].accessToken && s.refreshToken === returned[0].refreshToken));
    track(returned[0]);

    const rows = await familyRows(session.sessionId);
    assert.equal(rows.length, 2, 'the family never forked');
    assert.equal(rows.filter((row) => !row.rotated_at && !row.revoked_at).length, 1, 'exactly one child token is live');
    assert.equal((await probe(returned[0])).status, 200);
    const events = (await auditActions(appA.id)).filter((event) => event.action === 'mobile_session.refresh_reuse_detected' && event.changes.sessionId === session.sessionId);
    assert.equal(events.length, 0, 'same-operation retries are not classified as theft');

    const stolen = await refresh(device, session, randomUUID());
    assert.equal(stolen.status, 401);
    assert.equal((await probe(returned[0])).status, 401, 'a different operation ID still revokes the family');
  });

  await t.test('lost refresh response retries return the same encrypted cached pair; expired cache is rejected', async () => {
    const device = await addDevice(appA);
    const first = track(await login(device));
    const operationId = first.refreshOperationId;
    const firstAttempt = await refresh(device, first, operationId);
    assert.equal(firstAttempt.status, 200);
    const replay = await refresh(device, first, operationId);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body.session, firstAttempt.body.session);

    await postgresPool.query(
      `UPDATE mobile_sessions SET refresh_replay_until = now() - interval '1 second'
        WHERE refresh_token_hash = $1`,
      [sha256(first.refreshToken)],
    );
    const expiredReplay = await refresh(device, first, operationId);
    assert.equal(expiredReplay.status, 401);
    assert.equal(code(expiredReplay), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.equal((await probe(firstAttempt.body.session)).status, 200, 'matching expired replay does not revoke the live child');
  });

  await t.test('replaying a rotated token without X-Refresh-Operation-Id is treated as reuse even inside the replay window', async () => {
    const device = await addDevice(appA);
    const first = track(await login(device));
    const rotated = track((await refresh(device, first, first.refreshOperationId)).body.session);

    const missingOpId = await refresh(device, first, null);
    assert.equal(missingOpId.status, 401);
    assert.equal(code(missingOpId), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.equal((await probe(rotated)).status, 401, 'omitting X-Refresh-Operation-Id on a rotated token revokes the family');
  });

  await t.test('refresh rejects unknown, expired, wrong-app, and cross-tenant tokens without side effects', async () => {
    const device = await addDevice(appA);
    const session = track(await login(device));
    const unknown = await post('/sessions/refresh', { publicAppId: appA.publicAppId, refreshToken: `omr_${'B'.repeat(43)}` });
    assert.equal(code(unknown), 'MOBILE_REFRESH_TOKEN_INVALID');

    // The same token presented for another app (even another tenant's) is just invalid; it does not
    // revoke the real session.
    for (const other of [appA2, appB]) {
      const res = await post('/sessions/refresh', { publicAppId: other.publicAppId, refreshToken: session.refreshToken });
      assert.equal(res.status, 401);
      assert.equal(code(res), 'MOBILE_REFRESH_TOKEN_INVALID');
    }
    assert.equal((await probe(session)).status, 200);

    await postgresPool.query(
      `UPDATE mobile_sessions SET created_at = now() - interval '3 days', access_expires_at = now() - interval '2 days',
              refresh_expires_at = now() - interval '1 minute' WHERE refresh_token_hash = $1`,
      [sha256(session.refreshToken)],
    );
    const expired = await refresh(device, session);
    assert.equal(expired.status, 401);
    assert.equal(code(expired), 'MOBILE_REFRESH_TOKEN_INVALID');
    assert.equal((await probe(session)).status, 401);
  });

  await t.test('logout revokes only the current session; other sessions and devices are untouched', async () => {
    const device = await addDevice(appA);
    const other = await addDevice(appA);
    const one = track(await login(device));
    const two = track(await login(device));
    const foreign = track(await login(other));

    const listed = await probe(one);
    assert.equal(listed.body.sessions.length, 2);
    assert.deepEqual(listed.body.sessions.filter((s) => s.current).map((s) => s.sessionId), [one.sessionId]);
    assert.ok(listed.body.sessions.every((s) => !('refreshToken' in s) && !('businessId' in s)));

    const out = await post('/logout', undefined, bearer(one.accessToken));
    assert.equal(out.status, 204);
    assert.equal((await probe(one)).status, 401);
    assert.equal((await refresh(device, one)).status, 401, 'the refresh token is revoked with the session');
    assert.equal((await probe(two)).status, 200);
    assert.equal((await probe(foreign)).status, 200);
    assert.equal((await post('/logout', undefined, bearer(one.accessToken))).status, 401, 'logout is not repeatable with a dead token');
    const rows = await familyRows(one.sessionId);
    assert.ok(rows.every((row) => row.revoke_reason === 'logout'));
    assert.ok((await auditActions(appA.id)).some((event) => event.action === 'mobile_session.revoked' && event.changes.sessionId === one.sessionId));
  });

  await t.test('a device can revoke its own other sessions, but never another device\'s or tenant\'s', async () => {
    const device = await addDevice(appA);
    const other = await addDevice(appA);
    const foreignTenant = await addDevice(appB);
    const one = track(await login(device));
    const two = track(await login(device));
    const sibling = track(await login(other));
    const outsider = track(await login(foreignTenant));

    for (const target of [sibling.sessionId, outsider.sessionId, randomUUID()]) {
      const res = await del(`/sessions/${target}`, bearer(one.accessToken));
      assert.equal(res.status, 404);
      assert.equal(code(res), 'MOBILE_SESSION_NOT_FOUND');
    }
    assert.equal((await del('/sessions/not-a-uuid', bearer(one.accessToken))).status, 400);
    assert.equal((await probe(sibling)).status, 200);
    assert.equal((await probe(outsider)).status, 200);

    assert.equal((await del(`/sessions/${two.sessionId}`, bearer(one.accessToken))).status, 204);
    assert.equal((await probe(two)).status, 401);
    assert.equal((await probe(one)).status, 200);

    const all = await post('/logout-all', undefined, bearer(one.accessToken));
    assert.equal(all.status, 200);
    assert.equal(all.body.revokedSessions, 1);
    assert.equal((await probe(one)).status, 401);
    assert.equal((await probe(sibling)).status, 200, 'another device is unaffected');
    assert.equal((await probe(outsider)).status, 200, 'another tenant is unaffected');
  });

  await t.test('disabled apps and suspended tenants are enforced on every path and recover when restored', async () => {
    const device = await addDevice(appA2);
    const session = track(await login(device));
    const issued = (await challengeFor(device)).body;

    await postgresPool.query("UPDATE mobile_apps SET status = 'disabled' WHERE id = $1", [appA2.id]);
    const probeDisabled = await probe(session);
    assert.equal(probeDisabled.status, 403);
    assert.equal(code(probeDisabled), 'MOBILE_APP_DISABLED');
    assert.equal(code(await refresh(device, session)), 'MOBILE_APP_DISABLED');
    assert.equal(code(await challengeFor(device)), 'MOBILE_APP_DISABLED');
    assert.equal(code(await post('/sessions', proofBody(device, issued))), 'MOBILE_APP_DISABLED');
    await postgresPool.query("UPDATE mobile_apps SET status = 'active' WHERE id = $1", [appA2.id]);
    assert.equal((await probe(session)).status, 200, 'a refused refresh did not rotate or revoke anything');

    await postgresPool.query("UPDATE businesses SET status = 'suspended' WHERE id = $1", [bizA]);
    const suspended = await probe(session);
    assert.equal(suspended.status, 403);
    assert.equal(code(suspended), 'TENANT_SUSPENDED');
    assert.equal(code(await refresh(device, session)), 'TENANT_SUSPENDED');
    assert.equal(code(await challengeFor(device)), 'TENANT_SUSPENDED');
    await postgresPool.query("UPDATE businesses SET status = 'active' WHERE id = $1", [bizA]);
    assert.equal((await probe(session)).status, 200);

    // A tenant that is suspended from the start can never authenticate.
    const gamma = await addDevice(appS);
    await postgresPool.query("UPDATE businesses SET status = 'suspended' WHERE id = $1", [bizS]);
    assert.equal(code(await challengeFor(gamma)), 'TENANT_SUSPENDED');
  });

  await t.test('revoked devices lose their sessions on every path', async () => {
    const device = await addDevice(appA);
    const session = track(await login(device));
    await postgresPool.query("UPDATE mobile_devices SET status = 'revoked', revoked_at = now() WHERE id = $1", [device.id]);
    assert.equal((await probe(session)).status, 401);
    const res = await refresh(device, session);
    assert.equal(res.status, 401);
    assert.ok((await familyRows(session.sessionId)).every((row) => row.revoke_reason === 'device_revoked'));
    assert.equal(code(await challengeFor(device)), 'MOBILE_DEVICE_NOT_AUTHORIZED');
  });

  await t.test('the per-device challenge cap is a durable backstop', async () => {
    const device = await addDevice(appA);
    for (let i = 0; i < 8; i += 1) assert.equal((await challengeFor(device)).status, 201);
    const capped = await challengeFor(device);
    assert.equal(capped.status, 429);
    assert.equal(code(capped), 'RATE_LIMIT_EXCEEDED');
    assert.equal(capped.headers.get('retry-after'), '300');
    // Another device is not affected.
    assert.equal((await challengeFor(await addDevice(appA))).status, 201);
  });

  // =============================================================================================
  // Staff revocation API
  async function staffLogin(email) {
    const res = await call(`${root}/auth/login`, 'POST', { email, password: 'StrongPassword123!' });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  }
  const asOwnerA = await staffLogin('ma-owner-a@test.local');
  const asOpA = await staffLogin('ma-op-a@test.local');
  const asOwnerB = await staffLogin('ma-owner-b@test.local');
  const devicesUrl = (biz, appInfo) => `${root}/businesses/${biz}/mobile-apps/${appInfo.id}/devices`;

  await t.test('staff list devices; operators may view but not revoke; other tenants see nothing', async () => {
    const device = await addDevice(appA);
    const session = track(await login(device));
    const listed = await call(devicesUrl(bizA, appA), 'GET', undefined, asOpA);
    assert.equal(listed.status, 200);
    const entry = listed.body.devices.find((d) => d.id === device.id);
    assert.equal(entry.status, 'active');
    assert.equal(entry.liveSessionCount, 1);
    assert.ok(!JSON.stringify(listed.body).includes('public_key') && !JSON.stringify(listed.body).includes('PRIVATE'));

    const op = await call(`${devicesUrl(bizA, appA)}/${device.id}/revoke`, 'POST', {}, asOpA);
    assert.equal(op.status, 403);
    assert.equal(code(op), 'INSUFFICIENT_PERMISSIONS');
    const noCsrf = await call(`${devicesUrl(bizA, appA)}/${device.id}/revoke`, 'POST', {}, { cookie: asOwnerA.cookie });
    assert.equal(noCsrf.status, 403);
    assert.equal((await probe(session)).status, 200);

    // Tenant B cannot reach tenant A's app or devices, however the URL is arranged.
    assert.equal((await call(devicesUrl(bizA, appA), 'GET', undefined, asOwnerB)).status, 403);
    assert.equal((await call(devicesUrl(bizB, appA), 'GET', undefined, asOwnerB)).status, 404);
    const crossRevoke = await call(`${devicesUrl(bizB, appB)}/${device.id}/revoke`, 'POST', {}, asOwnerB);
    assert.equal(crossRevoke.status, 404);
    assert.equal(code(crossRevoke), 'MOBILE_DEVICE_NOT_FOUND');
    assert.equal((await call(`${devicesUrl(bizB, appB)}/${device.id}/sessions/revoke`, 'POST', {}, asOwnerB)).status, 404);
    assert.equal((await call(`${devicesUrl(bizB, appB)}/${device.id}/sessions/${session.sessionId}`, 'DELETE', undefined, asOwnerB)).status, 404);
    assert.equal((await call(`${devicesUrl(bizA, appA)}/${device.id}/revoke`, 'POST', {}, asOwnerB)).status, 403);
    assert.equal((await probe(session)).status, 200, 'cross-tenant attempts changed nothing');
    assert.equal((await postgresPool.query('SELECT status FROM mobile_devices WHERE id = $1', [device.id])).rows[0].status, 'active');
  });

  await t.test('staff can revoke one session, all sessions, or the whole device; each is audited with the actor', async () => {
    const device = await addDevice(appA);
    const one = track(await login(device));
    const two = track(await login(device));
    const three = track(await login(device));

    const single = await call(`${devicesUrl(bizA, appA)}/${device.id}/sessions/${one.sessionId}`, 'DELETE', undefined, asOwnerA);
    assert.equal(single.status, 204);
    assert.equal((await probe(one)).status, 401);
    assert.equal((await probe(two)).status, 200);
    assert.equal((await call(`${devicesUrl(bizA, appA)}/${device.id}/sessions/${one.sessionId}`, 'DELETE', undefined, asOwnerA)).status, 404);

    const all = await call(`${devicesUrl(bizA, appA)}/${device.id}/sessions/revoke`, 'POST', {}, asOwnerA);
    assert.equal(all.status, 200);
    assert.deepEqual({ revokedSessions: all.body.revokedSessions, deviceRevoked: all.body.deviceRevoked }, { revokedSessions: 2, deviceRevoked: false });
    assert.equal((await probe(two)).status, 401);
    assert.equal((await probe(three)).status, 401);
    assert.equal((await postgresPool.query("SELECT count(*) FROM mobile_sessions WHERE mobile_device_id = $1 AND revoke_reason = 'admin'", [device.id])).rows[0].count, '3');
    const again = track(await login(device)); // the device itself is still allowed
    assert.equal((await probe(again)).status, 200);

    const revoke = await call(`${devicesUrl(bizA, appA)}/${device.id}/revoke`, 'POST', {}, { ...asOwnerA, 'x-request-id': 'mobile-06-revoke-1' });
    assert.equal(revoke.status, 200);
    assert.deepEqual({ revokedSessions: revoke.body.revokedSessions, deviceRevoked: revoke.body.deviceRevoked }, { revokedSessions: 1, deviceRevoked: true });
    assert.equal((await probe(again)).status, 401);
    assert.equal((await refresh(device, again)).status, 401);
    assert.equal(code(await challengeFor(device)), 'MOBILE_DEVICE_NOT_AUTHORIZED');
    const row = (await postgresPool.query('SELECT status, revoked_at FROM mobile_devices WHERE id = $1', [device.id])).rows[0];
    assert.equal(row.status, 'revoked');
    assert.ok(row.revoked_at);
    // Revoking again is harmless.
    assert.equal((await call(`${devicesUrl(bizA, appA)}/${device.id}/revoke`, 'POST', {}, asOwnerA)).body.deviceRevoked, false);
    assert.equal((await call(`${devicesUrl(bizA, appA)}/${randomUUID()}/revoke`, 'POST', {}, asOwnerA)).status, 404);

    const events = await auditActions(appA.id);
    const revokedEvent = events.find((event) => event.action === 'mobile_device.revoked' && event.changes.deviceId === device.id);
    assert.equal(revokedEvent.actor_user_id, ownerA);
    assert.equal(revokedEvent.request_id, 'mobile-06-revoke-1');
    assert.ok(events.some((event) => event.action === 'mobile_session.revoked' && event.actor_user_id === ownerA && event.changes.reason === 'admin'));
  });

  await t.test('disabling an app through the staff API revokes its sessions; re-enabling needs a fresh login', async () => {
    const device = await addDevice(appA2);
    const session = track(await login(device));
    const disable = await call(`${root}/businesses/${bizA}/mobile-apps/${appA2.id}/status`, 'PUT', { status: 'disabled' }, asOwnerA);
    assert.equal(disable.status, 200, JSON.stringify(disable.body));
    assert.equal((await probe(session)).status, 401, 'the session was revoked, so it is simply invalid');
    assert.ok((await familyRows(session.sessionId)).every((row) => row.revoke_reason === 'app_disabled'));
    assert.equal(code(await challengeFor(device)), 'MOBILE_APP_DISABLED');
    await call(`${root}/businesses/${bizA}/mobile-apps/${appA2.id}/status`, 'PUT', { status: 'active' }, asOwnerA);
    assert.equal((await probe(session)).status, 401, 'a session revoked by disabling stays revoked');
    assert.equal((await probe(track(await login(device)))).status, 200);
  });

  await t.test('rate limiting: IP, app, and device buckets return 429 with the fixed error', async () => {
    const { default: express } = await import('express');
    const { createMobileAuthLimiters, createMobileAuthRouter } = await import('../dist/modules/mobile-auth/mobile-auth.routes.js');
    const { errorHandler } = await import('../dist/middlewares/error-handler.js');
    const counts = new Map();
    const evaluator = {
      async consume(key, max) {
        const used = (counts.get(key) ?? 0) + 1;
        counts.set(key, used);
        return { allowed: used <= 3, limit: 3, remaining: Math.max(0, 3 - used), retryAfterSeconds: 7 };
      },
    };
    const limited = express();
    limited.use(express.json());
    limited.use('/mobile/auth', createMobileAuthRouter(createMobileAuthLimiters({ evaluator, isEnabled: () => true })));
    limited.use(errorHandler);
    const limitedServer = limited.listen(0, '127.0.0.1');
    await once(limitedServer, 'listening');
    t.after(() => new Promise((resolve) => limitedServer.close(() => resolve())));
    const url = `http://127.0.0.1:${limitedServer.address().port}/mobile/auth`;
    const send = (path, body) => call(`${url}${path}`, 'POST', body);
    const body = { publicAppId: `ma_${'x'.repeat(24)}`, deviceId: randomUUID() };
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push(await send('/challenges', body));
    assert.deepEqual(statuses.map((r) => r.status === 429), [false, false, false, true, true]);
    assert.equal(code(statuses[3]), 'RATE_LIMIT_EXCEEDED');
    assert.equal(statuses[3].headers.get('retry-after'), '7');
    // Refresh and bearer-authenticated routes are limited too (bearer by IP before any lookup).
    const refreshStatuses = [];
    for (let i = 0; i < 5; i += 1) refreshStatuses.push((await send('/sessions/refresh', { publicAppId: body.publicAppId, refreshToken: `omr_${'z'.repeat(43)}` })).status);
    assert.ok(refreshStatuses.includes(429));
    const logoutStatuses = [];
    for (let i = 0; i < 5; i += 1) logoutStatuses.push((await send('/logout', undefined)).status);
    assert.ok(logoutStatuses.includes(429));
  });

  await t.test('no raw token, challenge, signature, or private key was ever logged', async () => {
    const output = logged.join('\n');
    assert.ok(secrets.size > 20, 'the suite issued many tokens');
    for (const secret of secrets) assert.ok(!output.includes(secret), 'a raw token appeared in the logs');
    assert.ok(!output.includes('PRIVATE KEY'));
    assert.ok(!/"(accessToken|refreshToken|signature|challenge)"/.test(output));
    const events = logged.filter((line) => line.includes('"type":"security_event"') && line.includes('mobile.'));
    assert.ok(events.length > 0, 'security events were emitted');
    for (const type of ['mobile.session_created', 'mobile.session_refreshed', 'mobile.refresh_reuse_detected', 'mobile.session_revoked', 'mobile.session_rejected']) {
      assert.ok(events.some((line) => line.includes(`"eventType":"${type}"`)), `${type} was logged`);
    }
  });
});
