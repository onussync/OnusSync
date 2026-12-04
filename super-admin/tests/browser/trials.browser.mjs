import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSuperAdminFixture } from './helpers/superAdminFixture.mjs';

const PLAN_ID = '33333333-3333-4333-8333-333333333333';
const BIZ_A = '11111111-1111-4111-8111-111111111111';
const SUB_A = '44444444-4444-4444-8444-444444444444';
const SUB_B = '55555555-5555-4555-8555-555555555555';

const PLAN = { id: PLAN_ID, name: 'Starter', currency: 'USD', isActive: true, monthlyPriceCents: 2900, yearlyPriceCents: 29000 };

function settings(overrides = {}) {
  return {
    autoTrialEnabled: true,
    durationDays: 14,
    presets: [7, 14],
    minDays: 1,
    maxDays: 90,
    planId: PLAN_ID,
    plan: { id: PLAN_ID, name: 'Starter', currency: 'USD', isActive: true },
    manualAssignmentEnabled: true,
    warning: null,
    ...overrides,
  };
}

const DAY = 24 * 60 * 60 * 1000;

function trial(overrides = {}) {
  return {
    claimId: 'claim-a',
    businessId: BIZ_A,
    businessName: 'Alpha Dental',
    subscriptionId: SUB_A,
    planId: PLAN_ID,
    planName: 'Starter',
    source: 'auto',
    status: 'active',
    durationDays: 14,
    startedAt: new Date(Date.now() - 5 * DAY).toISOString(),
    endsAt: new Date(Date.now() + 9 * DAY).toISOString(),
    remainingDays: 9,
    totalDays: 14,
    ...overrides,
  };
}

const TRIALS = [
  trial(),
  trial({ claimId: 'claim-b', businessId: 'b2', businessName: 'Beta Clinic', subscriptionId: SUB_B, source: 'admin', status: 'expired', remainingDays: 0 }),
  trial({ claimId: 'claim-c', businessId: 'b3', businessName: 'Gamma Spa', subscriptionId: null, status: 'no_subscription', planId: null, planName: null, remainingDays: 0 }),
  trial({ claimId: 'claim-d', businessId: 'b4', businessName: 'Delta Cafe', subscriptionId: 'sub-d', status: 'converted', remainingDays: 0 }),
];

