import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  validateCreateBookingRequestInput,
  validateCreateResourceInput,
  validateCreateSlotInput,
} from '../dist/modules/appointments/appointments.validation.js';
import {
  validateCreateLeadInput,
  validateUpdateLeadInput,
} from '../dist/modules/leads/leads.validation.js';

test('validateCreateLeadInput requires explicit consent, contact channel, and rejects extra fields', () => {
  assert.throws(
    () =>
      validateCreateLeadInput(
        {
          contactName: 'Alice',
          contactEmail: 'alice@example.com',
          consentGranted: false,
          consentText: 'Agreed to contact',
        },
        undefined,
      ),
    { code: 'CONSENT_REQUIRED', statusCode: 400 },
  );

  assert.throws(
    () =>
      validateCreateLeadInput(
        {
          contactName: 'Alice',
          consentGranted: true,
          consentText: 'Agreed to contact',
        },
        undefined,
      ),
    { code: 'VALIDATION_ERROR', statusCode: 400 },
  );

  assert.throws(
    () =>
      validateCreateLeadInput(
        {
          contactName: 'Alice',
          contactEmail: 'alice@example.com',
          consentGranted: true,
          consentText: 'Agreed',
          unexpected: true,
        },
        undefined,
      ),
    { code: 'VALIDATION_ERROR', statusCode: 400 },
  );

  const valid = validateCreateLeadInput(
    {
      contactName: '  Alice  ',
      contactEmail: 'ALICE@Example.COM',
      consentGranted: true,
      consentText: '  Agreed to follow-up  ',
    },
    'lead-key-1',
  );
  assert.equal(valid.contactName, 'Alice');
  assert.equal(valid.contactEmail, 'alice@example.com');
  assert.equal(valid.idempotencyKey, 'lead-key-1');
  assert.equal(valid.requestHash.length, 64);

  const upd = validateUpdateLeadInput({ status: 'contacted' });
  assert.equal(upd.status, 'contacted');
});

test('appointment resource, slot, and pending booking validation enforce bounds and consent', () => {
  const res = validateCreateResourceInput({
    name: '  Dr. Rao  ',
    serviceType: '  Consultation  ',
  });
  assert.equal(res.name, 'Dr. Rao');
  assert.equal(res.serviceType, 'Consultation');

  const resourceId = randomUUID();
  assert.throws(
    () =>
      validateCreateSlotInput({
        resourceId,
        startsAt: '2030-01-01T10:00:00Z',
        endsAt: '2030-01-01T10:00:00Z',
      }),
    { code: 'VALIDATION_ERROR', statusCode: 400 },
  );

  const slotId = randomUUID();
  assert.throws(
    () =>
      validateCreateBookingRequestInput(
        {
          slotId,
          customerName: 'Bob',
          customerPhone: '+91-9876543210',
          consentGranted: false,
        },
        undefined,
      ),
    { code: 'CONSENT_REQUIRED', statusCode: 400 },
  );

  const booking = validateCreateBookingRequestInput(
    {
      slotId,
      customerName: 'Bob',
      customerPhone: '+91-9876543210',
      consentGranted: true,
    },
    'book-key-1',
  );
  assert.equal(booking.slotId, slotId);
  assert.equal(booking.idempotencyKey, 'book-key-1');
});

