// Step 12.03: visitor replies for lead/booking actions come from the backend result, never from
// the model's wording. No IDs, no internal codes, never "submitted" or "confirmed".
import assert from 'node:assert/strict';
import { test } from 'node:test';

Object.assign(process.env, {
  NODE_ENV: 'test',
  AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
  DATABASE_URL: 'postgresql://test:example-password@127.0.0.1:5433/onussync',
});

const { buildVisitorActionOutcome, formatSlotTime, OUTCOME_TEXT } = await import('../dist/modules/conversations/visitor-action-outcome.js');

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const BOOKING_ID = '22222222-2222-4222-8222-222222222222';
const slotLookup = async () => ({ startsAt: new Date('2026-12-02T05:30:00Z'), timezone: 'Asia/Kolkata' });
const booking = (status, extra = {}) => ({ toolName: 'request_appointment_booking', status, message: 'server text', ...extra });
const lead = (status, extra = {}) => ({ toolName: 'request_lead_capture', status, message: 'server text', ...extra });

function assertSafe(text) {
  assert.equal(/submitted|\bconfirmed\b(?! yet)/i.test(text.replace('not confirmed yet', '')), false, text);
  assert.equal(text.includes(BOOKING_ID), false);
  assert.equal(/[A-Z]{3,}_[A-Z]/.test(text), false, 'no internal codes');
}

test('no lead or booking proposed: the model answer stands', async () => {
  assert.equal(await buildVisitorActionOutcome(BUSINESS, [], slotLookup), null);
  assert.equal(await buildVisitorActionOutcome(BUSINESS, [{ toolName: 'lookup_availability', status: 'recorded', message: 'x' }], slotLookup), null);
  assert.equal(await buildVisitorActionOutcome(BUSINESS, [{ toolName: 'request_human_handoff', status: 'rejected', code: 'TOOL_NOT_ALLOWED', message: 'x' }], slotLookup), null);
});

test('missing consent: the visitor is asked to review the consent statement; nothing saved', async () => {
  const text = await buildVisitorActionOutcome(BUSINESS, [booking('rejected', { code: 'CONSENT_REQUIRED' })], slotLookup);
  assert.equal(text, OUTCOME_TEXT.consentRequired);
  assertSafe(text);
});

test('any other refusal or failure: "could not pass it on", never "submitted"', async () => {
  for (const item of [booking('rejected', { code: 'SLOT_UNAVAILABLE' }), lead('failed', { code: 'LEAD_EXECUTION_FAILED' }), booking('rejected', { code: 'TOOL_NOT_ALLOWED' })]) {
    const text = await buildVisitorActionOutcome(BUSINESS, [item], slotLookup);
    assert.equal(text, OUTCOME_TEXT.refused);
    assertSafe(text);
  }
  // A refused action wins over a successful one in the same turn.
  assert.equal(await buildVisitorActionOutcome(BUSINESS, [lead('executed', { resourceType: 'lead' }), booking('rejected', { code: 'CONSENT_REQUIRED' })], slotLookup), OUTCOME_TEXT.consentRequired);
});

test('executed booking: pending review with the slot time in the business timezone, not confirmed', async () => {
  const text = await buildVisitorActionOutcome(BUSINESS, [booking('executed', { resourceId: BOOKING_ID, bookingStatus: 'pending_approval' })], slotLookup);
  assert.equal(text, `I have passed your booking request for ${formatSlotTime(new Date('2026-12-02T05:30:00Z'), 'Asia/Kolkata')} on to the team. It is not confirmed yet: a staff member will review it, and you will see the outcome here.`);
  assert.match(text, /Wednesday 2 December.*11:00/);
  assertSafe(text);

  // Replay of the same booking reads the same; a failed time lookup just omits the time.
  assert.equal(await buildVisitorActionOutcome(BUSINESS, [booking('replayed', { resourceId: BOOKING_ID })], slotLookup), text);
  const noTime = await buildVisitorActionOutcome(BUSINESS, [booking('executed', { resourceId: BOOKING_ID })], async () => { throw new Error('db down'); });
  assert.equal(noTime, `${OUTCOME_TEXT.bookingPrefix} ${OUTCOME_TEXT.bookingSuffix}`);
});

test('executed lead (alone or with a booking)', async () => {
  assert.equal(await buildVisitorActionOutcome(BUSINESS, [lead('executed', { resourceType: 'lead', resourceId: 'x' })], slotLookup), OUTCOME_TEXT.lead);
  const both = await buildVisitorActionOutcome(BUSINESS, [lead('executed'), booking('executed', { resourceId: BOOKING_ID })], slotLookup);
  assert.ok(both.startsWith(OUTCOME_TEXT.bookingPrefix) && both.endsWith(OUTCOME_TEXT.lead));
  assertSafe(both);
});

test('an invalid timezone falls back to UTC instead of failing', () => {
  assert.match(formatSlotTime(new Date('2026-12-02T05:30:00Z'), 'Not/AZone'), /05:30 UTC/);
});
