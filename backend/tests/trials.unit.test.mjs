// Free trial rules: pure duration, extension, remaining-days and status derivation.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DAY_MS,
  TRIAL_MAX_DAYS,
  TRIAL_MAX_EXTENSION_DAYS,
  TRIAL_MAX_TOTAL_DAYS,
  addDays,
  computeTrialExtension,
  deriveTrialStatus,
  isValidTrialDuration,
  isValidTrialExtension,
  remainingTrialDays,
} from '../dist/modules/platform-admin/trials.domain.js';
import {
  validateAssignTrialBody,
  validateExtendTrialBody,
  validateListTrialsQuery,
  validateUpdateTrialSettingsBody,
} from '../dist/modules/platform-admin/trials.validation.js';
import { validateUpdateSettingsBody } from '../dist/modules/platform-admin/settings.validation.js';
import { HttpError } from '../dist/utils/http-error.js';

const NOW = new Date('2026-12-04T12:00:00Z');
const daysFrom = (base, days) => new Date(base.getTime() + days * DAY_MS);

test('trial duration is a whole number of days from 1 to 90', () => {
  for (const ok of [1, 7, 14, 30, 90]) assert.equal(isValidTrialDuration(ok), true, `${ok}`);
  for (const bad of [0, -1, 91, 365, 1.5, NaN, Infinity, '14', null, undefined, {}]) {
    assert.equal(isValidTrialDuration(bad), false, String(bad));
  }
  assert.equal(TRIAL_MAX_DAYS, 90);
});

test('trial extension is a whole number of days from 1 to 90', () => {
  for (const ok of [1, 30, 90]) assert.equal(isValidTrialExtension(ok), true, `${ok}`);
  for (const bad of [0, 91, 180, 2.5, '7', null]) assert.equal(isValidTrialExtension(bad), false, String(bad));
  assert.equal(TRIAL_MAX_EXTENSION_DAYS, 90);
  assert.equal(TRIAL_MAX_TOTAL_DAYS, 180);
});

test('remaining days round up and never go negative', () => {
  assert.equal(remainingTrialDays(daysFrom(NOW, 14), NOW), 14);
  assert.equal(remainingTrialDays(new Date(NOW.getTime() + 3 * 3_600_000), NOW), 1);
  assert.equal(remainingTrialDays(NOW, NOW), 0);
  assert.equal(remainingTrialDays(daysFrom(NOW, -2), NOW), 0);
});

test('trial status is derived from the subscription, so an elapsed trial reads as expired', () => {
  assert.equal(deriveTrialStatus({ status: 'trialing', trialEndsAt: daysFrom(NOW, 1) }, NOW), 'active');
  assert.equal(deriveTrialStatus({ status: 'trialing', trialEndsAt: daysFrom(NOW, -1) }, NOW), 'expired');
  assert.equal(deriveTrialStatus({ status: 'trialing', trialEndsAt: NOW }, NOW), 'expired');
  // Missing trial bounds are invalid data, never evidence the trial may continue.
  assert.equal(deriveTrialStatus({ status: 'trialing', trialEndsAt: null }, NOW), 'expired');
  assert.equal(deriveTrialStatus({ status: 'active', trialEndsAt: daysFrom(NOW, -5) }, NOW), 'converted');
  assert.equal(deriveTrialStatus({ status: 'past_due', trialEndsAt: null }, NOW), 'converted');
  for (const status of ['cancelled', 'suspended', 'expired']) {
    assert.equal(deriveTrialStatus({ status, trialEndsAt: null }, NOW), 'ended', status);
  }
  assert.equal(deriveTrialStatus(null, NOW), 'no_subscription');
});

test('extension counts from the later of the current end and now', () => {
  const startedAt = daysFrom(NOW, -10);
  const running = computeTrialExtension(startedAt, daysFrom(NOW, 4), 7, NOW);
  assert.deepEqual(running.newEndsAt, daysFrom(NOW, 11));
  assert.equal(running.totalDays, 21);

  // An elapsed trial extended by 7 days gives 7 usable days from now, not 7 days in the past.
  const elapsed = computeTrialExtension(daysFrom(NOW, -20), daysFrom(NOW, -6), 7, NOW);
  assert.deepEqual(elapsed.newEndsAt, daysFrom(NOW, 7));
  assert.equal(elapsed.totalDays, 27);
});

test('extension is refused beyond 180 days in total and allowed up to exactly 180', () => {
  const startedAt = daysFrom(NOW, -100);
  const atLimit = computeTrialExtension(startedAt, daysFrom(NOW, 10), 70, NOW);
  assert.equal(atLimit.totalDays, 180);
  assert.equal('error' in atLimit, false);

  const over = computeTrialExtension(startedAt, daysFrom(NOW, 10), 71, NOW);
  assert.deepEqual(over, { error: 'TRIAL_EXTENSION_LIMIT', maxTotalDays: 180 });
});

