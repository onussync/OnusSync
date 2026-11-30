import assert from 'node:assert/strict';
import { test } from 'node:test';

const { validateAnalyticsQuery } = await import('../dist/modules/analytics/analytics.validation.js');

const NOW = new Date('2026-11-30T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function expectError(query, code, pattern) {
  assert.throws(
    () => validateAnalyticsQuery(query, NOW),
    (error) => error.statusCode === 400 && error.code === code && pattern.test(error.message),
  );
}

test('analytics query defaults to the last 30 days with playground excluded', () => {
  const result = validateAnalyticsQuery({}, NOW);
  assert.equal(result.to.toISOString(), NOW.toISOString());
  assert.equal(result.from.getTime(), NOW.getTime() - 30 * DAY_MS);
  assert.equal(result.includePlayground, false);
});

test('date-only bounds are UTC days and a date-only "to" includes that whole day', () => {
  const result = validateAnalyticsQuery({ from: '2026-10-01', to: '2026-10-31' }, NOW);
  assert.equal(result.from.toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(result.to.toISOString(), '2026-11-01T00:00:00.000Z');
});

test('date-time bounds honour explicit offsets and stay exclusive at "to"', () => {
  const result = validateAnalyticsQuery(
    { from: '2026-11-01T10:00:00+05:30', to: '2026-11-02T00:00:00Z', includePlayground: 'true' },
    NOW,
  );
  assert.equal(result.from.toISOString(), '2026-11-01T04:30:00.000Z');
  assert.equal(result.to.toISOString(), '2026-11-02T00:00:00.000Z');
  assert.equal(result.includePlayground, true);
});

test('a missing "from" defaults to 30 days before an explicit "to"', () => {
  const result = validateAnalyticsQuery({ to: '2026-06-30' }, NOW);
  assert.equal(result.to.toISOString(), '2026-07-01T00:00:00.000Z');
  assert.equal(result.from.toISOString(), '2026-06-01T00:00:00.000Z');
});

test('invalid and ambiguous dates are rejected', () => {
  const formatError = /YYYY-MM-DD|ISO 8601/;
  expectError({ from: '2026-02-30' }, 'VALIDATION_ERROR', /valid calendar date/);
  expectError({ from: '2026-13-01' }, 'VALIDATION_ERROR', /valid calendar date/);
  expectError({ from: '2026-11-01T25:00:00Z' }, 'VALIDATION_ERROR', /valid date-time/);
  expectError({ from: '2026-11-01T10:00:00' }, 'VALIDATION_ERROR', formatError);
  expectError({ from: 'yesterday' }, 'VALIDATION_ERROR', formatError);
  expectError({ from: '1700000000000' }, 'VALIDATION_ERROR', formatError);
});

test('reversed, empty, and oversized ranges are rejected', () => {
  expectError({ from: '2026-11-02', to: '2026-11-01' }, 'INVALID_DATE_RANGE', /earlier/);
  expectError(
    { from: '2026-11-01T00:00:00Z', to: '2026-11-01T00:00:00Z' },
    'INVALID_DATE_RANGE',
    /earlier/,
  );
  expectError({ from: '2025-01-01', to: '2026-11-01' }, 'INVALID_DATE_RANGE', /366 days/);
  assert.doesNotThrow(() => validateAnalyticsQuery({ from: '2025-11-30', to: '2026-11-30' }, NOW));
});

test('unknown, repeated, and malformed parameters are rejected', () => {
  expectError({ businessId: 'x' }, 'VALIDATION_ERROR', /Unexpected query parameter "businessId"/);
  expectError({ from: ['2026-10-01', '2026-10-02'] }, 'VALIDATION_ERROR', /provided once/);
  expectError({ includePlayground: '1' }, 'VALIDATION_ERROR', /"true" or "false"/);
  expectError({ includePlayground: 'yes' }, 'VALIDATION_ERROR', /"true" or "false"/);
});
