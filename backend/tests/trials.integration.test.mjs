// Migration 0049 and the trial repository against the isolated local Docker test database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const sourceMigrations = new URL('../database/migrations/', import.meta.url);

async function withDirectoryUpTo(t, lastVersion) {
  const directory = await mkdtemp(join(tmpdir(), 'onussync-trials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = readdirSync(sourceMigrations).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
  for (const name of files) {
    if (Number(name.slice(0, 4)) <= lastVersion) await cp(new URL(name, sourceMigrations), join(directory, name));
  }
  return pathToFileURL(`${directory}/`);
}

test('migration 0049 backfills legacy trials and trial repository rules hold', { skip: !databaseUrl }, async (t) => {
  const schemaName = `test_trials_${randomUUID().replace(/-/g, '')}`;
  const adminPool = new Pool({ connectionString: databaseUrl });
  t.after(async () => {
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  });
  await adminPool.query(`CREATE SCHEMA ${schemaName}`);

  process.env.DATABASE_URL = withSearchPath(databaseUrl, schemaName);
  process.env.NODE_ENV = 'test';
  process.env.CORS_ORIGIN = 'http://localhost:5173';
  process.env.AI_SERVICE_URL = 'http://127.0.0.1:8001';
  process.env.AI_SERVICE_TIMEOUT_MS = '5000';
  process.env.AI_INTERNAL_AUTH_SECRET = 'test-internal-auth-secret-at-least-32-characters';
  process.env.REDIS_ENABLED = 'false';

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { closeDatabasePool, postgresPool } = await import('../dist/integrations/database/postgres.js');
  const trials = await import('../dist/modules/platform-admin/trials.repository.js');
  t.after(() => closeDatabasePool());

  const q = (sql, params) => postgresPool.query(sql, params);
  const one = async (sql, params) => (await q(sql, params)).rows[0];
  const user = async (email) => (await one(`INSERT INTO users (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).id;
  const business = async (name, ownerId) => {
    const id = (await one(`INSERT INTO businesses (name) VALUES ($1) RETURNING id`, [name])).id;
    await q(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`, [id, ownerId]);
    return id;
  };
  const plan = async (name, active = true) =>
    (await one(
      `INSERT INTO subscription_plans (name, monthly_price_cents, yearly_price_cents, currency, is_active)
       VALUES ($1, 99900, 999000, 'INR', $2) RETURNING id`,
      [name, active],
    )).id;
  const inTx = async (work) => {
    const client = await postgresPool.connect();
    try {
      await client.query('BEGIN');
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  // --- Apply 0001-0048 first so existing tenants and an existing trial predate 0049. -----------
  await runMigrations(await withDirectoryUpTo(t, 48));
  const legacyOwner = await user('legacy.owner@trials.test');
  const legacyBusiness = await business('Legacy Trial Co', legacyOwner);
  const noSubOwner = await user('nosub.owner@trials.test');
  const noSubBusiness = await business('Legacy No Subscription Co', noSubOwner);
  const legacyPlan = await plan('Legacy Plan');
  const legacyTrialEnd = new Date(Date.now() + 5 * 86_400_000);
  const legacyStart = new Date(legacyTrialEnd.getTime() - 14 * 86_400_000);
  const legacySub = (await one(
    `INSERT INTO tenant_subscriptions (business_id, plan_id, status, billing_interval, unit_price_cents, currency,
       started_at, current_period_start, current_period_end, trial_ends_at)
     VALUES ($1, $2, 'trialing', 'monthly', 0, 'INR', $3, $3, $4, $4) RETURNING id`,
    [legacyBusiness, legacyPlan, legacyStart, legacyTrialEnd],
  )).id;

  // --- Apply 0049 (and any later migration). ---------------------------------------------------
  await runMigrations();

  await t.test('existing trial is claimed as legacy with its dates unchanged', async () => {
    const claim = await one('SELECT * FROM tenant_trial_claims WHERE business_id = $1', [legacyBusiness]);
    assert.equal(claim.source, 'legacy');
    assert.equal(claim.subscription_id, legacySub);
    assert.equal(claim.owner_user_id, legacyOwner);
    assert.equal(claim.duration_days, 14);
    assert.equal(claim.ends_at.getTime(), legacyTrialEnd.getTime());
    assert.equal(claim.started_at.getTime(), legacyStart.getTime());
    const sub = await one('SELECT trial_ends_at, current_period_end FROM tenant_subscriptions WHERE id = $1', [legacySub]);
    assert.equal(sub.trial_ends_at.getTime(), legacyTrialEnd.getTime());
    assert.equal(sub.current_period_end.getTime(), legacyTrialEnd.getTime());
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_trial_claims')).n, 1);
  });

  await t.test('existing businesses stay legacy-unmetered; new businesses require a subscription', async () => {
    const legacy = await one('SELECT subscription_required FROM businesses WHERE id = $1', [noSubBusiness]);
    assert.equal(legacy.subscription_required, false);
    const fresh = await business('Fresh Co', await user('fresh.owner@trials.test'));
    assert.equal((await one('SELECT subscription_required FROM businesses WHERE id = $1', [fresh])).subscription_required, true);
  });

  const adminUser = await user('admin@trials.test');
  const adminId = (await one(`INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active') RETURNING id`, [adminUser])).id;
  const activePlan = await plan('Trial Plan');

  await t.test('an automatic trial snapshots the plan price and creates a trialing subscription', async () => {
    const owner = await user('auto.owner@trials.test');
    const businessId = await business('Auto Co', owner);
    const now = new Date('2026-12-04T10:00:00Z');
    const result = await inTx((client) =>
      trials.claimTrial(client, {
        businessId, planId: activePlan, durationDays: 14, source: 'auto',
        ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null, now,
      }),
    );
    assert.equal(result.status, 'claimed');
    assert.equal(result.endsAt.toISOString(), '2026-12-18T10:00:00.000Z');
    const sub = await one('SELECT * FROM tenant_subscriptions WHERE id = $1', [result.subscriptionId]);
    assert.equal(sub.status, 'trialing');
    assert.equal(sub.management_mode, 'manual');
    assert.equal(sub.unit_price_cents, 99900);
    assert.equal(sub.currency.trim(), 'INR');
    assert.equal(sub.trial_ends_at.toISOString(), '2026-12-18T10:00:00.000Z');
    assert.equal(sub.created_by_user_id, null);
    const events = (await q('SELECT * FROM tenant_trial_events WHERE business_id = $1', [businessId])).rows;
    assert.equal(events.length, 1);
    assert.equal(events[0].actor_type, 'system');
    assert.equal(events[0].event_type, 'assigned');
  });

  await t.test('a business can claim only one trial; the second attempt writes nothing', async () => {
    const owner = await user('dup.owner@trials.test');
    const businessId = await business('Dup Co', owner);
    const params = {
      businessId, planId: activePlan, durationDays: 14, source: 'auto',
      ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null,
    };
    assert.equal((await inTx((c) => trials.claimTrial(c, params))).status, 'claimed');
    // Live subscription exists, so this is refused before any write.
    assert.deepEqual(await inTx((c) => trials.claimTrial(c, params)), { status: 'skipped', reason: 'subscription_exists' });

    // After the trial subscription is cancelled the claim itself still blocks a second trial.
    await q(`UPDATE tenant_subscriptions SET status = 'cancelled' WHERE business_id = $1`, [businessId]);
    assert.deepEqual(await inTx((c) => trials.claimTrial(c, params)), { status: 'skipped', reason: 'already_claimed' });
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_trial_claims WHERE business_id = $1', [businessId])).n, 1);
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_subscriptions WHERE business_id = $1', [businessId])).n, 1);
  });

  await t.test('concurrent claims for one business create exactly one trial', async () => {
    const owner = await user('race.owner@trials.test');
    const businessId = await business('Race Co', owner);
    const params = {
      businessId, planId: activePlan, durationDays: 7, source: 'auto',
      ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null,
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => inTx((c) => trials.claimTrial(c, params))));
    assert.equal(results.filter((r) => r.status === 'claimed').length, 1);
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_subscriptions WHERE business_id = $1', [businessId])).n, 1);
  });

  await t.test('one automatic trial per owner user, but an administrator can still assign another business', async () => {
    const owner = await user('multi.owner@trials.test');
    const first = await business('Multi One', owner);
    const second = await business('Multi Two', owner);
    const auto = (businessId) => ({
      businessId, planId: activePlan, durationDays: 14, source: 'auto',
      ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null,
    });
    assert.equal((await inTx((c) => trials.claimTrial(c, auto(first)))).status, 'claimed');
    assert.deepEqual(await inTx((c) => trials.claimTrial(c, auto(second))), { status: 'skipped', reason: 'owner_limit' });
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_subscriptions WHERE business_id = $1', [second])).n, 0);

    const manual = await inTx((c) =>
      trials.claimTrial(c, {
        businessId: second, planId: activePlan, durationDays: 30, source: 'admin',
        ownerUserId: owner, platformAdminId: adminId, actorUserId: adminUser, reason: 'Sales pilot',
      }),
    );
    assert.equal(manual.status, 'claimed');
    const event = await one(`SELECT * FROM tenant_trial_events WHERE business_id = $1`, [second]);
    assert.equal(event.actor_type, 'platform_admin');
    assert.equal(event.platform_admin_id, adminId);
    assert.equal(event.reason, 'Sales pilot');
  });

  await t.test('inactive or missing plans, missing businesses and invalid input are refused', async () => {
    const owner = await user('plan.owner@trials.test');
    const businessId = await business('Plan Co', owner);
    const inactive = await plan('Retired Plan', false);
    const base = { businessId, durationDays: 14, source: 'auto', ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null };
    assert.deepEqual(await inTx((c) => trials.claimTrial(c, { ...base, planId: inactive })), { status: 'skipped', reason: 'plan_unavailable' });
    assert.deepEqual(await inTx((c) => trials.claimTrial(c, { ...base, planId: randomUUID() })), { status: 'skipped', reason: 'plan_unavailable' });
    assert.deepEqual(
      await inTx((c) => trials.claimTrial(c, { ...base, businessId: randomUUID(), planId: activePlan })),
      { status: 'skipped', reason: 'business_not_found' },
    );
    for (const durationDays of [0, 91, 1.5, -3]) {
      await assert.rejects(
        inTx((c) => trials.claimTrial(c, { ...base, planId: activePlan, durationDays })),
        (error) => error.code === 'INVALID_TRIAL_DURATION',
      );
    }
    // Source and administrator must agree.
    await assert.rejects(inTx((c) => trials.claimTrial(c, { ...base, planId: activePlan, source: 'admin' })));
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_trial_claims WHERE business_id = $1', [businessId])).n, 0);
  });

  await t.test('a rolled-back registration leaves no trial behind', async () => {
    const owner = await user('rollback.owner@trials.test');
    const businessId = await business('Rollback Co', owner);
    const client = await postgresPool.connect();
    try {
      await client.query('BEGIN');
      const result = await trials.claimTrial(client, {
        businessId, planId: activePlan, durationDays: 14, source: 'auto',
        ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null,
      });
      assert.equal(result.status, 'claimed');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_trial_claims WHERE business_id = $1', [businessId])).n, 0);
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_subscriptions WHERE business_id = $1', [businessId])).n, 0);
  });

  await t.test('extension: bounds, history, 180-day total cap, state rules', async () => {
    const owner = await user('ext.owner@trials.test');
    const businessId = await business('Extend Co', owner);
    const claimed = await inTx((c) =>
      trials.claimTrial(c, {
        businessId, planId: activePlan, durationDays: 90, source: 'admin',
        ownerUserId: owner, platformAdminId: adminId, actorUserId: adminUser, reason: 'Pilot',
      }),
    );
    const extend = (extendDays) =>
      inTx((c) => trials.extendTrial(c, { subscriptionId: claimed.subscriptionId, extendDays, platformAdminId: adminId, reason: 'Needs more time' }));

    for (const bad of [0, 91, 2.5]) {
      await assert.rejects(extend(bad), (error) => error.code === 'INVALID_TRIAL_EXTENSION');
    }
    const first = await extend(45);
    assert.equal(first.newEndsAt.getTime() - claimed.endsAt.getTime(), 45 * 86_400_000);
    assert.equal(first.totalDays, 135);
    const second = await extend(45);
    assert.equal(second.totalDays, 180);
    await assert.rejects(extend(1), (error) => error.code === 'TRIAL_EXTENSION_LIMIT' && error.statusCode === 409);

    const stored = await one('SELECT trial_ends_at, current_period_end, renewal_at FROM tenant_subscriptions WHERE id = $1', [claimed.subscriptionId]);
    assert.equal(stored.trial_ends_at.getTime(), second.newEndsAt.getTime());
    assert.equal(stored.current_period_end.getTime(), second.newEndsAt.getTime());
    assert.equal((await one('SELECT ends_at FROM tenant_trial_claims WHERE id = $1', [claimed.claimId])).ends_at.getTime(), second.newEndsAt.getTime());

    const history = await trials.findTrialBySubscriptionId(claimed.subscriptionId);
    assert.deepEqual(history.events.map((e) => e.eventType), ['assigned', 'extended', 'extended']);
    assert.equal(history.trial.status, 'active');
    assert.ok(history.trial.remainingDays > 130);

    // Not a trial anymore: no extension.
    await q(`UPDATE tenant_subscriptions SET status = 'active', trial_ends_at = NULL WHERE id = $1`, [claimed.subscriptionId]);
    await assert.rejects(extend(5), (error) => error.code === 'INVALID_SUBSCRIPTION_STATE');
    await assert.rejects(
      inTx((c) => trials.extendTrial(c, { subscriptionId: randomUUID(), extendDays: 5, platformAdminId: adminId, reason: 'x' })),
      (error) => error.code === 'SUBSCRIPTION_NOT_FOUND',
    );
  });

  await t.test('extending an elapsed trial gives usable days from now', async () => {
    const owner = await user('elapsed.owner@trials.test');
    const businessId = await business('Elapsed Co', owner);
    const claimed = await inTx((c) =>
      trials.claimTrial(c, {
        businessId, planId: activePlan, durationDays: 7, source: 'auto',
        ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null,
        now: new Date(Date.now() - 20 * 86_400_000),
      }),
    );
    assert.equal((await trials.findTrialBySubscriptionId(claimed.subscriptionId)).trial.status, 'expired');
    const before = Date.now();
    const result = await inTx((c) =>
      trials.extendTrial(c, { subscriptionId: claimed.subscriptionId, extendDays: 7, platformAdminId: adminId, reason: 'Goodwill' }),
    );
    assert.ok(Math.abs(result.newEndsAt.getTime() - (before + 7 * 86_400_000)) < 60_000);
    assert.equal((await trials.findTrialBySubscriptionId(claimed.subscriptionId)).trial.status, 'active');
  });

  await t.test('list derives status, remaining days and filters; search escapes wildcards', async () => {
    const all = await trials.listTrials({ limit: 100, offset: 0 });
    assert.ok(all.total >= 6);
    const expired = await trials.listTrials({ status: 'expired', limit: 100, offset: 0 });
    assert.ok(expired.trials.every((trial) => trial.status === 'expired' && trial.remainingDays === 0));
    const active = await trials.listTrials({ status: 'active', limit: 100, offset: 0 });
    assert.ok(active.trials.every((trial) => trial.status === 'active' && trial.remainingDays >= 1));
    const legacy = active.trials.find((trial) => trial.businessId === legacyBusiness);
    assert.equal(legacy.source, 'legacy');
    assert.equal(legacy.remainingDays, 5);
    assert.equal((await trials.listTrials({ search: '%', limit: 10, offset: 0 })).total, 0);
    assert.equal((await trials.listTrials({ search: 'legacy trial', limit: 10, offset: 0 })).total, 1);
    const page = await trials.listTrials({ limit: 2, offset: 0 });
    assert.equal(page.trials.length, 2);
    assert.equal(page.total, all.total);
  });

  await t.test('deleting a business removes its trial records; tenant RLS role has no access', async () => {
    const owner = await user('cascade.owner@trials.test');
    const businessId = await business('Cascade Co', owner);
    await inTx((c) =>
      trials.claimTrial(c, {
        businessId, planId: activePlan, durationDays: 14, source: 'auto',
        ownerUserId: owner, platformAdminId: null, actorUserId: null, reason: null,
      }),
    );
    await q('DELETE FROM businesses WHERE id = $1', [businessId]);
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_trial_claims WHERE business_id = $1', [businessId])).n, 0);
    assert.equal((await one('SELECT count(*)::int AS n FROM tenant_trial_events WHERE business_id = $1', [businessId])).n, 0);

    const role = await one(`SELECT 1 AS present FROM pg_roles WHERE rolname = 'onussync_tenant_app'`);
    if (role) {
      for (const table of ['tenant_trial_claims', 'tenant_trial_events']) {
        const priv = await one(`SELECT has_table_privilege('onussync_tenant_app', $1, 'SELECT') AS allowed`, [table]);
        assert.equal(priv.allowed, false, table);
      }
    }
  });
});
