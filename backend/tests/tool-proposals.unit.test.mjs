import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { validateCreateTurnInput } from '../dist/modules/conversations/conversations.validation.js';
import { executeToolProposals } from '../dist/modules/conversations/tool-proposal-executor.js';

test('validateCreateTurnInput validates optional trusted consent payload strictly', () => {
  const withConsent = validateCreateTurnInput(
    {
      content: 'Please book the 10:00 slot',
      consent: {
        granted: true,
        consentText: 'I agree to submit my contact details.',
        scope: ['appointment_booking'],
      },
    },
    undefined,
  );
  assert.equal(withConsent.consent?.granted, true);
  assert.deepEqual(withConsent.consent?.scope, ['appointment_booking']);

  assert.throws(
    () =>
      validateCreateTurnInput(
        {
          content: 'Book slot',
          consent: { granted: true, scope: ['confirm_booking'] },
        },
        undefined,
      ),
    { code: 'VALIDATION_ERROR', statusCode: 400 },
  );
});

test('executeToolProposals rejects unapproved tools, malformed args, and LLM-only consent', async () => {
  const baseParams = {
    businessId: randomUUID(),
    locationId: null,
    conversationId: randomUUID(),
    userId: randomUUID(),
    allowedTools: ['request_lead_capture', 'request_human_handoff'],
    turnIdempotencyKey: 'turn-key-1',
    aiRequestId: 'req-12345678',
  };

  const results = await executeToolProposals({
    ...baseParams,
    consent: undefined, // Missing trusted backend consent!
    proposals: [
      {
        toolName: 'request_appointment_booking', // Not in allowedTools
        argumentsJson: JSON.stringify({
          slot_id: randomUUID(),
          customer_name: 'Alice',
          customer_email: 'alice@example.com',
          consent_granted: true,
        }),
      },
      {
        toolName: 'request_lead_capture', // Extra injected businessId
        argumentsJson: JSON.stringify({
          businessId: randomUUID(),
          contact_name: 'Alice',
          contact_email: 'alice@example.com',
          consent_granted: true,
          consent_text: 'LLM says yes',
        }),
      },
      {
        toolName: 'request_lead_capture', // LLM claims consent_granted: true, but backend consent is absent
        argumentsJson: JSON.stringify({
          contact_name: 'Alice',
          contact_email: 'alice@example.com',
          consent_granted: true,
          consent_text: 'LLM says yes',
        }),
      },
      {
        toolName: 'request_human_handoff',
        argumentsJson: JSON.stringify({ reason: 'Customer requested human manager.' }),
      },
    ],
  });

  assert.equal(results.length, 4);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[0].code, 'TOOL_NOT_ALLOWED');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[1].code, 'INVALID_TOOL_ARGUMENTS');
  assert.equal(results[2].status, 'rejected');
  assert.equal(results[2].code, 'CONSENT_REQUIRED');
  assert.equal(results[3].toolName, 'request_human_handoff');
  assert.ok(results[3].status === 'rejected' || results[3].status === 'failed');
});

