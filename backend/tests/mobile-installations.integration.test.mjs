// Mobile 05: live Android installation registration against an isolated schema.
// Covers challenge issue/expiry/replay, P-256 proof of possession, invalid and disabled apps,
// cross-tenant isolation, Play Integrity verdicts (via a stubbed verifier — Google is never called),
// attestation enforcement per app config, durable issuance cap, revocation, and audit rows.
// Skipped unless TEST_DATABASE_URL is set (local Docker test database only).
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test('live Android installation registration', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 120_000 }, async (t) => {
  const schema = `onussync_test_mobile_install_${randomUUID().replaceAll('-', '')}`;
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
    MOBILE_ATTESTATION_MODE: 'app_config',
    MOBILE_CHALLENGE_TTL_SECONDS: '300',
    MOBILE_CHALLENGES_PER_APP_PER_HOUR: '25',
  });

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  const crypto = await import('../dist/modules/mobile-installations/mobile-installations.crypto.js');
  const { setPlayIntegrityVerifier, PlayIntegrityError } = await import('../dist/modules/mobile-installations/mobile-installations.attestation.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  t.after(() => setPlayIntegrityVerifier(null));
  const api = `http://127.0.0.1:${server.address().port}/api/v1/mobile/installations`;

  const post = async (path, body) => {
    const res = await fetch(`${api}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };

  // --- Fixtures: tenant A (lax app, strict app, disabled app, same-package-as-B app), tenant B.
  const [bizA, bizB, bizSuspended, asstA, asstB, asstS] = Array.from({ length: 6 }, () => randomUUID());
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta'), ($3, 'Gamma')", [bizA, bizB, bizSuspended]);
  await postgresPool.query('INSERT INTO assistants (id, business_id, location_id) VALUES ($1, $4, NULL), ($2, $5, NULL), ($3, $6, NULL)', [asstA, asstB, asstS, bizA, bizB, bizSuspended]);
  const makeApp = async (businessId, assistantId, packageName, config = {}, status = 'active') => {
    const publicAppId = `ma_${randomBytes(24).toString('base64url')}`;
    const id = (await postgresPool.query(
      `INSERT INTO mobile_apps (business_id, assistant_id, public_app_id, name, android_package_name, config, status)
       VALUES ($1, $2, $3, 'App', $4, $5::jsonb, $6) RETURNING id`,
      [businessId, assistantId, publicAppId, packageName, JSON.stringify(config), status],
    )).rows[0].id;
    return { id, publicAppId, packageName, businessId };
  };
  const lax = await makeApp(bizA, asstA, 'com.alpha.lax', { requireDeviceIntegrity: false });
  const strict = await makeApp(bizA, asstA, 'com.alpha.strict', { requireDeviceIntegrity: true });
  const disabled = await makeApp(bizA, asstA, 'com.alpha.disabled', {}, 'disabled');
  const beta = await makeApp(bizB, asstB, 'com.beta.app', {});
  const suspendedApp = await makeApp(bizSuspended, asstS, 'com.gamma.app', {});
  await postgresPool.query("UPDATE businesses SET status = 'suspended' WHERE id = $1", [bizSuspended]);

  const newDevice = () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    return { privateKey, spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  };
  const signMessage = (device, message) =>
    sign('sha256', Buffer.from(message, 'utf8'), { key: device.privateKey, dsaEncoding: 'der' }).toString('base64');

  async function challengeFor(appInfo, device, extra = {}) {
    return post('/challenges', { publicAppId: appInfo.publicAppId, packageName: appInfo.packageName, publicKey: device.spki, ...extra });
  }
  /** A full, correct client flow up to (not including) the registration call. */
  async function prepare(appInfo, device = newDevice()) {
    const issued = await challengeFor(appInfo, device);
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const { challengeId, challenge, signing, integrity } = issued.body;
    return {
      device, issued: issued.body,
      body: { publicAppId: appInfo.publicAppId, challengeId, challenge, signature: signMessage(device, signing.message), installation: { appVersionName: '1.0.0', androidSdkInt: 34 } },
      integrity,
    };
  }
  const goodVerdict = (appInfo, requestHash, overrides = {}) => ({
    requestDetails: { requestPackageName: appInfo.packageName, requestHash, timestampMillis: String(Date.now()) },
    appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: appInfo.packageName },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
    ...overrides,
  });
  const stubVerifier = (impl) => setPlayIntegrityVerifier({ decode: impl });

  await t.test('challenge response: single-use random value bound to the app, only a hash is stored', async () => {
    const device = newDevice();
    const res = await challengeFor(lax, device);
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.body.challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(new Date(res.body.expiresAt).getTime() > Date.now());
    assert.equal(res.body.integrity.required, false);
    assert.match(res.body.signing.message, /^onussync\.mobile\.installation\.v1\n/);

    const row = (await postgresPool.query('SELECT * FROM mobile_attestation_challenges WHERE id = $1', [res.body.challengeId])).rows[0];
    assert.equal(row.business_id, bizA, 'tenant comes from the app');
    assert.equal(row.mobile_app_id, lax.id);
    assert.equal(row.challenge_hash, crypto.hashChallenge(res.body.challenge));
    assert.ok(!JSON.stringify(row).includes(res.body.challenge), 'raw challenge is not stored');
    assert.equal(row.consumed_at, null);
    assert.equal((await challengeFor(strict, device)).body.integrity.required, true);
  });

  await t.test('successful registration (attestation not required) stores only public material', async () => {
    const flow = await prepare(lax);
    const res = await post('/', flow.body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.device.created, true);
    assert.equal(res.body.device.integrityStatus, 'unverified');
    const device = (await postgresPool.query('SELECT * FROM mobile_devices WHERE id = $1', [res.body.device.deviceId])).rows[0];
    assert.equal(device.business_id, bizA);
    assert.equal(device.mobile_app_id, lax.id);
    assert.equal(device.public_key, flow.device.spki);
    assert.equal(device.android_package_name, 'com.alpha.lax');
    assert.deepEqual(device.installation_metadata, { appVersionName: '1.0.0', androidSdkInt: 34 });
    assert.equal(JSON.stringify(device).includes('PRIVATE'), false);
    const audit = await postgresPool.query("SELECT action, actor_user_id FROM mobile_app_audit_events WHERE mobile_app_id = $1 AND action = 'mobile_device.registered'", [lax.id]);
    assert.ok(audit.rowCount >= 1);
    assert.equal(audit.rows[0].actor_user_id, null);
  });

  await t.test('re-registering the same key is idempotent and reports created=false', async () => {
    const device = newDevice();
    const first = await post('/', (await prepare(lax, device)).body);
    const second = await post('/', (await prepare(lax, device)).body);
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.body.device.deviceId, first.body.device.deviceId);
    assert.equal(second.body.device.created, false);
  });

  await t.test('replay protection: a spent challenge is rejected, even with a valid signature', async () => {
    const flow = await prepare(lax);
    assert.equal((await post('/', flow.body)).status, 201);
    const replay = await post('/', flow.body);
    assert.equal(replay.status, 400);
    assert.equal(replay.body.error.code, 'MOBILE_CHALLENGE_REPLAYED');
  });

  await t.test('concurrent submissions of one challenge: exactly one wins', async () => {
    const flow = await prepare(lax);
    const results = await Promise.all(Array.from({ length: 6 }, () => post('/', flow.body)));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.ok(results.filter((r) => r.status !== 201).every((r) => ['MOBILE_CHALLENGE_REPLAYED'].includes(r.body.error.code)));
  });

  await t.test('expired challenges are rejected and a wrong challenge value is invalid', async () => {
    const flow = await prepare(lax);
    await postgresPool.query("UPDATE mobile_attestation_challenges SET expires_at = now() - interval '1 second', created_at = now() - interval '10 minutes' WHERE id = $1", [flow.body.challengeId]);
    const expired = await post('/', flow.body);
    assert.equal(expired.status, 400);
    assert.equal(expired.body.error.code, 'MOBILE_CHALLENGE_EXPIRED');

    const other = await prepare(lax);
    const wrong = await post('/', { ...other.body, challenge: crypto.generateChallenge() });
    assert.equal(wrong.body.error.code, 'MOBILE_CHALLENGE_INVALID');
    const unknown = await post('/', { ...other.body, challengeId: randomUUID() });
    assert.equal(unknown.body.error.code, 'MOBILE_CHALLENGE_INVALID');
    // A wrong guess does not burn the real challenge.
    assert.equal((await post('/', other.body)).status, 201);
  });

  await t.test('proof of possession: signature by another key, tampered signature, or junk is rejected', async () => {
    const flow = await prepare(lax);
    const impostor = newDevice();
    const forged = await post('/', { ...flow.body, signature: signMessage(impostor, flow.issued.signing.message) });
    assert.equal(forged.status, 403);
    assert.equal(forged.body.error.code, 'MOBILE_PROOF_INVALID');
    const noDevice = await postgresPool.query('SELECT 1 FROM mobile_devices WHERE public_key = $1', [flow.device.spki]);
    assert.equal(noDevice.rowCount, 0, 'no device is created');
    // The failed attempt burned the challenge.
    assert.equal((await post('/', flow.body)).body.error.code, 'MOBILE_CHALLENGE_REPLAYED');

    const junk = await prepare(lax);
    assert.equal((await post('/', { ...junk.body, signature: 'AAAAAAAAAAAA' })).body.error.code, 'MOBILE_PROOF_INVALID');
    const wrongMessage = await prepare(lax);
    assert.equal((await post('/', { ...wrongMessage.body, signature: signMessage(wrongMessage.device, 'something else') })).body.error.code, 'MOBILE_PROOF_INVALID');
  });

  await t.test('invalid public keys are rejected when the challenge is requested', async () => {
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const ed = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    for (const publicKey of [p384, ed, 'A'.repeat(120)]) {
      const res = await challengeFor(lax, { spki: publicKey });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_PUBLIC_KEY');
    }
  });

  await t.test('invalid app ID, malformed input, and client-supplied tenant IDs', async () => {
    const device = newDevice();
    const unknownApp = await post('/challenges', { publicAppId: `ma_${randomBytes(24).toString('base64url')}`, packageName: 'com.alpha.lax', publicKey: device.spki });
    assert.equal(unknownApp.status, 404);
    assert.equal(unknownApp.body.error.code, 'MOBILE_APP_NOT_FOUND');
    assert.equal((await post('/challenges', { publicAppId: 'short', packageName: 'com.alpha.lax', publicKey: device.spki })).status, 400);
    assert.equal((await post('/challenges', { publicAppId: lax.publicAppId, packageName: 'com.alpha.lax', publicKey: device.spki, businessId: bizB })).status, 400);
    assert.equal((await post('/', { publicAppId: lax.publicAppId, businessId: bizB })).status, 400);
    const regUnknown = await prepare(lax);
    assert.equal((await post('/', { ...regUnknown.body, publicAppId: `ma_${randomBytes(24).toString('base64url')}` })).body.error.code, 'MOBILE_APP_NOT_FOUND');
  });

  await t.test('disabled apps and suspended tenants cannot issue challenges or register', async () => {
    const device = newDevice();
    const res = await challengeFor(disabled, device);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'MOBILE_APP_DISABLED');

    // A challenge issued while active cannot be spent after the app is disabled.
    const target = await makeApp(bizA, asstA, 'com.alpha.toggle');
    const flow = await prepare(target);
    await postgresPool.query("UPDATE mobile_apps SET status = 'disabled' WHERE id = $1", [target.id]);
    const blocked = await post('/', flow.body);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'MOBILE_APP_DISABLED');
    assert.equal((await postgresPool.query('SELECT 1 FROM mobile_devices WHERE mobile_app_id = $1', [target.id])).rowCount, 0);

    const suspended = await challengeFor(suspendedApp, device);
    assert.equal(suspended.status, 403);
    assert.equal(suspended.body.error.code, 'TENANT_SUSPENDED');
  });

  await t.test('package name must match the registered app', async () => {
    const res = await challengeFor(lax, newDevice(), { packageName: 'com.evil.app' });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'MOBILE_PACKAGE_MISMATCH');
  });

  await t.test('cross-tenant isolation: challenges and devices never cross apps or tenants', async () => {
    const flow = await prepare(lax);
    // Tenant B's app ID with tenant A's challenge, signature, and package.
    const crossApp = await post('/', { ...flow.body, publicAppId: beta.publicAppId });
    assert.equal(crossApp.status, 400);
    assert.equal(crossApp.body.error.code, 'MOBILE_CHALLENGE_INVALID');
    // Same-tenant sibling app: also not accepted.
    const sibling = await post('/', { ...flow.body, publicAppId: strict.publicAppId });
    assert.equal(sibling.body.error.code, 'MOBILE_CHALLENGE_INVALID');
    // The original owner can still use it (the cross-app attempts did not burn it).
    assert.equal((await post('/', flow.body)).status, 201);

    // The same device key registered with two tenants yields independent rows in the right tenants.
    const shared = newDevice();
    const a = await post('/', (await prepare(lax, shared)).body);
    const b = await post('/', (await prepare(beta, shared)).body);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.device.deviceId, b.body.device.deviceId);
    const rows = (await postgresPool.query('SELECT id, business_id FROM mobile_devices WHERE id = ANY($1)', [[a.body.device.deviceId, b.body.device.deviceId]])).rows;
    const tenantOf = Object.fromEntries(rows.map((r) => [r.id, r.business_id]));
    assert.equal(tenantOf[a.body.device.deviceId], bizA);
    assert.equal(tenantOf[b.body.device.deviceId], bizB);
  });

  await t.test('attestation is required when the app config demands it, and verified server-side', async () => {
    stubVerifier(async () => { throw new Error('verifier must not be called without a token'); });
    const noToken = await prepare(strict);
    const missing = await post('/', noToken.body);
    assert.equal(missing.status, 403);
    assert.equal(missing.body.error.code, 'MOBILE_ATTESTATION_REQUIRED');

    // A client claim of success is not a token and is rejected as unsupported input.
    const claim = await prepare(strict);
    assert.equal((await post('/', { ...claim.body, attestationPassed: true })).status, 400);

    // Valid verdict bound to this registration's request hash.
    const good = await prepare(strict);
    stubVerifier(async (token, pkg) => {
      assert.equal(token, 'valid-token');
      assert.equal(pkg, 'com.alpha.strict');
      return goodVerdict(strict, good.integrity.requestHash);
    });
    const ok = await post('/', { ...good.body, integrityToken: 'valid-token' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.device.integrityStatus, 'passed');
    const stored = (await postgresPool.query('SELECT integrity_status, integrity_checked_at FROM mobile_devices WHERE id = $1', [ok.body.device.deviceId])).rows[0];
    assert.equal(stored.integrity_status, 'passed');
    assert.ok(stored.integrity_checked_at);
  });

  await t.test('invalid attestation verdicts are rejected and leave no device', async () => {
    const cases = {
      'wrong package': (hash) => goodVerdict(strict, hash, { requestDetails: { requestPackageName: 'com.evil.app', requestHash: hash, timestampMillis: String(Date.now()) } }),
      'replayed verdict (other request hash)': () => goodVerdict(strict, 'another-hash'),
      'stale token': (hash) => goodVerdict(strict, hash, { requestDetails: { requestPackageName: 'com.alpha.strict', requestHash: hash, timestampMillis: String(Date.now() - 3_600_000) } }),
      'unrecognized app': (hash) => goodVerdict(strict, hash, { appIntegrity: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' } }),
      'untrusted device': (hash) => goodVerdict(strict, hash, { deviceIntegrity: { deviceRecognitionVerdict: [] } }),
      'malformed payload': () => ({}),
    };
    for (const [label, build] of Object.entries(cases)) {
      const flow = await prepare(strict);
      stubVerifier(async () => build(flow.integrity.requestHash));
      const res = await post('/', { ...flow.body, integrityToken: 'token' });
      assert.equal(res.status, 403, label);
      assert.equal(res.body.error.code, 'MOBILE_ATTESTATION_FAILED', label);
      assert.equal((await postgresPool.query('SELECT 1 FROM mobile_devices WHERE public_key = $1', [flow.device.spki])).rowCount, 0, label);
    }
    // Google rejecting the token is a client failure; Google being unavailable fails closed.
    const rejected = await prepare(strict);
    stubVerifier(async () => { throw new PlayIntegrityError('invalid'); });
    assert.equal((await post('/', { ...rejected.body, integrityToken: 'garbage' })).body.error.code, 'MOBILE_ATTESTATION_FAILED');
    const down = await prepare(strict);
    stubVerifier(async () => { throw new PlayIntegrityError('unavailable'); });
    const unavailable = await post('/', { ...down.body, integrityToken: 'token' });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.error.code, 'MOBILE_ATTESTATION_UNAVAILABLE');
    assert.equal((await postgresPool.query('SELECT 1 FROM mobile_devices WHERE public_key = $1', [down.device.spki])).rowCount, 0);
    // Unexpected verifier errors also fail closed, with no detail in the response.
    const boom = await prepare(strict);
    stubVerifier(async () => { throw new Error('secret internal detail'); });
    const boomRes = await post('/', { ...boom.body, integrityToken: 'token' });
    assert.equal(boomRes.status, 503);
    assert.ok(!JSON.stringify(boomRes.body).includes('secret'));
  });

  await t.test('development policy: optional attestation is verified when sent and recorded as failed, never trusted', async () => {
    const flow = await prepare(lax);
    stubVerifier(async () => goodVerdict(lax, 'wrong-hash'));
    const res = await post('/', { ...flow.body, integrityToken: 'token' });
    assert.equal(res.status, 201);
    assert.equal(res.body.device.integrityStatus, 'failed');
    assert.equal(res.body.device.integrityRequired, false);
  });

  await t.test('revoked devices cannot re-register', async () => {
    const device = newDevice();
    const first = await post('/', (await prepare(lax, device)).body);
    await postgresPool.query("UPDATE mobile_devices SET status = 'revoked', revoked_at = now() WHERE id = $1", [first.body.device.deviceId]);
    const again = await post('/', (await prepare(lax, device)).body);
    assert.equal(again.status, 403);
    assert.equal(again.body.error.code, 'MOBILE_DEVICE_REVOKED');
    assert.equal((await postgresPool.query('SELECT status FROM mobile_devices WHERE id = $1', [first.body.device.deviceId])).rows[0].status, 'revoked');
  });

  await t.test('durable per-app issuance cap returns 429 even without Redis', async () => {
    const capped = await makeApp(bizA, asstA, 'com.alpha.capped');
    const statuses = [];
    for (let i = 0; i < 27; i += 1) statuses.push((await challengeFor(capped, newDevice())).status);
    assert.equal(statuses.filter((s) => s === 201).length, 25);
    assert.deepEqual(statuses.slice(25), [429, 429]);
    // The cap is per app: another app is unaffected.
    assert.equal((await challengeFor(beta, newDevice())).status, 201);
  });

  await t.test('rejections are audited per tenant and responses never leak internals', async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    const events = (await postgresPool.query(
      "SELECT business_id, changes FROM mobile_app_audit_events WHERE action = 'mobile_device.registration_rejected'",
    )).rows;
    assert.ok(events.length > 0);
    assert.ok(events.every((e) => [bizA, bizB].includes(e.business_id)));
    const reasons = new Set(events.map((e) => e.changes.reason));
    for (const code of ['MOBILE_CHALLENGE_REPLAYED', 'MOBILE_PROOF_INVALID', 'MOBILE_ATTESTATION_FAILED']) assert.ok(reasons.has(code), code);
    const serialized = JSON.stringify(events);
    assert.ok(!/privateKey|signature|integrityToken|challenge"/i.test(serialized));
  });

  await t.test('unknown paths under the mobile API 404 without falling through', async () => {
    const res = await fetch(`${api}/nope`, { method: 'POST' });
    assert.equal(res.status, 404);
  });
});
