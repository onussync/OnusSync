import assert from 'node:assert/strict';
import test from 'node:test';
import type { UserMembershipSummary } from '../src/features/auth/types.ts';
import { BILLING_PREVIEW, canManageBilling, formatBillingDate, formatBillingPrice, planPrice } from '../src/features/billing/preview.ts';

const owner: UserMembershipSummary = { membershipId: 'owner-1', businessId: 'business-1', businessName: 'Northstar', role: 'owner' };
const operator: UserMembershipSummary = { ...owner, membershipId: 'operator-1', role: 'operator' };

test('billing management is restricted to the business owner role', () => {
  assert.equal(canManageBilling(owner.role), true);
  assert.equal(canManageBilling(operator.role), false);
  assert.equal(canManageBilling(null), false);
  assert.equal(canManageBilling(undefined), false);
});

test('plan price follows the selected monthly or yearly billing interval', () => {
  const growth = BILLING_PREVIEW.plans.find((plan) => plan.id === 'growth');
  assert.ok(growth);
  assert.equal(planPrice(growth, 'monthly'), 7900);
  assert.equal(planPrice(growth, 'yearly'), 79000);
  assert.equal(formatBillingPrice(7900, 'USD', 'monthly'), '$79 / month');
  assert.equal(formatBillingPrice(79000, 'USD', 'yearly'), '$790 / year');
});

test('billing dates handle null and invalid values safely', () => {
  assert.equal(formatBillingDate(null), 'Not scheduled');
  assert.equal(formatBillingDate('invalid'), 'Date unavailable');
  const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date('2026-11-01T00:00:00.000Z'),
  );
  assert.equal(formatBillingDate('2026-11-01T00:00:00.000Z'), expected);
});

test('visual preview models one subscription and a shared widget and Android allowance', () => {
  assert.equal(BILLING_PREVIEW.subscription.businessId, 'preview-business');
  assert.deepEqual(BILLING_PREVIEW.sharedUsage.sources, ['Website widget', 'Android app']);
  assert.ok(BILLING_PREVIEW.payments.every((payment) => payment.id.startsWith('preview-')));
  assert.ok(BILLING_PREVIEW.invoices.every((invoice) => !invoice.downloadAvailable));
});
