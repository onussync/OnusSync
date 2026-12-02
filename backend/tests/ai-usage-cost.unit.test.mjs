// Mobile 09: server-side cost computation is pure arithmetic over configured prices.
import assert from 'node:assert/strict';
import test from 'node:test';

Object.assign(process.env, {
  DATABASE_URL: 'postgresql://sentinel:sentinel@127.0.0.1:9/never_used',
  AI_INPUT_COST_MICROS_PER_MILLION_TOKENS: '150000',
  AI_OUTPUT_COST_MICROS_PER_MILLION_TOKENS: '600000',
});

const { computeAiCostMicros } = await import('../dist/modules/entitlements/entitlements.repository.js');

test('cost is computed from configured prices and rounds up to whole micro-USD', () => {
  assert.equal(computeAiCostMicros(1_000_000, 1_000_000), 750_000);
  assert.equal(computeAiCostMicros(1, 0), 1, 'a fraction of a micro-dollar rounds up');
  assert.equal(computeAiCostMicros(0, 0), 0);
});

test('invalid token counts never produce negative or NaN costs', () => {
  for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(computeAiCostMicros(bad, bad), 0);
  }
});