test('addDays adds whole days without mutating its input', () => {
  const base = new Date(NOW);
  assert.deepEqual(addDays(base, 14), daysFrom(NOW, 14));
  assert.deepEqual(base, NOW);
});

const UUID = '11111111-1111-4111-8111-111111111111';

test('trial settings body: any whole 1-90 duration is accepted, anything else is rejected', () => {
  for (const autoTrialDurationDays of [1, 7, 14, 45, 90]) {
    assert.equal(validateUpdateTrialSettingsBody({ autoTrialDurationDays, reason: 'ok' }).autoTrialDurationDays, autoTrialDurationDays);
  }
  for (const autoTrialDurationDays of [0, 91, -5, 1.5, '14', null, NaN]) {
    assert.throws(() => validateUpdateTrialSettingsBody({ autoTrialDurationDays, reason: 'x' }), HttpError, String(autoTrialDurationDays));
  }
  assert.throws(() => validateUpdateTrialSettingsBody({ reason: 'nothing to change' }), HttpError);
  assert.throws(() => validateUpdateTrialSettingsBody({ autoTrialEnabled: true }), HttpError, 'reason required');
  assert.throws(() => validateUpdateTrialSettingsBody({ autoTrialEnabled: 'yes', reason: 'x' }), HttpError);
  assert.throws(() => validateUpdateTrialSettingsBody({ autoTrialEnabled: true, unknown: 1, reason: 'x' }), HttpError);
  assert.equal(validateUpdateTrialSettingsBody({ autoTrialPlanId: null, reason: 'clear' }).autoTrialPlanId, null);
  assert.equal(validateUpdateTrialSettingsBody({ autoTrialPlanId: UUID.toUpperCase(), reason: 'x' }).autoTrialPlanId, UUID);
  assert.throws(() => validateUpdateTrialSettingsBody({ autoTrialPlanId: 'nope', reason: 'x' }), HttpError);
});

test('generic platform settings apply the same duration and plan id rules', () => {
  assert.equal(validateUpdateSettingsBody('billing', { settings: { autoTrialDurationDays: 90 }, reason: 'x' }).settings.autoTrialDurationDays, 90);
  for (const value of [0, 91, 2.5, '14']) {
    assert.throws(() => validateUpdateSettingsBody('billing', { settings: { autoTrialDurationDays: value }, reason: 'x' }), HttpError, String(value));
  }
  assert.equal(validateUpdateSettingsBody('billing', { settings: { autoTrialPlanId: '' }, reason: 'x' }).settings.autoTrialPlanId, '');
  assert.throws(() => validateUpdateSettingsBody('billing', { settings: { autoTrialPlanId: 'x' }, reason: 'x' }), HttpError);
});

test('assign and extend bodies validate ids, durations and the audit reason', () => {
  const ok = validateAssignTrialBody({ businessId: UUID, planId: UUID, durationDays: 30, reason: ' Pilot ' });
  assert.deepEqual(ok, { businessId: UUID, planId: UUID, durationDays: 30, billingInterval: 'monthly', reason: 'Pilot' });
  for (const body of [
    { businessId: UUID, planId: UUID, durationDays: 0, reason: 'x' },
    { businessId: UUID, planId: UUID, durationDays: 91, reason: 'x' },
    { businessId: 'bad', planId: UUID, durationDays: 7, reason: 'x' },
    { businessId: UUID, planId: UUID, durationDays: 7, reason: '' },
    { businessId: UUID, planId: UUID, durationDays: 7, reason: 'x', extra: true },
  ]) assert.throws(() => validateAssignTrialBody(body), HttpError);

  assert.deepEqual(validateExtendTrialBody({ extendDays: 90, reason: 'More time' }), { extendDays: 90, reason: 'More time' });
  for (const extendDays of [0, 91, 365, 1.2, '3']) assert.throws(() => validateExtendTrialBody({ extendDays, reason: 'x' }), HttpError);
});

test('trial list query defaults and rejects unknown statuses', () => {
  assert.deepEqual(validateListTrialsQuery({}), { status: undefined, search: undefined, limit: 25, offset: 0 });
  assert.equal(validateListTrialsQuery({ status: 'expired', limit: '5' }).limit, 5);
  assert.throws(() => validateListTrialsQuery({ status: 'bogus' }), HttpError);
  assert.throws(() => validateListTrialsQuery({ limit: '101' }), HttpError);
});
