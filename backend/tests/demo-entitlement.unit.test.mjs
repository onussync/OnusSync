// The demo seed only uses the staff API, so it reports (instead of assigning) whether the demo
// tenant can be served after the free-trial migration.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeDemoEntitlement } from '../demo/tuneonus/seed.mjs';

test('no subscription: warns that a new business is refused service until it has a trial or plan', () => {
  for (const usage of [{ subscription: null }, {}, undefined]) {
    const result = describeDemoEntitlement(usage);
    assert.equal(result.level, 'warning');
    assert.match(result.message, /Super Admin/);
    assert.match(result.message, /unmetered/);
  }
});

test('a subscription that cannot be served is a warning with the fix', () => {
  const result = describeDemoEntitlement({ subscription: { status: 'trialing', serviceable: false, periodEnd: '2026-01-01T00:00:00.000Z' } });
  assert.equal(result.level, 'warning');
  assert.match(result.message, /trialing subscription is not serviceable/);
  assert.match(result.message, /Extend the trial or assign a plan/);
});

test('a running trial is informational and names the end date', () => {
  const result = describeDemoEntitlement({ subscription: { status: 'trialing', serviceable: true, periodEnd: '2026-12-18T00:00:00.000Z' } });
  assert.equal(result.level, 'info');
  assert.match(result.message, /free trial until 2026-12-18/);
});

test('an active subscription is fine', () => {
  assert.deepEqual(describeDemoEntitlement({ subscription: { status: 'active', serviceable: true, periodEnd: 'x' } }), {
    level: 'ok', message: 'active subscription, serviceable',
  });
});
