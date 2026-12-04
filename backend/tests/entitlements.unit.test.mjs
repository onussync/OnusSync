// Mobile 02: pure tenant entitlement decisions (suspension, subscription status, plan limits).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateTenantService,
  exceedsWidgetLimit,
  isSubscriptionServiceable,
} from '../dist/modules/entitlements/entitlements.policy.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const hoursFromNow = (h) => new Date(NOW.getTime() + h * 3_600_000);

function subscription(overrides = {}) {
  return {
    subscriptionId: 'sub-1', status: 'active',
    currentPeriodStart: hoursFromNow(-24), currentPeriodEnd: hoursFromNow(24),
    trialEndsAt: null, gracePeriodEndsAt: null,
    aiRequestLimit: null, aiTokenLimit: null, widgetLimit: null,
    ...overrides,
  };
}

test('suspended tenants are refused before any subscription check', () => {
  const decision = evaluateTenantService({ businessStatus: 'suspended', subscription: subscription() }, NOW);
  assert.equal(decision.allowed, false);
  assert.equal(decision.error.code, 'TENANT_SUSPENDED');
  assert.equal(decision.error.statusCode, 403);
});

test('tenants without any subscription stay unmetered', () => {
  assert.deepEqual(evaluateTenantService({ businessStatus: 'active', subscription: null }, NOW), {
    allowed: true, subscription: null,
  });
});

test('only trialing, active, and past_due subscriptions inside their period are serviceable', () => {
  for (const status of ['trialing', 'active', 'past_due']) {
    const trialEndsAt = status === 'trialing' ? hoursFromNow(1) : null;
    assert.equal(isSubscriptionServiceable(subscription({ status, trialEndsAt }), NOW), true, status);
  }
  for (const status of ['suspended', 'cancelled', 'expired', 'unknown']) {
    assert.equal(isSubscriptionServiceable(subscription({ status }), NOW), false, status);
  }
  const lapsed = subscription({ currentPeriodEnd: hoursFromNow(-1) });
  assert.equal(isSubscriptionServiceable(lapsed, NOW), false);
  assert.equal(isSubscriptionServiceable({ ...lapsed, gracePeriodEndsAt: hoursFromNow(2) }, NOW), true);
  assert.equal(isSubscriptionServiceable({ ...lapsed, gracePeriodEndsAt: hoursFromNow(-0.5) }, NOW), false);
  // The period boundary is exclusive.
  assert.equal(isSubscriptionServiceable(subscription({ currentPeriodEnd: NOW }), NOW), false);
  // The start boundary is inclusive; a future period is not serviceable yet.
  assert.equal(isSubscriptionServiceable(subscription({ currentPeriodStart: NOW }), NOW), true);
  assert.equal(isSubscriptionServiceable(subscription({ currentPeriodStart: hoursFromNow(1) }), NOW), false);
});

test('a trial without a valid end date is not serviceable', () => {
  assert.equal(isSubscriptionServiceable(subscription({ status: 'trialing', trialEndsAt: null }), NOW), false);
  assert.equal(isSubscriptionServiceable(subscription({ status: 'trialing', trialEndsAt: hoursFromNow(-1) }), NOW), false);
  assert.equal(isSubscriptionServiceable(subscription({ status: 'trialing', trialEndsAt: hoursFromNow(1) }), NOW), true);
});

test('inactive subscriptions map to SUBSCRIPTION_INACTIVE', () => {
  const decision = evaluateTenantService({ businessStatus: 'active', subscription: subscription({ status: 'cancelled' }) }, NOW);
  assert.equal(decision.allowed, false);
  assert.equal(decision.error.code, 'SUBSCRIPTION_INACTIVE');
});

test('widget limit: null is unlimited; the count may not reach the limit', () => {
  assert.equal(exceedsWidgetLimit(null, 500), false);
  assert.equal(exceedsWidgetLimit(2, 1), false);
  assert.equal(exceedsWidgetLimit(2, 2), true);
  assert.equal(exceedsWidgetLimit(0, 0), true);
});

test('a business that requires a subscription is refused without one (fail-closed)', () => {
  const required = { businessStatus: 'active', subscriptionRequired: true, subscription: null };
  const decision = evaluateTenantService(required, NOW);
  assert.equal(decision.allowed, false);
  assert.equal(decision.error.code, 'SUBSCRIPTION_INACTIVE');
  assert.equal(decision.error.statusCode, 403);
});

test('a legacy business without a subscription stays unmetered, but suspension still wins', () => {
  const legacy = { businessStatus: 'active', subscriptionRequired: false, subscription: null };
  assert.deepEqual(evaluateTenantService(legacy, NOW), { allowed: true, subscription: null });
  const suspended = evaluateTenantService({ ...legacy, subscriptionRequired: true, businessStatus: 'suspended' }, NOW);
  assert.equal(suspended.error.code, 'TENANT_SUSPENDED');
});

test('a required business with a trial is served until the trial ends, then refused', () => {
  const trial = (endsInHours) => ({
    businessStatus: 'active',
    subscriptionRequired: true,
    subscription: subscription({ status: 'trialing', trialEndsAt: hoursFromNow(endsInHours), currentPeriodEnd: hoursFromNow(endsInHours) }),
  });
  assert.equal(evaluateTenantService(trial(24), NOW).allowed, true);
  assert.equal(evaluateTenantService(trial(-1), NOW).allowed, false);
});
