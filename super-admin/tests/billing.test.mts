import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setCsrfToken } from '../src/services/api-client.ts';
import {
  activatePlatformBillingPlan,
  cancelPlatformSubscription,
  changePlatformSubscriptionPlan,
  createPlatformBillingPlan,
  createPlatformBillingSubscription,
  deactivatePlatformBillingPlan,
  extendPlatformSubscription,
  fetchPlatformBillingInvoices,
  fetchPlatformBillingOverview,
  fetchPlatformBillingPayments,
  fetchPlatformBillingPlans,
  fetchPlatformBillingSubscriptions,
  reactivatePlatformSubscription,
  suspendPlatformSubscription,
  updatePlatformBillingPlan,
} from '../src/services/platform-api.ts';
import { formatCurrencyCents } from '../src/utils/validation.ts';

function readFeatureFile(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api billing endpoints target /api/v1/platform/billing/* and send CSRF on mutations', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null }> = [];
  setCsrfToken('csrf-billing-token');

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      csrf: headers.get('x-csrf-token'),
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const planId = '11111111-1111-4111-8111-111111111111';
    const subId = '22222222-2222-4222-8222-222222222222';
    const bizId = '33333333-3333-4333-8333-333333333333';

    await fetchPlatformBillingOverview();
    await fetchPlatformBillingPlans({ isActive: true });
    await createPlatformBillingPlan({
      name: 'Starter',
      monthlyPriceCents: 2900,
      yearlyPriceCents: 29000,
      currency: 'USD',
      defaultBillingInterval: 'monthly',
      reason: 'Launch',
    });
    await updatePlatformBillingPlan(planId, { monthlyPriceCents: 3500, reason: 'Update' });
    await activatePlatformBillingPlan(planId, 'Enable');
    await deactivatePlatformBillingPlan(planId, 'Retire');
    await fetchPlatformBillingSubscriptions({ status: 'active' });
    await createPlatformBillingSubscription({
      businessId: bizId,
      planId,
      billingInterval: 'monthly',
      trialDays: 14,
      reason: 'Pilot',
    });
    await changePlatformSubscriptionPlan(subId, {
      planId,
      billingInterval: 'yearly',
      reason: 'Upgrade',
    });
    await extendPlatformSubscription(subId, { extendDays: 30, reason: 'Extension' });
    await cancelPlatformSubscription(subId, 'Cancel');
    await reactivatePlatformSubscription(subId, 'Reactivate');
    await suspendPlatformSubscription(subId, 'Suspend');
    await fetchPlatformBillingPayments({ status: 'succeeded' });
    await fetchPlatformBillingInvoices({ status: 'open' });

    assert.equal(calls.length, 15);
    assert.equal(calls[0]!.url, '/api/v1/platform/billing/overview');
    assert.equal(calls[0]!.method, 'GET');
    for (const call of calls) {
      if (call.method !== 'GET') {
        assert.equal(call.csrf, 'csrf-billing-token');
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('Billing UI preserves gateway-not-configured notice, async guards, and Escape handling', () => {
  const billingView = readFeatureFile('../src/features/billing/BillingView.tsx');
  const planModal = readFeatureFile('../src/features/billing/BillingPlanModal.tsx');
  const actionModal = readFeatureFile('../src/features/billing/BillingActionModal.tsx');

  assert.match(billingView, /seqRef/);
  assert.match(billingView, /isAbortError/);
  assert.match(billingView, /Payment Gateway Not Configured/);
  assert.match(planModal, /event\.key === 'Escape'/);
  assert.match(actionModal, /event\.key === 'Escape'/);
  assert.equal(formatCurrencyCents(2900, 'USD'), '29.00 USD');
});

