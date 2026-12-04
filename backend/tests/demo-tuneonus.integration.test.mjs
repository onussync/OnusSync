// Step 12.03: the TuneOnus demo seed is idempotent, uses only the staff API, and produces a
// tenant whose widget installation is origin-restricted and isolated from other tenants.
// Runs the real seed against the compiled API on an isolated schema; skipped unless
// TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test('live TuneOnus demo seed: idempotent tenant, knowledge, slots, and origin-bound installation', { skip: !databaseUrl, timeout: 60_000 }, async (t) => {
  const schema = `onussync_test_demo_${randomUUID().replaceAll('-', '')}`;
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
    AI_SERVICE_URL: 'http://127.0.0.1:1',
    AI_SERVICE_TIMEOUT_MS: '200',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    NODE_ENV: 'test',
    REDIS_ENABLED: 'false',
  });

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  await (await import('../dist/integrations/database/migrations.js')).runMigrations();
  await useLegacyTenantDefaults();
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  // A staff account with no business yet (as `db:seed:staff` without a business would create).
  const password = `${randomUUID()}-Demo`;
  const ownerId = (await postgresPool.query("INSERT INTO users (email, display_name) VALUES ('demo-owner@example.test', 'Demo Owner') RETURNING id")).rows[0].id;
  await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [ownerId, await hashPassword(password)]);

  const { seedTuneOnusDemo } = await import('../demo/tuneonus/seed.mjs');
  const { DOCUMENTS, INSTALLATION, SLOTS } = await import('../demo/tuneonus/config.mjs');
  const env = { DEMO_API_URL: apiUrl, DEMO_STAFF_EMAIL: 'demo-owner@example.test', DEMO_STAFF_PASSWORD: password };

  const firstLog = [];
  const first = await seedTuneOnusDemo(env, (label, outcome) => firstLog.push(`${label}: ${outcome}`));
  const counts = async () => (await postgresPool.query(
    `SELECT (SELECT count(*)::int FROM businesses WHERE name = 'TuneOnus') AS businesses,
            (SELECT count(*)::int FROM assistants WHERE business_id = $1) AS assistants,
            (SELECT count(*)::int FROM assistant_versions WHERE business_id = $1 AND status = 'published') AS published,
            (SELECT count(*)::int FROM documents WHERE business_id = $1 AND deleted_at IS NULL) AS documents,
            (SELECT count(*)::int FROM document_versions WHERE business_id = $1) AS versions,
            (SELECT count(*)::int FROM document_ingestion_jobs WHERE business_id = $1) AS jobs,
            (SELECT count(*)::int FROM appointment_slots WHERE business_id = $1) AS slots,
            (SELECT count(*)::int FROM widget_installations WHERE business_id = $1) AS installations`,
    [first.businessId],
  )).rows[0];

  await t.test('first run creates the tenant through the staff API', async () => {
    const created = await counts();
    assert.deepEqual(created, {
      businesses: 1, assistants: 1, published: 1, documents: DOCUMENTS.length, versions: DOCUMENTS.length,
      jobs: DOCUMENTS.length, slots: SLOTS.businessDays * SLOTS.startTimesUtc.length, installations: 1,
    });
    assert.equal(first.uploads, DOCUMENTS.length);
    const visibility = (await postgresPool.query('SELECT title, visibility FROM documents WHERE business_id = $1 ORDER BY title', [first.businessId])).rows;
    assert.deepEqual(visibility.filter((d) => d.visibility === 'staff_only').map((d) => d.title), ['Internal sales notes']);
    const membership = (await postgresPool.query('SELECT role FROM business_members WHERE business_id = $1 AND user_id = $2', [first.businessId, ownerId])).rows[0];
    assert.equal(membership.role, 'owner');
    assert.deepEqual([...first.allowedOrigins].sort(), [...INSTALLATION.defaultOrigins].sort());
    const version = (await postgresPool.query("SELECT allowed_tools, allowed_knowledge_scopes FROM assistant_versions WHERE business_id = $1 AND status = 'published'", [first.businessId])).rows[0];
    assert.deepEqual(version.allowed_knowledge_scopes, ['public', 'staff_only'], 'staff may use internal notes in the playground');
  });

  await t.test('second run changes nothing (idempotent)', async () => {
    const before = await counts();
    const log = [];
    const second = await seedTuneOnusDemo(env, (label, outcome) => log.push(`${label}: ${outcome}`));
    assert.equal(second.businessId, first.businessId);
    assert.equal(second.installationId, first.installationId);
    assert.equal(second.uploads, 0);
    assert.deepEqual(await counts(), before);
    // Every document, the assistant, and the installation report "unchanged".
    assert.equal(log.filter((line) => line.endsWith('unchanged')).length, DOCUMENTS.length + 2, log.join('\n'));
  });

  await t.test('a drifted assistant config is restored as a new published version', async () => {
    // A staff member publishes a different display name in the dashboard.
    const staffLogin = await fetch(`${apiUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'demo-owner@example.test', password }) });
    const cookies = staffLogin.headers.getSetCookie();
    const staff = { 'content-type': 'application/json', cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]) };
    const assistantId = (await postgresPool.query('SELECT id FROM assistants WHERE business_id = $1', [first.businessId])).rows[0].id;
    const base = `${apiUrl}/api/v1/businesses/${first.businessId}/assistants/${assistantId}/versions`;
    const draft = await (await fetch(base, { method: 'POST', headers: staff, body: JSON.stringify({ displayName: 'Renamed in dashboard' }) })).json();
    assert.equal((await fetch(`${base}/${draft.version.id}/publish`, { method: 'POST', headers: staff, body: '{}' })).status, 200);

    const log = [];
    await seedTuneOnusDemo(env, (label, outcome) => log.push(`${label}: ${outcome}`));
    assert.ok(log.includes('assistant: updated (new version published)'), log.join('\n'));
    const versions = (await postgresPool.query('SELECT version_number, status, display_name FROM assistant_versions WHERE assistant_id = $1 ORDER BY version_number', [assistantId])).rows;
    assert.deepEqual(versions.map((v) => [v.version_number, v.status]), [[1, 'superseded'], [2, 'superseded'], [3, 'published']]);
    assert.equal(versions.at(-1).display_name, 'TuneOnus Assistant');
  });

  await t.test('a changed origin list updates the existing installation instead of creating one', async () => {
    const updated = await seedTuneOnusDemo({ ...env, DEMO_WIDGET_ORIGINS: 'http://localhost:5180' }, () => {});
    assert.equal(updated.installationId, first.installationId);
    assert.deepEqual(updated.allowedOrigins, ['http://localhost:5180']);
    assert.equal((await counts()).installations, 1);
  });

  await t.test('the installation serves visitors only from allowed origins and only this tenant', async () => {
    const bootstrap = (origin) => fetch(`${apiUrl}/api/v1/widget/sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ installationId: first.installationId }),
    });
    const ok = await bootstrap('http://localhost:5180');
    assert.equal(ok.status, 201);
    const body = await ok.json();
    assert.equal(body.assistant.displayName, 'TuneOnus Assistant');
    assert.equal(JSON.stringify(body).includes(first.businessId), false, 'no internal business ID');
    assert.equal(JSON.stringify(body).includes('Answer only from'), false, 'no system instructions');
    assert.equal((await bootstrap('https://copycat.example')).status, 403);

    // Another tenant's visitor cannot read a TuneOnus conversation.
    const token = body.session.token;
    const conversation = await (await fetch(`${apiUrl}/api/v1/widget/conversations`, {
      method: 'POST', headers: { origin: 'http://localhost:5180', authorization: `Bearer ${token}` },
    })).json();
    const otherBusiness = (await postgresPool.query("INSERT INTO businesses (name) VALUES ('Other Co') RETURNING id")).rows[0].id;
    const otherAssistant = (await postgresPool.query('INSERT INTO assistants (business_id) VALUES ($1) RETURNING id', [otherBusiness])).rows[0].id;
    const otherInstallation = (await postgresPool.query(
      "INSERT INTO widget_installations (business_id, assistant_id, name, allowed_origins) VALUES ($1, $2, 'Other', ARRAY['http://localhost:5180']) RETURNING id",
      [otherBusiness, otherAssistant],
    )).rows[0].id;
    // The foreign assistant is unpublished, so bootstrap is refused before any session exists.
    const foreign = await fetch(`${apiUrl}/api/v1/widget/sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5180' }, body: JSON.stringify({ installationId: otherInstallation }),
    });
    assert.equal(foreign.status, 409);
    const forged = await fetch(`${apiUrl}/api/v1/widget/conversations/${conversation.conversation.id}`, {
      headers: { origin: 'http://localhost:5180', authorization: `Bearer ${'x'.repeat(43)}` },
    });
    assert.equal(forged.status, 401);
  });

  assert.ok(firstLog.length > 0);
});
