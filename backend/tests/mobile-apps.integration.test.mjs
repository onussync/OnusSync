// Mobile 04: staff mobile app configuration API.
// Exit checks: cross-tenant isolation, role checks, CSRF, package-name and config validation,
// duplicate registration, enable/disable (with session revocation), and transactional audit rows.
// Runs against an isolated schema; skipped unless TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

test('live staff mobile app configuration: tenancy, roles, validation, status, and audit', { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 90_000 }, async (t) => {
  const schema = `onussync_test_mobile_apps_${randomUUID().replaceAll('-', '')}`;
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
    AI_SERVICE_URL: 'http://127.0.0.1:8001',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
  });

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  // --- Two tenants: ownerA + operatorA in A, ownerB in B; one assistant each.
  const [ownerA, opA, ownerB] = [randomUUID(), randomUUID(), randomUUID()];
  const [bizA, bizB, assistantA, assistantA2, assistantB] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'm-owner-a@test.local'], [opA, 'm-op-a@test.local'], [ownerB, 'm-owner-b@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta')", [bizA, bizB]);
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($1, $4, 'operator'), ($2, $5, 'owner')`,
    [bizA, bizB, ownerA, opA, ownerB],
  );
  // One default assistant per business; A's second assistant is bound to a location.
  const locationA = (await postgresPool.query(
    "INSERT INTO business_locations (business_id, name, timezone) VALUES ($1, 'Branch', 'UTC') RETURNING id", [bizA],
  )).rows[0].id;
  await postgresPool.query(
    'INSERT INTO assistants (id, business_id, location_id) VALUES ($1, $3, NULL), ($2, $3, $6), ($4, $5, NULL)',
    [assistantA, assistantA2, bizA, assistantB, bizB, locationA],
  );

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
  const asOwnerA = await login('m-owner-a@test.local');
  const asOpA = await login('m-op-a@test.local');
  const asOwnerB = await login('m-owner-b@test.local');

  async function call(method, path, headers, body) {
    const res = await fetch(`${api}${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  }
  const errorCode = (res) => res.json?.error?.code;
  const appsA = `/businesses/${bizA}/mobile-apps`;
  const appsB = `/businesses/${bizB}/mobile-apps`;
  const auditRows = async (appId) => (await postgresPool.query(
    `SELECT action, actor_user_id, changes, request_id, business_id FROM mobile_app_audit_events
     WHERE mobile_app_id = $1 ORDER BY created_at, id`, [appId],
  )).rows;
  const auditCount = async () => Number((await postgresPool.query('SELECT count(*) FROM mobile_app_audit_events')).rows[0].count);

  let appA;

  await t.test('owner registers an Android app; the server owns business and public ID', async () => {
    const requestId = 'mobile-04-create-1';
    const created = await call('POST', appsA, { ...asOwnerA, 'x-request-id': requestId }, {
      name: '  Alpha Shop  ', androidPackageName: 'com.alpha.shop', assistantId: assistantA,
      config: { requireDeviceIntegrity: true },
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    appA = created.json.mobileApp;
    assert.equal(created.json.businessId, bizA);
    assert.equal(appA.businessId, bizA);
    assert.equal(appA.name, 'Alpha Shop');
    assert.equal(appA.platform, 'android');
    assert.equal(appA.androidPackageName, 'com.alpha.shop');
    assert.equal(appA.status, 'active');
    assert.match(appA.publicAppId, /^ma_[A-Za-z0-9_-]{32}$/);
    assert.deepEqual(appA.config, { allowAnonymousUsers: true, requireDeviceIntegrity: true });
    assert.equal(appA.activeDeviceCount, 0);
    assert.equal(appA.createdByUserId, ownerA);
    assert.equal(created.headers.get('cache-control'), 'no-store');

    const [audit] = await auditRows(appA.id);
    assert.equal(audit.action, 'mobile_app.created');
    assert.equal(audit.actor_user_id, ownerA);
    assert.equal(audit.business_id, bizA);
    assert.equal(audit.request_id, requestId);
    assert.equal(audit.changes.androidPackageName, 'com.alpha.shop');

    // Client-supplied tenant or identifier fields are rejected, not ignored.
    for (const extra of [{ businessId: bizB }, { publicAppId: 'ma_attacker_chosen_identifier_0001' }, { status: 'disabled' }]) {
      const res = await call('POST', appsA, asOwnerA, {
        name: 'X', androidPackageName: 'com.alpha.other', assistantId: assistantA, ...extra,
      });
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(errorCode(res), 'VALIDATION_ERROR');
    }
  });

  await t.test('invalid Android package names are rejected', async () => {
    const before = await auditCount();
    for (const androidPackageName of [
      'com', 'shop', '1com.alpha', 'com.1alpha', 'com..alpha', '.com.alpha', 'com.alpha.', 'com.alpha-shop',
      'com.alpha shop', ' com.alpha', 'com.alpha/shop', 'com.álpha', '_com.alpha', `com.${'a'.repeat(260)}`, 42, null,
    ]) {
      const res = await call('POST', appsA, asOwnerA, { name: 'Bad', androidPackageName, assistantId: assistantA });
      assert.equal(res.status, 400, `accepted ${JSON.stringify(androidPackageName)}`);
      assert.equal(errorCode(res), 'VALIDATION_ERROR');
    }
    assert.equal(await auditCount(), before, 'rejected requests write no audit rows');
  });

  await t.test('duplicate registration within a tenant is a 409 conflict', async () => {
    const dup = await call('POST', appsA, asOwnerA, { name: 'Again', androidPackageName: 'com.alpha.shop', assistantId: assistantA });
    assert.equal(dup.status, 409);
    assert.equal(errorCode(dup), 'MOBILE_APP_PACKAGE_EXISTS');
    const count = await postgresPool.query('SELECT count(*) FROM mobile_apps WHERE business_id = $1', [bizA]);
    assert.equal(Number(count.rows[0].count), 1);
  });

  await t.test('unauthenticated and CSRF-less requests are refused', async () => {
    assert.equal((await call('GET', appsA, {})).status, 401);
    const noCsrf = await call('POST', appsA, { cookie: asOwnerA.cookie }, {
      name: 'X', androidPackageName: 'com.alpha.csrf', assistantId: assistantA,
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(errorCode(noCsrf), 'CSRF_TOKEN_INVALID');
  });

  await t.test('operators can view but not create, edit, enable, or disable', async () => {
    const before = await auditCount();
    const list = await call('GET', appsA, asOpA);
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.mobileApps.map((item) => item.id), [appA.id]);
    assert.equal((await call('GET', `${appsA}/${appA.id}`, asOpA)).status, 200);

    assert.equal(errorCode(await call('POST', appsA, asOpA, {
      name: 'Op', androidPackageName: 'com.alpha.op', assistantId: assistantA,
    })), 'INSUFFICIENT_PERMISSIONS');
    assert.equal(errorCode(await call('PATCH', `${appsA}/${appA.id}`, asOpA, { name: 'Op' })), 'INSUFFICIENT_PERMISSIONS');
    assert.equal(errorCode(await call('PUT', `${appsA}/${appA.id}/status`, asOpA, { status: 'disabled' })), 'INSUFFICIENT_PERMISSIONS');

    const row = await postgresPool.query('SELECT name, status FROM mobile_apps WHERE id = $1', [appA.id]);
    assert.deepEqual(row.rows[0], { name: 'Alpha Shop', status: 'active' });
    assert.equal(await auditCount(), before);
  });

  await t.test('another tenant cannot read, change, or bind into tenant A', async () => {
    const before = await auditCount();
    assert.equal(errorCode(await call('GET', appsA, asOwnerB)), 'TENANT_ACCESS_DENIED');
    assert.equal(errorCode(await call('GET', `${appsA}/${appA.id}`, asOwnerB)), 'TENANT_ACCESS_DENIED');
    assert.equal(errorCode(await call('POST', appsA, asOwnerB, {
      name: 'Hijack', androidPackageName: 'com.beta.hijack', assistantId: assistantB,
    })), 'TENANT_ACCESS_DENIED');
    // Using B's own business path with A's app ID: the app is invisible, not forbidden.
    assert.equal(errorCode(await call('GET', `${appsB}/${appA.id}`, asOwnerB)), 'MOBILE_APP_NOT_FOUND');
    assert.equal(errorCode(await call('PATCH', `${appsB}/${appA.id}`, asOwnerB, { name: 'Stolen' })), 'MOBILE_APP_NOT_FOUND');
    assert.equal(errorCode(await call('PUT', `${appsB}/${appA.id}/status`, asOwnerB, { status: 'disabled' })), 'MOBILE_APP_NOT_FOUND');
    // B cannot bind A's assistant, and A cannot move its app onto B's assistant.
    assert.equal(errorCode(await call('POST', appsB, asOwnerB, {
      name: 'Beta', androidPackageName: 'com.beta.app', assistantId: assistantA,
    })), 'ASSISTANT_NOT_FOUND');
    assert.equal(errorCode(await call('PATCH', `${appsA}/${appA.id}`, asOwnerA, { assistantId: assistantB })), 'ASSISTANT_NOT_FOUND');
    assert.equal((await call('GET', appsB, asOwnerB)).json.mobileApps.length, 0);

    const row = await postgresPool.query('SELECT name, status, assistant_id FROM mobile_apps WHERE id = $1', [appA.id]);
    assert.deepEqual(row.rows[0], { name: 'Alpha Shop', status: 'active', assistant_id: assistantA });
    assert.equal(await auditCount(), before);

    // Package uniqueness is per tenant (0038), so B may register the same package name.
    const sameName = await call('POST', appsB, asOwnerB, { name: 'Beta', androidPackageName: 'com.alpha.shop', assistantId: assistantB });
    assert.equal(sameName.status, 201);
    assert.notEqual(sameName.json.mobileApp.publicAppId, appA.publicAppId);
  });

  await t.test('configuration updates are validated, allowlisted, and audited with diffs', async () => {
    const path = `${appsA}/${appA.id}`;
    for (const body of [
      {}, { config: { unknownFlag: true } }, { config: { allowAnonymousUsers: 'no' } }, { config: [] },
      { name: '' }, { name: 'x'.repeat(121) }, { androidPackageName: 'com.alpha.renamed' }, { status: 'disabled' },
      { businessId: bizB }, { assistantId: 'not-a-uuid' }, { publicAppId: 'ma_xxxxxxxxxxxxxxxxxxxxxxxx' },
    ]) {
      const res = await call('PATCH', path, asOwnerA, body);
      assert.equal(res.status, 400, `accepted ${JSON.stringify(body)}`);
      assert.equal(errorCode(res), 'VALIDATION_ERROR');
    }

    const updated = await call('PATCH', path, { ...asOwnerA, 'x-request-id': 'mobile-04-update-1' }, {
      name: 'Alpha Store', assistantId: assistantA2, config: { allowAnonymousUsers: false },
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.json));
    assert.equal(updated.json.mobileApp.name, 'Alpha Store');
    assert.equal(updated.json.mobileApp.assistantId, assistantA2);
    assert.equal(updated.json.mobileApp.androidPackageName, 'com.alpha.shop');
    assert.equal(updated.json.mobileApp.publicAppId, appA.publicAppId, 'public ID never changes');
    assert.deepEqual(updated.json.mobileApp.config, { allowAnonymousUsers: false, requireDeviceIntegrity: true });

    let audit = await auditRows(appA.id);
    assert.equal(audit.length, 2);
    assert.equal(audit[1].action, 'mobile_app.updated');
    assert.equal(audit[1].request_id, 'mobile-04-update-1');
    assert.deepEqual(audit[1].changes, {
      name: { from: 'Alpha Shop', to: 'Alpha Store' },
      assistantId: { from: assistantA, to: assistantA2 },
      'config.allowAnonymousUsers': { from: true, to: false },
    });

    // A no-op update succeeds without writing an audit row.
    const same = await call('PATCH', path, asOwnerA, { name: 'Alpha Store', config: { allowAnonymousUsers: false } });
    assert.equal(same.status, 200);
    audit = await auditRows(appA.id);
    assert.equal(audit.length, 2);
  });

  await t.test('disable revokes live sessions and is audited; enable restores; repeats are no-ops', async () => {
    // Seed a device, end user, and live session as the future SDK session API would.
    const publicKey = randomBytes(65).toString('base64');
    const device = (await postgresPool.query(
      `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint)
       VALUES ($1, $2, $3, 'ecdsa-p256', $4) RETURNING id`, [bizA, appA.id, publicKey, sha256(publicKey)],
    )).rows[0].id;
    const endUser = (await postgresPool.query(
      'INSERT INTO mobile_end_users (business_id, mobile_app_id) VALUES ($1, $2) RETURNING id', [bizA, appA.id],
    )).rows[0].id;
    const session = (await postgresPool.query(
      `INSERT INTO mobile_sessions (business_id, mobile_app_id, mobile_device_id, mobile_end_user_id, family_id,
         access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes', now() + interval '30 days') RETURNING id`,
      [bizA, appA.id, device, endUser, randomUUID(), sha256(randomUUID()), sha256(randomUUID())],
    )).rows[0].id;

    const detail = await call('GET', `${appsA}/${appA.id}`, asOpA);
    assert.equal(detail.json.mobileApp.activeDeviceCount, 1);

    for (const body of [{}, { status: 'paused' }, { status: 'disabled', reason: 'x' }]) {
      assert.equal(errorCode(await call('PUT', `${appsA}/${appA.id}/status`, asOwnerA, body)), 'VALIDATION_ERROR');
    }

    const disabled = await call('PUT', `${appsA}/${appA.id}/status`, asOwnerA, { status: 'disabled' });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.json.mobileApp.status, 'disabled');
    const revoked = await postgresPool.query('SELECT revoke_reason, revoked_at FROM mobile_sessions WHERE id = $1', [session]);
    assert.equal(revoked.rows[0].revoke_reason, 'app_disabled');
    assert.ok(revoked.rows[0].revoked_at);

    assert.equal((await call('PUT', `${appsA}/${appA.id}/status`, asOwnerA, { status: 'disabled' })).status, 200);
    const enabled = await call('PUT', `${appsA}/${appA.id}/status`, asOwnerA, { status: 'active' });
    assert.equal(enabled.json.mobileApp.status, 'active');
    const stillRevoked = await postgresPool.query('SELECT revoke_reason FROM mobile_sessions WHERE id = $1', [session]);
    assert.equal(stillRevoked.rows[0].revoke_reason, 'app_disabled', 're-enabling does not resurrect sessions');

    const audit = await auditRows(appA.id);
    assert.deepEqual(audit.slice(2).map((row) => row.action), ['mobile_app.disabled', 'mobile_app.enabled']);
    assert.deepEqual(audit[2].changes, { status: { from: 'active', to: 'disabled' }, revokedSessionCount: 1 });
    assert.ok(audit.every((row) => row.actor_user_id === ownerA && row.business_id === bizA));
  });

  await t.test('audit table is append-only for the tenant role and tenant-isolated under RLS', async () => {
    const { runWithTenantRls } = await import('../dist/integrations/database/postgres.js');
    const visible = await runWithTenantRls(bizB, (client) => client.query(
      'SELECT count(*) FROM mobile_app_audit_events WHERE mobile_app_id = $1', [appA.id],
    ));
    assert.equal(Number(visible.rows[0].count), 0, 'tenant B cannot see tenant A audit rows');
    await assert.rejects(
      runWithTenantRls(bizA, (client) => client.query('DELETE FROM mobile_app_audit_events WHERE business_id = $1', [bizA])),
      /permission denied/,
    );
    await assert.rejects(
      runWithTenantRls(bizA, (client) => client.query("UPDATE mobile_app_audit_events SET action = 'mobile_app.created'")),
      /permission denied/,
    );
  });
});
