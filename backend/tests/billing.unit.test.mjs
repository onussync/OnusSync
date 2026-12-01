import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  validateChangePlanBody,
  validateCreatePlanBody,
  validateCreateSubscriptionBody,
  validateExtendSubscriptionBody,
  validateListInvoicesQuery,
  validateListPaymentsQuery,
  validateListPlansQuery,
  validateListSubscriptionsQuery,
  validateUpdatePlanBody,
} from '../dist/modules/platform-admin/billing.validation.js';
import { HttpError } from '../dist/utils/http-error.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

test('validateCreatePlanBody and validateUpdatePlanBody enforce price, currency, and limits', () => {
  const plan = validateCreatePlanBody({
    name: '  Starter  ',
    monthlyPriceCents: 2900,
    yearlyPriceCents: 29000,
    currency: 'usd',
    aiRequestLimit: 5000,
    widgetLimit: 3,
    reason: 'Initial launch tier',
  });
  assert.equal(plan.name, 'Starter');
  assert.equal(plan.currency, 'USD');
  assert.equal(plan.monthlyPriceCents, 2900);
  assert.equal(plan.aiRequestLimit, 5000);

  assert.throws(
    () =>
      validateCreatePlanBody({
        name: 'Bad',
        monthlyPriceCents: -1,
        yearlyPriceCents: 0,
      }),
    HttpError,
  );
  assert.throws(
    () =>
      validateCreatePlanBody({
        name: 'Bad',
        monthlyPriceCents: 100,
        yearlyPriceCents: 1000,
        currency: 'US',
      }),
    HttpError,
  );
  assert.throws(
    () => validateUpdatePlanBody({ monthlyPriceCents: 1500, reason: '   ' }),
    HttpError,
  );
});

test('validateListPlansQuery and validateListSubscriptionsQuery validate filters and date ranges', () => {
  assert.deepEqual(validateListPlansQuery({ isActive: 'true', search: '  Pro ', limit: '10' }), {
    isActive: true,
    search: 'Pro',
    limit: 10,
    offset: 0,
  });

  const subs = validateListSubscriptionsQuery({
    status: 'active',
    planId: UUID_A,
    businessId: UUID_B,
    from: '2026-11-01',
    to: '2026-11-30',
  });
  assert.equal(subs.status, 'active');
  assert.equal(subs.planId, UUID_A);
  assert.equal(subs.businessId, UUID_B);
  assert.equal(subs.from?.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(subs.to?.toISOString(), '2026-11-30T23:59:59.999Z');

  assert.throws(
    () => validateListSubscriptionsQuery({ from: '2026-12-05', to: '2026-12-01' }),
    HttpError,
  );
  assert.throws(() => validateListSubscriptionsQuery({ status: 'unknown' }), HttpError);
});

test('validateCreateSubscriptionBody, validateChangePlanBody, and validateExtendSubscriptionBody validate inputs', () => {
  const created = validateCreateSubscriptionBody({
    businessId: UUID_A,
    planId: UUID_B,
    billingInterval: 'yearly',
    trialDays: 14,
    reason: 'Pilot onboarding',
  });
  assert.equal(created.trialDays, 14);
  assert.equal(created.billingInterval, 'yearly');

  assert.throws(
    () =>
      validateCreateSubscriptionBody({
        businessId: 'bad',
        planId: UUID_B,
        reason: 'Test',
      }),
    HttpError,
  );

  const changed = validateChangePlanBody({
    planId: UUID_B,
    billingInterval: 'monthly',
    reason: 'Downgrade requested',
  });
  assert.equal(changed.planId, UUID_B);

  assert.deepEqual(validateExtendSubscriptionBody({ extendDays: 30, reason: 'Grace extension' }), {
    extendDays: 30,
    reason: 'Grace extension',
  });
  assert.throws(() => validateExtendSubscriptionBody({ extendDays: 0, reason: 'Bad' }), HttpError);
  assert.throws(() => validateExtendSubscriptionBody({ extendDays: 400, reason: 'Bad' }), HttpError);
});

test('validateListPaymentsQuery and validateListInvoicesQuery validate statuses and dates', () => {
  const payments = validateListPaymentsQuery({ status: 'succeeded', businessId: UUID_A });
  assert.equal(payments.status, 'succeeded');
  assert.equal(payments.businessId, UUID_A);
  assert.throws(() => validateListPaymentsQuery({ status: 'charged' }), HttpError);

  const invoices = validateListInvoicesQuery({ status: 'open', limit: '50' });
  assert.equal(invoices.status, 'open');
  assert.equal(invoices.limit, 50);
  assert.throws(() => validateListInvoicesQuery({ status: 'overdue' }), HttpError);
});