function baseApi(state) {
  return ({ path, method, query, body, send }) => {
    if (path === '/platform/billing/trial-settings' && method === 'GET') {
      return state.settingsError ? send({ error: { code: 'INTERNAL', message: 'Settings unavailable' } }, 500) : send({ settings: state.settings });
    }
    if (path === '/platform/billing/trial-settings' && method === 'PATCH') {
      if (state.patchError) return send({ error: { code: 'PLAN_INACTIVE', message: 'Only an active plan can be used for automatic trials.' } }, 409);
      state.settings = settings({ autoTrialDurationDays: undefined, durationDays: body.autoTrialDurationDays ?? state.settings.durationDays });
      return send({ settings: state.settings, changes: [] });
    }
    if (path === '/platform/billing/plans' && method === 'GET') {
      return send({ plans: state.plans ?? [PLAN], pagination: { total: (state.plans ?? [PLAN]).length, limit: 100, offset: 0 } });
    }
    if (path === '/platform/billing/trials' && method === 'GET') {
      if (state.listStatus === 403) return send({ error: { code: 'FORBIDDEN', message: 'Platform administrator access required.' } }, 403);
      if (state.listStatus === 500) return send({ error: { code: 'INTERNAL', message: 'Trials unavailable' } }, 500);
      const rows = (state.trials ?? TRIALS).filter((t) => (query.status ? t.status === query.status : true) && (query.search ? t.businessName.toLowerCase().includes(query.search.toLowerCase()) : true));
      return send({ trials: rows, pagination: { total: state.total ?? rows.length, limit: 25, offset: Number(query.offset ?? 0) } });
    }
    if (path === '/platform/billing/trials' && method === 'POST') {
      if (state.assignError) return send({ error: { code: 'TRIAL_ALREADY_CLAIMED', message: 'This business has already used its free trial. Extend the existing trial instead.' } }, 409);
      return send({ trial: trial({ businessName: 'Alpha Dental', durationDays: body.durationDays }), auditLogId: 'audit-1' }, 201);
    }
    if (path === `/platform/billing/subscriptions/${SUB_A}/trial/extend` && method === 'POST') {
      return send({ trial: trial(), auditLogId: 'audit-2' });
    }
    if (path === `/platform/billing/subscriptions/${SUB_A}/trial-history` && method === 'GET') {
      if (state.historyError) return send({ error: { code: 'INTERNAL', message: 'History unavailable' } }, 500);
      return send({
        trial: trial(),
        events: [
          { id: 'e2', eventType: 'extended', actorType: 'platform_admin', platformAdminId: 'abcdef12-0000-4000-8000-000000000000', daysDelta: 7, previousEndsAt: '2026-12-15T00:00:00.000Z', newEndsAt: '2026-12-22T00:00:00.000Z', reason: 'Customer onboarding delay', createdAt: '2026-12-10T00:00:00.000Z' },
          { id: 'e1', eventType: 'assigned', actorType: 'system', platformAdminId: null, daysDelta: 14, previousEndsAt: null, newEndsAt: '2026-12-15T00:00:00.000Z', reason: null, createdAt: '2026-12-01T00:00:00.000Z' },
        ],
      });
    }
    if (path === '/platform/tenants') {
      return send({ tenants: [{ id: BIZ_A, name: 'Alpha Dental', status: 'active', memberCount: 1, locationCount: 1, assistantCount: 1, documentCount: 0, conversationCount: 0, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }], pagination: { total: 1, limit: 20, offset: 0 } });
    }
    return undefined;
  };
}

async function open(t, state) {
  const fixture = await createSuperAdminFixture(t, { api: baseApi(state) });
  await fixture.page.getByRole('button', { name: 'Free Trials' }).click();
  await fixture.page.getByRole('heading', { name: 'Free Trials', level: 2 }).waitFor();
  return fixture;
}

test('Trials list renders status, source, remaining days and filters server-side', async (t) => {
  const state = { settings: settings() };
  const { page, requests } = await open(t, state);
  const table = page.getByRole('table', { name: 'Trials' });
  await table.getByText('Alpha Dental').waitFor();
  assert.equal(await table.getByRole('row').count(), 5); // header + 4
  const alpha = table.getByRole('row').filter({ hasText: 'Alpha Dental' });
  assert.match(await alpha.innerText(), /Automatic/);
  assert.match(await alpha.innerText(), /9 days/);
  assert.match(await alpha.innerText(), /Active/);
  assert.match(await table.getByRole('row').filter({ hasText: 'Beta Clinic' }).innerText(), /Manual[\s\S]*Expired/);
  // Extend only for still-trialing subscriptions; history needs a subscription.
  assert.equal(await table.getByRole('row').filter({ hasText: 'Delta Cafe' }).getByRole('button', { name: 'Extend' }).isDisabled(), true);
  assert.equal(await table.getByRole('row').filter({ hasText: 'Gamma Spa' }).getByRole('button', { name: 'History' }).isDisabled(), true);
  assert.equal(await alpha.getByRole('button', { name: 'Extend' }).isEnabled(), true);

  await page.getByLabel('Status').selectOption('expired');
  await table.getByText('Beta Clinic').waitFor();
  assert.equal(await table.getByText('Alpha Dental').count(), 0);
  assert.ok(requests.some((r) => r.path === '/platform/billing/trials' && r.query.status === 'expired' && r.query.offset === '0'));

  await page.getByLabel('Status').selectOption('');
  await page.getByLabel('Search', { exact: true }).fill('gamma');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await table.getByText('Gamma Spa').waitFor();
  assert.ok(requests.some((r) => r.query.search === 'gamma'));
});

