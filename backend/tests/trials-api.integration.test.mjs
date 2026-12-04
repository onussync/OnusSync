// Free trial configuration over HTTP: authorization, settings, automatic assignment in all three
// business creation paths, manual assignment and extension, history, audit, and fail-closed access.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const PASSWORD = 'StrongPassphrase123!';
const DAY = 86_400_000;

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const separator = pair.indexOf('=');
    if (separator > 0) cookies[pair.slice(0, separator)] = pair.slice(separator + 1);
  }
  return cookies;
}
const cookieHeader = (cookies) => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');

test('free trial configuration, assignment, extension, audit and fail-closed access', { skip: !databaseUrl }, async (t) => {
  const schemaName = `test_trials_api_${randomUUID().replace(/-/g, '')}`;
  const adminPool = new Pool({ connectionString: databaseUrl });
  await adminPool.query(`CREATE SCHEMA ${schemaName}`);
  Object.assign(process.env, {
    DATABASE_URL: withSearchPath(databaseUrl, schemaName), NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173', AI_SERVICE_URL: 'http://127.0.0.1:8001', AI_SERVICE_TIMEOUT_MS: '5000',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters', REDIS_ENABLED: 'false',
  });

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { closeDatabasePool, postgresPool } = await import('../dist/integrations/database/postgres.js');
  const { app } = await import('../dist/app.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { assertTenantServiceAvailable } = await import('../dist/modules/entitlements/entitlements.repository.js');
  const { autoAssignTrial } = await import('../dist/modules/platform-admin/trials.service.js');
  const { invalidatePlatformSettingsCache } = await import('../dist/modules/platform-admin/settings.service.js');
  await runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await closeDatabasePool();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  });

  const q = (sql, params) => postgresPool.query(sql, params);
  const one = async (sql, params) => (await q(sql, params)).rows[0];
  const passwordHash = await hashPassword(PASSWORD);
  const makeUser = async (email) => {
    const id = (await one(`INSERT INTO users (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).id;
    await q(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`, [id, passwordHash]);
    return id;
  };
  const makePlan = async (name, { active = true, price = 99900 } = {}) =>
    (await one(
      `INSERT INTO subscription_plans (name, monthly_price_cents, yearly_price_cents, currency, is_active)
       VALUES ($1, $2, $3, 'INR', $4) RETURNING id`,
      [name, price, price * 10, active],
    )).id;

  // Platform admin, a tenant owner (legacy-style business without subscription), and a non-admin.
  const adminUserId = await makeUser('admin@trials-api.test');
  const adminRow = await one(`INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active') RETURNING id`, [adminUserId]);
  const ownerUserId = await makeUser('owner@trials-api.test');
  const tenantBusiness = (await one(`INSERT INTO businesses (name, subscription_required) VALUES ('Tenant Co', false) RETURNING id`)).id;
  await q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`, [tenantBusiness, ownerUserId]);
  const operatorUserId = await makeUser('operator@trials-api.test');
  await q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'operator')`, [tenantBusiness, operatorUserId]);

  const login = async (path, email) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
    });
    assert.equal(res.status, 200, `login ${email}`);
    return extractCookies(res);
  };
  const adminCookies = await login('/api/v1/platform/auth/login', 'admin@trials-api.test');
  const ownerCookies = await login('/api/v1/auth/login', 'owner@trials-api.test');
  const operatorCookies = await login('/api/v1/auth/login', 'operator@trials-api.test');

  const call = (cookies, method, path, body, { csrf = true } = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(cookies ? { cookie: cookieHeader(cookies) } : {}),
        ...(cookies && csrf ? { 'x-csrf-token': cookies.onussync_csrf } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const admin = (method, path, body, options) => call(adminCookies, method, `/api/v1/platform/billing${path}`, body, options);
  const setSettings = async (values) => {
    const res = await admin('PATCH', '/trial-settings', { ...values, reason: 'Test configuration' });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    return (await res.json()).settings;
  };
  const trialOf = (businessId) => one(
    `SELECT c.*, ts.status, ts.trial_ends_at, ts.plan_id FROM tenant_trial_claims c
       LEFT JOIN tenant_subscriptions ts ON ts.id = c.subscription_id WHERE c.business_id = $1`, [businessId]);
  const businessByOwnerEmail = async (email) => (await one(
    `SELECT b.id, b.subscription_required FROM businesses b JOIN business_members m ON m.business_id = b.id
       JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.role = 'owner' ORDER BY b.created_at LIMIT 1`, [email]));
  const auditActions = async (action) => (await q(`SELECT * FROM platform_audit_logs WHERE action = $1 ORDER BY created_at`, [action])).rows;
  const register = async (email, businessName) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD, displayName: 'New Owner', businessName }),
    });
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
    return { cookies: extractCookies(res), body: await res.json() };
  };

  await t.test('trial endpoints require a platform admin and a CSRF token', async () => {
    const reads = [['GET', '/trial-settings'], ['GET', '/trials'], ['GET', `/subscriptions/${randomUUID()}/trial-history`]];
    const writes = [
      ['PATCH', '/trial-settings', { autoTrialEnabled: false, reason: 'x' }],
      ['POST', '/trials', { businessId: tenantBusiness, planId: randomUUID(), durationDays: 14, reason: 'x' }],
      ['POST', `/subscriptions/${randomUUID()}/trial/extend`, { extendDays: 5, reason: 'x' }],
    ];
    for (const [method, path, body] of [...reads, ...writes]) {
      assert.equal((await call(null, method, `/api/v1/platform/billing${path}`, body)).status, 401, `anon ${method} ${path}`);
      for (const cookies of [ownerCookies, operatorCookies]) {
        assert.equal((await call(cookies, method, `/api/v1/platform/billing${path}`, body)).status, 403, `tenant ${method} ${path}`);
      }
    }
    for (const [method, path, body] of writes) {
      assert.equal((await admin(method, path, body, { csrf: false })).status, 403, `no csrf ${method} ${path}`);
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM platform_settings WHERE setting_key LIKE $1', ['autoTrial%'])).n, 0);
  });

  await t.test('defaults: automatic trials enabled for 14 days, with a warning until a plan is selected', async () => {
    const settings = (await (await admin('GET', '/trial-settings')).json()).settings;
    assert.equal(settings.autoTrialEnabled, true);
    assert.equal(settings.durationDays, 14);
    assert.deepEqual(settings.presets, [7, 14]);
    assert.equal(settings.minDays, 1);
    assert.equal(settings.maxDays, 90);
    assert.equal(settings.planId, null);
    assert.equal(settings.warning, 'NO_PLAN_CONFIGURED');
    assert.equal(settings.manualAssignmentEnabled, true);
  });

  await t.test('settings validation is enforced on the backend', async () => {
    for (const autoTrialDurationDays of [0, -1, 91, 365, 1.5, '14', null]) {
      const res = await admin('PATCH', '/trial-settings', { autoTrialDurationDays, reason: 'bad' });
      assert.equal(res.status, 400, `duration ${autoTrialDurationDays}`);
    }
    assert.equal((await admin('PATCH', '/trial-settings', { reason: 'nothing' })).status, 400);
    assert.equal((await admin('PATCH', '/trial-settings', { autoTrialDurationDays: 14 })).status, 400, 'reason is required');
    assert.equal((await admin('PATCH', '/trial-settings', { autoTrialDurationDays: 14, extra: 1, reason: 'x' })).status, 400);
    assert.equal((await admin('PATCH', '/trial-settings', { autoTrialPlanId: 'not-a-uuid', reason: 'x' })).status, 400);
    assert.equal((await admin('PATCH', '/trial-settings', { autoTrialPlanId: randomUUID(), reason: 'x' })).status, 404);
    const inactive = await makePlan('Retired', { active: false });
    const res = await admin('PATCH', '/trial-settings', { autoTrialPlanId: inactive, reason: 'x' });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, 'PLAN_INACTIVE');
    // The generic settings endpoint applies the same duration rule.
    const generic = await admin('PATCH', '/trial-settings', { autoTrialDurationDays: 91, reason: 'x' });
    assert.equal(generic.status, 400);
    const viaSettings = await call(adminCookies, 'PATCH', '/api/v1/platform/settings/billing', { settings: { autoTrialDurationDays: 0 }, reason: 'x' });
    assert.equal(viaSettings.status, 400);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform_settings WHERE setting_key LIKE $1', ['autoTrial%'])).n, 0);
  });

  await t.test('no active plan configured: registration succeeds, no trial is created, and access is refused (fail-closed)', async () => {
    const { body } = await register('noplan@trials-api.test', 'No Plan Co');
    const biz = await businessByOwnerEmail('noplan@trials-api.test');
    assert.equal(body.user.email, 'noplan@trials-api.test');
    assert.equal(biz.subscription_required, true);
    assert.equal(await trialOf(biz.id), undefined);
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_subscriptions WHERE business_id = $1', [biz.id])).n, 0);
    await assert.rejects(assertTenantServiceAvailable(postgresPool, biz.id), (e) => e.code === 'SUBSCRIPTION_INACTIVE' && e.statusCode === 403);
  });

  const trialPlan = await makePlan('Trial Plan');
  let legacyDates;

  await t.test('administrator selects the plan and duration; every change is audited', async () => {
    const before = (await auditActions('settings.updated')).length;
    const updated = await setSettings({ autoTrialPlanId: trialPlan, autoTrialDurationDays: 7 });
    assert.equal(updated.planId, trialPlan);
    assert.equal(updated.plan.name, 'Trial Plan');
    assert.equal(updated.durationDays, 7);
    assert.equal(updated.warning, null);
    const audits = (await auditActions('settings.updated')).slice(before);
    assert.equal(audits.length, 2);
    assert.deepEqual(audits.map((a) => a.metadata.settingKey).sort(), ['autoTrialDurationDays', 'autoTrialPlanId']);
    assert.ok(audits.every((a) => a.platform_admin_id === adminRow.id && a.reason === 'Test configuration'));
    const history = await q(`SELECT setting_key FROM platform_setting_history WHERE setting_key LIKE 'autoTrial%'`);
    assert.equal(history.rows.length, 2);
  });

  await t.test('self registration receives the configured trial in the same transaction', async () => {
    const started = Date.now();
    await register('seven@trials-api.test', 'Seven Day Co');
    const biz = await businessByOwnerEmail('seven@trials-api.test');
    const trial = await trialOf(biz.id);
    assert.equal(trial.source, 'auto');
    assert.equal(trial.duration_days, 7);
    assert.equal(trial.status, 'trialing');
    assert.equal(trial.plan_id, trialPlan);
    assert.ok(Math.abs(trial.ends_at.getTime() - (started + 7 * DAY)) < 60_000);
    assert.equal(trial.granted_by_platform_admin_id, null);
    const events = (await q('SELECT * FROM tenant_trial_events WHERE business_id = $1', [biz.id])).rows;
    assert.deepEqual(events.map((e) => [e.event_type, e.actor_type]), [['assigned', 'system']]);
    await assertTenantServiceAvailable(postgresPool, biz.id); // a trialing business is served
  });

  await t.test('changing the global settings never changes an existing trial', async () => {
    const biz = await businessByOwnerEmail('seven@trials-api.test');
    legacyDates = await trialOf(biz.id);
    await setSettings({ autoTrialDurationDays: 30, autoTrialEnabled: false });
    await setSettings({ autoTrialEnabled: true });
    const after = await trialOf(biz.id);
    assert.equal(after.ends_at.getTime(), legacyDates.ends_at.getTime());
    assert.equal(after.duration_days, 7);
    assert.equal(after.trial_ends_at.getTime(), legacyDates.trial_ends_at.getTime());
    // The new value applies to the next registration only.
    await register('thirty@trials-api.test', 'Thirty Day Co');
    assert.equal((await trialOf((await businessByOwnerEmail('thirty@trials-api.test')).id)).duration_days, 30);
  });

  await t.test('disabled: no automatic trial and no unlimited access for the new business', async () => {
    await setSettings({ autoTrialEnabled: false });
    await register('disabled@trials-api.test', 'Disabled Co');
    const biz = await businessByOwnerEmail('disabled@trials-api.test');
    assert.equal(await trialOf(biz.id), undefined);
    await assert.rejects(assertTenantServiceAvailable(postgresPool, biz.id), (e) => e.code === 'SUBSCRIPTION_INACTIVE');
    await setSettings({ autoTrialEnabled: true });
  });

  await t.test('additional business by a logged-in owner: one automatic trial per owner user', async () => {
    const { cookies } = await register('multi@trials-api.test', 'Multi One');
    const first = await businessByOwnerEmail('multi@trials-api.test');
    assert.equal((await trialOf(first.id)).source, 'auto');
    const res = await call(cookies, 'POST', '/api/v1/businesses', { name: 'Multi Two', timezone: 'UTC' });
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
    const secondId = (await res.json()).business.id;
    assert.equal(await trialOf(secondId), undefined, 'second business gets no automatic trial');
    assert.equal((await one('SELECT subscription_required FROM businesses WHERE id = $1', [secondId])).subscription_required, true);
    await assert.rejects(assertTenantServiceAvailable(postgresPool, secondId), (e) => e.code === 'SUBSCRIPTION_INACTIVE');
    assert.equal((await one(`SELECT count(*)::int AS n FROM tenant_trial_claims c JOIN business_members m ON m.business_id = c.business_id WHERE m.user_id = (SELECT id FROM users WHERE email = 'multi@trials-api.test') AND c.source = 'auto'`)).n, 1);
  });

  await t.test('platform-created business: the trial starts at creation', async () => {
    const res = await call(adminCookies, 'POST', '/api/v1/platform/accounts', {
      businessName: 'Platform Made Co', ownerName: 'Invited Owner', ownerEmail: 'invited@trials-api.test',
    });
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
    const biz = await businessByOwnerEmail('invited@trials-api.test');
    const trial = await trialOf(biz.id);
    assert.equal(trial.source, 'auto');
    assert.equal(trial.status, 'trialing');
    assert.equal(trial.duration_days, 30);
  });

  await t.test('a failure while recording the trial skips only the trial, never the registration transaction', async () => {
    const client = await postgresPool.connect();
    try {
      await client.query('BEGIN');
      const owner = (await client.query(`INSERT INTO users (email, display_name) VALUES ('sp@trials-api.test', 'SP') RETURNING id`)).rows[0].id;
      const business = (await client.query(`INSERT INTO businesses (name) VALUES ('Savepoint Co') RETURNING id`)).rows[0].id;
      // A malformed id makes the claim's SQL fail inside the savepoint.
      const outcome = await autoAssignTrial(client, { businessId: 'not-a-uuid', ownerUserId: owner });
      assert.deepEqual(outcome, { status: 'skipped', reason: 'error' });
      // The transaction is still usable and the business and owner inserted before the failure persist.
      const ok = await autoAssignTrial(client, { businessId: business, ownerUserId: owner });
      assert.equal(ok.status, 'assigned');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    assert.ok(await one(`SELECT id FROM businesses WHERE name = 'Savepoint Co'`));

    // And a rolled-back registration leaves neither business nor trial.
    const rolledBack = await postgresPool.connect();
    let businessId;
    try {
      await rolledBack.query('BEGIN');
      const owner = (await rolledBack.query(`INSERT INTO users (email, display_name) VALUES ('rb@trials-api.test', 'RB') RETURNING id`)).rows[0].id;
      businessId = (await rolledBack.query(`INSERT INTO businesses (name) VALUES ('Rollback Co') RETURNING id`)).rows[0].id;
      assert.equal((await autoAssignTrial(rolledBack, { businessId, ownerUserId: owner })).status, 'assigned');
      await rolledBack.query('ROLLBACK');
    } finally {
      rolledBack.release();
    }
    assert.equal(await one('SELECT id FROM businesses WHERE id = $1', [businessId]), undefined);
    assert.equal(await trialOf(businessId), undefined);
  });

  let manualBusiness;
  let manualSubscription;

  await t.test('manual assignment: validation, audit, and exclusive claim', async () => {
    manualBusiness = (await one(`INSERT INTO businesses (name, subscription_required) VALUES ('Manual Co', true) RETURNING id`)).id;
    const ownerOfManual = await makeUser('manual.owner@trials-api.test');
    await q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`, [manualBusiness, ownerOfManual]);
    const body = { businessId: manualBusiness, planId: trialPlan, durationDays: 21, reason: 'Sales pilot' };

    for (const durationDays of [0, 91, 2.5, '7']) {
      assert.equal((await admin('POST', '/trials', { ...body, durationDays })).status, 400, `duration ${durationDays}`);
    }
    assert.equal((await admin('POST', '/trials', { ...body, reason: '' })).status, 400);
    assert.equal((await admin('POST', '/trials', { ...body, businessId: randomUUID() })).status, 404);
    assert.equal((await admin('POST', '/trials', { ...body, planId: await makePlan('Draft', { active: false }) })).status, 409);

    const res = await admin('POST', '/trials', body);
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
    const created = await res.json();
    manualSubscription = created.subscription.id;
    assert.equal(created.subscription.status, 'trialing');
    assert.equal(created.trial.source, 'admin');
    assert.equal(created.trial.durationDays, 21);
    assert.equal(created.trial.status, 'active');
    assert.equal(created.trial.remainingDays, 21);
    const audit = (await auditActions('billing.trial_assigned')).find((a) => a.target_id === manualSubscription);
    assert.equal(audit.reason, 'Sales pilot');
    assert.equal(audit.platform_admin_id, adminRow.id);
    assert.equal(audit.metadata.businessId, manualBusiness);
    await assertTenantServiceAvailable(postgresPool, manualBusiness);

    // A business gets one trial: a second assignment is refused, even after the first ended.
    const again = await admin('POST', '/trials', body);
    assert.equal(again.status, 409);
    await q(`UPDATE tenant_subscriptions SET status = 'cancelled' WHERE id = $1`, [manualSubscription]);
    const afterEnd = await admin('POST', '/trials', body);
    assert.equal(afterEnd.status, 409);
    assert.equal((await afterEnd.json()).error.code, 'TRIAL_ALREADY_CLAIMED');
    await q(`UPDATE tenant_subscriptions SET status = 'trialing' WHERE id = $1`, [manualSubscription]);
  });

  await t.test('manual assignment is controlled by trialAvailabilityEnabled', async () => {
    await call(adminCookies, 'PATCH', '/api/v1/platform/settings/billing', { settings: { trialAvailabilityEnabled: false }, reason: 'Pause trials' });
    const target = (await one(`INSERT INTO businesses (name) VALUES ('Gated Co') RETURNING id`)).id;
    const body = { businessId: target, planId: trialPlan, durationDays: 7, reason: 'x' };
    const refused = await admin('POST', '/trials', body);
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).error.code, 'TRIAL_AVAILABILITY_DISABLED');
    const viaSubscription = await admin('POST', '/subscriptions', { businessId: target, planId: trialPlan, trialDays: 7, reason: 'x' });
    assert.equal(viaSubscription.status, 409);
    assert.equal(await trialOf(target), undefined);
    // Automatic trials are not affected by the manual switch.
    await register('gate-auto@trials-api.test', 'Gate Auto Co');
    assert.equal((await trialOf((await businessByOwnerEmail('gate-auto@trials-api.test')).id)).source, 'auto');
    await call(adminCookies, 'PATCH', '/api/v1/platform/settings/billing', { settings: { trialAvailabilityEnabled: true }, reason: 'Resume trials' });
  });

  await t.test('creating a subscription with trial days goes through the trial rules', async () => {
    const target = (await one(`INSERT INTO businesses (name) VALUES ('Via Subscription Co') RETURNING id`)).id;
    const res = await admin('POST', '/subscriptions', { businessId: target, planId: trialPlan, billingInterval: 'yearly', trialDays: 10, reason: 'Trial through subscription form' });
    assert.equal(res.status, 201);
    const sub = (await res.json()).subscription;
    assert.equal(sub.status, 'trialing');
    assert.equal(sub.billingInterval, 'yearly');
    assert.equal(sub.unitPriceCents, 999000, 'snapshot of the yearly price');
    assert.equal((await trialOf(target)).source, 'admin');
    assert.equal((await auditActions('billing.trial_assigned')).filter((a) => a.target_id === sub.id).length, 1);
    const duplicate = await admin('POST', '/subscriptions', { businessId: target, planId: trialPlan, trialDays: 10, reason: 'again' });
    assert.equal(duplicate.status, 409);
  });

  await t.test('extension: bounds, 180-day cap, history, audit, and the generic route cannot bypass the rules', async () => {
    const path = `/subscriptions/${manualSubscription}/trial/extend`;
    for (const extendDays of [0, 91, 2.5, '5']) {
      assert.equal((await admin('POST', path, { extendDays, reason: 'bad' })).status, 400, `extend ${extendDays}`);
    }
    assert.equal((await admin('POST', path, { extendDays: 5 })).status, 400, 'reason required');
    assert.equal((await admin('POST', `/subscriptions/${randomUUID()}/trial/extend`, { extendDays: 5, reason: 'x' })).status, 404);

    const before = await trialOf(manualBusiness);
    const res = await admin('POST', path, { extendDays: 30, reason: 'Needs more evaluation time' });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    const extended = await res.json();
    assert.equal(extended.trial.totalDays, 51);
    assert.equal(new Date(extended.subscription.trialEndsAt).getTime(), before.ends_at.getTime() + 30 * DAY);

    // The generic extend route delegates a trialing subscription to the trial rules.
    const generic = await admin('POST', `/subscriptions/${manualSubscription}/extend`, { extendDays: 90, reason: 'Generic route' });
    assert.equal(generic.status, 200);
    assert.equal((await trialOf(manualBusiness)).ends_at.getTime(), before.ends_at.getTime() + 120 * DAY);
    const genericTooLong = await admin('POST', `/subscriptions/${manualSubscription}/extend`, { extendDays: 200, reason: 'Too long' });
    assert.equal(genericTooLong.status, 400, 'a trial extension is limited to 90 days even on the generic route');

    // 21 + 30 + 90 = 141 days so far; 40 more would exceed 180.
    const over = await admin('POST', path, { extendDays: 40, reason: 'Over the cap' });
    assert.equal(over.status, 409);
    assert.equal((await over.json()).error.code, 'TRIAL_EXTENSION_LIMIT');
    assert.equal((await admin('POST', path, { extendDays: 39, reason: 'Exactly the cap' })).status, 200);
    assert.equal((await admin('POST', path, { extendDays: 1, reason: 'One too many' })).status, 409);

    const history = await (await admin('GET', `/subscriptions/${manualSubscription}/trial-history`)).json();
    assert.deepEqual(history.events.map((e) => [e.eventType, e.daysDelta]), [['assigned', 21], ['extended', 30], ['extended', 90], ['extended', 39]]);
    assert.ok(history.events.every((e) => e.actorType === 'platform_admin'));
    assert.equal(history.trial.totalDays, 180);

    const extendAudits = (await auditActions('billing.trial_extended')).filter((a) => a.target_id === manualSubscription);
    assert.equal(extendAudits.length, 3);
    assert.ok(extendAudits.every((a) => a.platform_admin_id === adminRow.id && a.reason));

    // A subscription that is no longer a trial cannot be extended through the trial route.
    await q(`UPDATE tenant_subscriptions SET status = 'active' WHERE id = $1`, [manualSubscription]);
    assert.equal((await admin('POST', path, { extendDays: 1, reason: 'Not a trial' })).status, 409);
    await q(`UPDATE tenant_subscriptions SET status = 'trialing' WHERE id = $1`, [manualSubscription]);
  });

  await t.test('list shows start, end, remaining days and status; filters work; elapsed trials block access', async () => {
    const all = await (await admin('GET', '/trials?limit=100')).json();
    assert.ok(all.pagination.total >= 6);
    const manual = all.trials.find((trial) => trial.businessId === manualBusiness);
    assert.equal(manual.status, 'active');
    assert.ok(manual.remainingDays >= 170 && manual.remainingDays <= 180);
    assert.ok(manual.startedAt && manual.endsAt && manual.planName === 'Trial Plan');

    // An elapsed trial reads as expired and the business is refused, with no sweep needed.
    const expiredBusiness = (await one(`INSERT INTO businesses (name) VALUES ('Elapsed Co') RETURNING id`)).id;
    const owner = await makeUser('elapsed@trials-api.test');
    await q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`, [expiredBusiness, owner]);
    const created = await (await admin('POST', '/trials', { businessId: expiredBusiness, planId: trialPlan, durationDays: 7, reason: 'Will elapse' })).json();
    await q(`UPDATE tenant_subscriptions SET current_period_start = now() - interval '9 days', started_at = now() - interval '9 days', current_period_end = now() - interval '2 days', renewal_at = now() - interval '2 days', trial_ends_at = now() - interval '2 days' WHERE id = $1`, [created.subscription.id]);
    await q(`UPDATE tenant_trial_claims SET started_at = now() - interval '9 days', ends_at = now() - interval '2 days' WHERE business_id = $1`, [expiredBusiness]);
    await assert.rejects(assertTenantServiceAvailable(postgresPool, expiredBusiness), (e) => e.code === 'SUBSCRIPTION_INACTIVE');
    const expired = await (await admin('GET', '/trials?status=expired&limit=100')).json();
    const row = expired.trials.find((trial) => trial.businessId === expiredBusiness);
    assert.equal(row.status, 'expired');
    assert.equal(row.remainingDays, 0);
    const active = await (await admin('GET', '/trials?status=active&limit=100')).json();
    assert.ok(!active.trials.some((trial) => trial.businessId === expiredBusiness));
    assert.equal((await admin('GET', '/trials?status=bogus')).status, 400);
    assert.equal((await admin('GET', '/trials?search=Elapsed')).status, 200);
  });

  await t.test('legacy tenants keep working, and trial records are platform-only', async () => {
    // tenantBusiness predates the fail-closed marker: no subscription, still served and unmetered.
    await assertTenantServiceAvailable(postgresPool, tenantBusiness);
    // The tenant role has no access to trial tables (checked at privilege level) and tenant APIs expose none.
    const trialPaths = ['/trials', '/trial-settings', '/trial-history'];
    for (const path of trialPaths) {
      const res = await call(ownerCookies, 'GET', `/api/v1/businesses/${tenantBusiness}${path}`);
      assert.ok([404, 403].includes(res.status), `${path} -> ${res.status}`);
    }
  });

  await t.test('businessRegistrationEnabled gates both customer creation paths and never the platform-admin path', async () => {
    const setRegistration = (enabled) => call(adminCookies, 'PATCH', '/api/v1/platform/settings/registration', { settings: { businessRegistrationEnabled: enabled }, reason: 'Rollout pause' });
    const owner = await register('gated-owner@trials-api.test', 'Gated Owner Co');
    assert.equal((await setRegistration(false)).status, 200);
    try {
      const beforeUsers = (await one(`SELECT count(*)::int AS n FROM users`)).n;
      const beforeBusinesses = (await one(`SELECT count(*)::int AS n FROM businesses`)).n;
      // 1. Self-registration (public).
      const selfRegister = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'blocked-register@trials-api.test', password: PASSWORD, displayName: 'Blocked', businessName: 'Blocked Co' }),
      });
      assert.equal(selfRegister.status, 403);
      assert.equal((await selfRegister.json()).error.code, 'BUSINESS_REGISTRATION_DISABLED');
      // 2. Additional business by a signed-in owner.
      const additional = await call(owner.cookies, 'POST', '/api/v1/businesses', { name: 'Blocked Second', timezone: 'UTC' });
      assert.equal(additional.status, 403);
      assert.equal((await additional.json()).error.code, 'BUSINESS_REGISTRATION_DISABLED');
      assert.equal((await one(`SELECT count(*)::int AS n FROM users`)).n, beforeUsers, 'no user was created');
      assert.equal((await one(`SELECT count(*)::int AS n FROM businesses`)).n, beforeBusinesses, 'no business was created');
      // 3. Platform-admin account creation is an operator action and is intentionally not paused.
      const platform = await call(adminCookies, 'POST', '/api/v1/platform/accounts', {
        businessName: 'Admin Made While Paused', ownerName: 'Paused Owner', ownerEmail: 'paused-owner@trials-api.test',
      });
      assert.equal(platform.status, 201, JSON.stringify(await platform.clone().json()));
      // Sign-in for existing accounts keeps working.
      await login('/api/v1/auth/login', 'gated-owner@trials-api.test');
    } finally {
      assert.equal((await setRegistration(true)).status, 200);
    }
    assert.equal((await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'resumed@trials-api.test', password: PASSWORD, displayName: 'Resumed', businessName: 'Resumed Co' }),
    })).status, 201);
  });

  await t.test('demo seed: reports a serviceable trial when automatic trials are configured, and warns when they are not', async () => {
    const { seedTuneOnusDemo } = await import('../demo/tuneonus/seed.mjs');
    const seedAs = async (email, businessName) => {
      await makeUser(email);
      const lines = [];
      const result = await seedTuneOnusDemo(
        { DEMO_API_URL: baseUrl, DEMO_STAFF_EMAIL: email, DEMO_STAFF_PASSWORD: PASSWORD },
        (label, outcome) => lines.push(`${label}: ${outcome}`),
      );
      return { result, lines, business: await one('SELECT id, subscription_required FROM businesses WHERE id = $1', [result.businessId]) };
    };

    await setSettings({ autoTrialEnabled: true, autoTrialPlanId: trialPlan, autoTrialDurationDays: 14 });
    const withTrial = await seedAs('demo-with-trial@trials-api.test', 'TuneOnus');
    assert.equal(withTrial.result.entitlement.level, 'info', withTrial.lines.join('\n'));
    assert.match(withTrial.lines.find((line) => line.startsWith('subscription:')), /free trial until/);
    assert.equal((await trialOf(withTrial.business.id)).source, 'auto');

    await setSettings({ autoTrialEnabled: false });
    const withoutTrial = await seedAs('demo-no-trial@trials-api.test', 'TuneOnus');
    assert.equal(withoutTrial.result.entitlement.level, 'warning', withoutTrial.lines.join('\n'));
    assert.match(withoutTrial.lines.find((line) => line.startsWith('subscription:')), /^subscription: WARNING: /);
    assert.equal(withoutTrial.business.subscription_required, true);
    await assert.rejects(assertTenantServiceAvailable(postgresPool, withoutTrial.business.id), (e) => e.code === 'SUBSCRIPTION_INACTIVE');
    await setSettings({ autoTrialEnabled: true });
  });

  await t.test('settings cache: a setting change is visible to registration immediately on the same process', async () => {
    invalidatePlatformSettingsCache();
    await setSettings({ autoTrialDurationDays: 14 });
    await register('fourteen@trials-api.test', 'Fourteen Co');
    assert.equal((await trialOf((await businessByOwnerEmail('fourteen@trials-api.test')).id)).duration_days, 14);
  });
});
