import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

function cookies(response) {
  return Object.fromEntries(response.headers.getSetCookie().map((header) => {
    const [pair] = header.split(';');
    const separator = pair.indexOf('=');
    return [pair.slice(0, separator), pair.slice(separator + 1)];
  }));
}

function cookieHeader(value) {
  return Object.entries(value).map(([key, item]) => `${key}=${item}`).join('; ');
}

function withSearchPath(connectionString, schemaName) {
  const url = new URL(connectionString);
  url.searchParams.set('options', `-c search_path=${schemaName},public`);
  return url.toString();
}

test('platform settings authorization, persistence, runtime behavior, history, reset, and redaction', {
  skip: !databaseUrl,
}, async (t) => {
  const schemaName = `test_platform_settings_${randomUUID().replace(/-/g, '')}`;
  const adminPool = new Pool({ connectionString: databaseUrl });
  await adminPool.query(`CREATE SCHEMA ${schemaName}`);
  t.after(async () => {
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  });

  process.env.DATABASE_URL = withSearchPath(databaseUrl, schemaName);
  process.env.NODE_ENV = 'test';
  process.env.CORS_ORIGIN = 'http://localhost:5173';
  process.env.AI_SERVICE_URL = 'http://127.0.0.1:8001';
  process.env.AI_SERVICE_TIMEOUT_MS = '5000';
  process.env.AI_INTERNAL_AUTH_SECRET = 'settings-test-secret-that-must-never-be-returned';
  process.env.REDIS_ENABLED = 'false';

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { closeDatabasePool, postgresPool, runWithTenantRls } = await import('../dist/integrations/database/postgres.js');
  const { app } = await import('../dist/app.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  await runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await closeDatabasePool();
  });

  const passwordHash = await hashPassword('StrongPassphrase123!');
  const adminUser = (await postgresPool.query(
    `INSERT INTO users (email, display_name) VALUES ('settings.admin@onussync.test', 'Settings Admin') RETURNING id`,
  )).rows[0];
  const ownerUser = (await postgresPool.query(
    `INSERT INTO users (email, display_name) VALUES ('settings.owner@onussync.test', 'Settings Owner') RETURNING id`,
  )).rows[0];
  for (const user of [adminUser, ownerUser]) {
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [user.id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO platform_admins (user_id) VALUES ($1)", [adminUser.id]);
  const business = (await postgresPool.query("INSERT INTO businesses (name) VALUES ('Settings Tenant') RETURNING id")).rows[0];
  await postgresPool.query("INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')", [business.id, ownerUser.id]);

  const adminLogin = await fetch(`${baseUrl}/api/v1/platform/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'settings.admin@onussync.test', password: 'StrongPassphrase123!' }),
  });
  assert.equal(adminLogin.status, 200);
  const adminCookies = cookies(adminLogin);
  const adminHeaders = { cookie: cookieHeader(adminCookies) };
  const mutationHeaders = { ...adminHeaders, 'content-type': 'application/json', 'x-csrf-token': adminCookies.onussync_csrf };

  const ownerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'settings.owner@onussync.test', password: 'StrongPassphrase123!' }),
  });
  const ownerCookies = cookies(ownerLogin);
  const ownerHeaders = { cookie: cookieHeader(ownerCookies) };

  assert.equal((await fetch(`${baseUrl}/api/v1/platform/settings`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/v1/platform/settings`, { headers: ownerHeaders })).status, 403);
  const initial = await fetch(`${baseUrl}/api/v1/platform/settings`, { headers: adminHeaders });
  assert.equal(initial.status, 200);
  const initialBody = await initial.json();
  assert.equal(initialBody.categories.length, 10);
  assert.equal(JSON.stringify(initialBody).includes(process.env.AI_INTERNAL_AUTH_SECRET), false);

  const noCsrf = await fetch(`${baseUrl}/api/v1/platform/settings/registration`, {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ settings: { businessRegistrationEnabled: false }, reason: 'Pause onboarding' }),
  });
  assert.equal(noCsrf.status, 403);

  const invalid = await fetch(`${baseUrl}/api/v1/platform/settings/general`, {
    method: 'PATCH', headers: mutationHeaders,
    body: JSON.stringify({ settings: { supportEmail: 'invalid' }, reason: 'Bad contact' }),
  });
  assert.equal(invalid.status, 400);

  const disableRegistration = await fetch(`${baseUrl}/api/v1/platform/settings/registration`, {
    method: 'PATCH', headers: mutationHeaders,
    body: JSON.stringify({ settings: { businessRegistrationEnabled: false }, reason: 'Pause new business onboarding' }),
  });
  assert.equal(disableRegistration.status, 200);
  const createBusiness = await fetch(`${baseUrl}/api/v1/businesses`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json', 'x-csrf-token': ownerCookies.onussync_csrf },
    body: JSON.stringify({ name: 'Should Not Be Created' }),
  });
  assert.equal(createBusiness.status, 403);
  assert.equal((await createBusiness.json()).error.code, 'BUSINESS_REGISTRATION_DISABLED');
  assert.equal((await fetch(`${baseUrl}/api/v1/businesses/${business.id}`, { headers: ownerHeaders })).status, 200);

  const historyResponse = await fetch(`${baseUrl}/api/v1/platform/settings/registration/history`, { headers: adminHeaders });
  const history = await historyResponse.json();
  assert.equal(history.history[0].settingKey, 'businessRegistrationEnabled');
  assert.equal(history.history[0].previousValue, true);
  assert.equal(history.history[0].newValue, false);
  assert.equal(history.history[0].changedBy.email, 'settings.admin@onussync.test');
  assert.ok(history.history[0].requestId);

  const reset = await fetch(`${baseUrl}/api/v1/platform/settings/registration/reset`, {
    method: 'POST', headers: mutationHeaders,
    body: JSON.stringify({ confirmation: 'RESET', reason: 'Resume onboarding' }),
  });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).category.settings.find((item) => item.key === 'businessRegistrationEnabled').value, true);

  const maintenance = await fetch(`${baseUrl}/api/v1/platform/settings/general`, {
    method: 'PATCH', headers: mutationHeaders,
    body: JSON.stringify({ settings: { maintenanceMode: true, maintenanceMessage: 'Planned maintenance.' }, reason: 'Maintenance window' }),
  });
  assert.equal(maintenance.status, 200);
  const blocked = await fetch(`${baseUrl}/api/v1/businesses/${business.id}`, { headers: ownerHeaders });
  assert.equal(blocked.status, 503);
  assert.equal((await blocked.json()).error.message, 'Planned maintenance.');
  assert.equal((await fetch(`${baseUrl}/api/v1/platform/settings`, { headers: adminHeaders })).status, 200);

  await fetch(`${baseUrl}/api/v1/platform/settings/general/reset`, {
    method: 'POST', headers: mutationHeaders,
    body: JSON.stringify({ confirmation: 'RESET', reason: 'Finish maintenance window' }),
  });

  const widgetOff = await fetch(`${baseUrl}/api/v1/platform/settings/widget`, {
    method: 'PATCH', headers: mutationHeaders,
    body: JSON.stringify({ settings: { widgetAvailabilityEnabled: false }, reason: 'Widget incident' }),
  });
  assert.equal(widgetOff.status, 200);
  const widgetRequest = await fetch(`${baseUrl}/api/v1/widget/sessions`, {
    method: 'POST', headers: { origin: 'https://customer.example', 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  assert.equal(widgetRequest.status, 503);
  await fetch(`${baseUrl}/api/v1/platform/settings/widget/reset`, {
    method: 'POST', headers: mutationHeaders,
    body: JSON.stringify({ confirmation: 'RESET', reason: 'Widget incident resolved' }),
  });

  await assert.rejects(
    () => runWithTenantRls(business.id, (client) => client.query('SELECT setting_key FROM platform_settings')),
    /permission denied/i,
  );
});