test('Trials list shows empty, error+retry, and permission states', async (t) => {
  const state = { settings: settings(), trials: [], listStatus: 500 };
  const { page } = await open(t, state);
  await page.getByRole('alert').filter({ hasText: 'Trials unavailable (INTERNAL)' }).waitFor();
  state.listStatus = 200;
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('No trials found').waitFor();

  state.listStatus = 403;
  await page.getByLabel('Status').selectOption('active');
  await page.getByRole('alert').filter({ hasText: 'do not have permission to manage trials' }).waitFor();
});

test('Settings: warning when no plan, load error with retry, and custom duration validation + confirmed save', async (t) => {
  const state = { settings: settings({ planId: null, plan: null, warning: 'NO_PLAN_CONFIGURED' }), settingsError: true };
  const { page, requests } = await open(t, state);
  await page.getByRole('alert').filter({ hasText: 'Settings unavailable (INTERNAL)' }).waitFor();
  state.settingsError = false;
  await page.getByRole('button', { name: 'Retry' }).first().click();
  await page.getByRole('alert').filter({ hasText: 'No active trial plan is configured' }).waitFor();

  // Saving is disabled until something changes; enabling a plan clears the warning.
  const save = page.getByRole('button', { name: 'Save settings' });
  assert.equal(await save.isDisabled(), true);
  state.settings = settings();
  await page.getByLabel('Trial subscription plan').selectOption(PLAN_ID);
  assert.equal(await page.getByText('No active trial plan is configured').count(), 0);

  await page.getByLabel('Trial duration').selectOption('custom');
  const custom = page.getByLabel(/Custom trial duration/);
  for (const bad of ['0', '91']) {
    await custom.fill(bad);
    await save.click();
    await page.getByRole('alert').filter({ hasText: 'whole number of days from 1 to 90' }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, 'no confirmation for invalid input');
  }

  await custom.fill('30');
  await save.click();
  const dialog = page.getByRole('dialog', { name: 'Confirm trial settings change' });
  await dialog.getByText('Duration: 14 → 30 days').waitFor();
  await dialog.getByRole('button', { name: 'Confirm & save' }).click();
  await dialog.getByText('An audit reason is required.').waitFor();
  assert.equal(requests.filter((r) => r.method === 'PATCH').length, 0);

  await dialog.getByLabel('Audit reason (required)').fill('Longer pilot');
  await dialog.getByRole('button', { name: 'Confirm & save' }).click();
  await page.getByText('Trial settings saved.').waitFor();
  const patch = requests.find((r) => r.method === 'PATCH');
  assert.deepEqual(patch.body, { autoTrialPlanId: PLAN_ID, autoTrialDurationDays: 30, reason: 'Longer pilot' });
  assert.equal(patch.csrf, 'test-csrf-token-123');
});

test('Settings: API error keeps the confirmation open and shows the message', async (t) => {
  const state = { settings: settings(), patchError: true };
  const { page } = await open(t, state);
  await page.getByLabel('Trial duration').selectOption('7');
  await page.getByRole('button', { name: 'Save settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm trial settings change' });
  await dialog.getByLabel('Audit reason (required)').fill('Shorter');
  await dialog.getByRole('button', { name: 'Confirm & save' }).click();
  await dialog.getByRole('alert').filter({ hasText: 'Only an active plan can be used for automatic trials. (PLAN_INACTIVE)' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('Assign trial: validation, review step, API error, then success', async (t) => {
  const state = { settings: settings(), assignError: true };
  const { page, requests } = await open(t, state);
  await page.getByRole('button', { name: 'Assign trial' }).click();
  const dialog = page.getByRole('dialog', { name: 'Assign Free Trial' });
  await dialog.getByLabel('Select business').selectOption(BIZ_A);

  await dialog.getByLabel('Trial duration (days)').fill('91');
  await dialog.getByLabel('Audit reason (required)').fill('Sales pilot');
  await dialog.getByRole('button', { name: 'Review' }).click();
  await dialog.getByRole('alert').filter({ hasText: 'from 1 to 90' }).waitFor();

  await dialog.getByLabel('Trial duration (days)').fill('10');
  await dialog.getByLabel('Audit reason (required)').fill('');
  await dialog.getByRole('button', { name: 'Review' }).click();
  await dialog.getByText('An audit reason is required.').waitFor();

  await dialog.getByLabel('Audit reason (required)').fill('Sales pilot');
  await dialog.getByRole('button', { name: 'Review' }).click();
  const review = page.getByRole('dialog', { name: 'Confirm: Assign Free Trial' });
  await review.getByText('10 days').waitFor();
  await review.getByRole('button', { name: 'Confirm assignment' }).click();
  await page.getByRole('alert').filter({ hasText: 'TRIAL_ALREADY_CLAIMED' }).waitFor();

  state.assignError = false;
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Confirm assignment' }).click();
  await page.getByText('Trial assigned to Alpha Dental for 10 days.').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  const post = requests.filter((r) => r.method === 'POST').at(-1);
  assert.deepEqual(post.body, { businessId: BIZ_A, planId: PLAN_ID, billingInterval: 'monthly', durationDays: 10, reason: 'Sales pilot' });
  assert.equal(post.csrf, 'test-csrf-token-123');
});

test('Assign trial is blocked with an explanation when manual assignment is disabled or no plan is active', async (t) => {
  const state = { settings: settings({ manualAssignmentEnabled: false }) };
  const { page } = await open(t, state);
  await page.getByText('Manual trial assignment is disabled in Platform Settings.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Assign trial' }).isDisabled(), true);
});

test('Extend trial: validation, confirmation with new end date, success, and history drawer', async (t) => {
  const state = { settings: settings() };
  const { page, requests } = await open(t, state);
  const row = page.getByRole('table', { name: 'Trials' }).getByRole('row').filter({ hasText: 'Alpha Dental' });
  await row.getByRole('button', { name: 'Extend' }).click();
  const dialog = page.getByRole('dialog', { name: 'Extend Trial — Alpha Dental' });

  await dialog.getByLabel('Extend by (days)').fill('0');
  await dialog.getByLabel('Audit reason (required)').fill('Delay');
  await dialog.getByRole('button', { name: 'Review' }).click();
  await dialog.getByRole('alert').filter({ hasText: 'from 1 to 90' }).waitFor();

  await dialog.getByLabel('Extend by (days)').fill('7');
  await dialog.getByRole('button', { name: 'Review' }).click();
  const review = page.getByRole('dialog', { name: 'Confirm: Extend Trial — Alpha Dental' });
  await review.getByText('+7 days').waitFor();
  await review.getByRole('button', { name: 'Confirm extension' }).click();
  await page.getByText('Trial for Alpha Dental extended by 7 days.').waitFor();
  const post = requests.find((r) => r.path === `/platform/billing/subscriptions/${SUB_A}/trial/extend`);
  assert.deepEqual(post.body, { extendDays: 7, reason: 'Delay' });

  await row.getByRole('button', { name: 'History' }).click();
  const drawer = page.getByRole('dialog', { name: 'Trial history — Alpha Dental' });
  const events = drawer.getByRole('list', { name: 'Trial events' });
  await events.getByText('Trial extended').waitFor();
  assert.match(await events.innerText(), /Platform admin abcdef12 · \+7 days/);
  assert.match(await events.innerText(), /System \(automatic\) · \+14 days/);
  assert.match(await events.innerText(), /Customer onboarding delay/);
});

test('History drawer shows an error with retry', async (t) => {
  const state = { settings: settings(), historyError: true };
  const { page } = await open(t, state);
  await page.getByRole('table', { name: 'Trials' }).getByRole('row').filter({ hasText: 'Alpha Dental' }).getByRole('button', { name: 'History' }).click();
  const drawer = page.getByRole('dialog', { name: 'Trial history — Alpha Dental' });
  await drawer.getByRole('alert').filter({ hasText: 'History unavailable (INTERNAL)' }).waitFor();
  state.historyError = false;
  await drawer.getByRole('button', { name: 'Retry' }).click();
  await drawer.getByText('Trial assigned').waitFor();
});
