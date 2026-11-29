import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationApi } from '../src/features/conversations/api.ts';
import { OperationsApi } from '../src/features/operations/api.ts';
import {
  validateBookingDraft,
  validateLeadDraft,
  validateSlotDraft,
} from '../src/features/operations/validation.ts';

test('operations validation requires explicit consent and valid windows', () => {
  assert.match(
    validateLeadDraft({
      contactName: 'Priya',
      contactEmail: 'priya@example.com',
      contactPhone: '',
      consentGranted: false,
      consentText: 'Agreed',
    }) ?? '',
    /Explicit customer consent/,
  );

  assert.equal(
    validateLeadDraft({
      contactName: 'Priya',
      contactEmail: 'priya@example.com',
      contactPhone: '',
      consentGranted: true,
      consentText: 'Agreed',
    }),
    null,
  );

  assert.match(
    validateSlotDraft({
      resourceId: 'res-1',
      startsAt: '2030-01-01T10:00:00Z',
      endsAt: '2030-01-01T09:00:00Z',
      capacity: 1,
    }) ?? '',
    /after start time/,
  );

  assert.match(
    validateBookingDraft({
      slotId: 'slot-1',
      customerName: 'Bob',
      customerEmail: 'bob@example.com',
      customerPhone: '',
      consentGranted: false,
    }) ?? '',
    /Explicit customer consent/,
  );
});

test('OperationsApi enforces owner-only resource/slot mutations and tenant isolation', async () => {
  const operatorMembership = {
    businessId: 'biz-1',
    businessName: 'Biz 1',
    role: 'operator' as const,
  };
  const api = new OperationsApi(operatorMembership, new AbortController().signal);

  await assert.rejects(
    api.createResource({ name: 'Desk', serviceType: 'Tour' }),
    { code: 'INSUFFICIENT_PERMISSIONS' },
  );
  await assert.rejects(
    api.createSlot({
      resourceId: 'res-1',
      startsAt: '2030-01-01T10:00:00Z',
      endsAt: '2030-01-01T10:30:00Z',
      capacity: 1,
    }),
    { code: 'INSUFFICIENT_PERMISSIONS' },
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ businessId: 'biz-foreign', leads: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  try {
    await assert.rejects(api.listLeads(), { code: 'INVALID_OPERATIONS_RESPONSE' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ConversationApi.turn sends optional consent payload and preserves toolExecutions', async () => {
  const membership = {
    businessId: 'biz-1',
    businessName: 'Biz 1',
    role: 'owner' as const,
  };
  const api = new ConversationApi(membership, new AbortController().signal);
  let capturedBody: Record<string, unknown> | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}'));
    return new Response(
      JSON.stringify({
        businessId: 'biz-1',
        conversationId: 'conv-1',
        assistantVersionId: 'ver-1',
        idempotentReplay: false,
        userMessage: {
          id: 'm1',
          businessId: 'biz-1',
          conversationId: 'conv-1',
          sequenceNumber: 1,
          role: 'user',
          content: 'Book tour',
          createdAt: '2026-11-29T00:00:00Z',
          metadata: {},
        },
        assistantMessage: {
          id: 'm2',
          businessId: 'biz-1',
          conversationId: 'conv-1',
          sequenceNumber: 2,
          role: 'assistant',
          content: 'Pending request created.',
          createdAt: '2026-11-29T00:00:01Z',
          metadata: { grounded: true, aiStatus: 'completed' },
        },
        ai: {
          mode: 'gemini',
          model: 'gemini-3.5-flash-lite',
          promptVersion: 'tools-v1',
          grounded: true,
          status: 'completed',
          requestId: 'req-12345678',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, latencyMs: 100 },
        },
        toolExecutions: [
          {
            toolName: 'request_appointment_booking',
            status: 'executed',
            message: 'Pending booking request created (awaiting approval).',
            resourceType: 'booking_request',
            resourceId: 'book-1',
            bookingStatus: 'pending_approval',
          },
        ],
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const turn = await api.turn('conv-1', 'Book tour', 'key-1', {
      granted: true,
      consentText: 'User consented.',
      scope: ['appointment_booking'],
    });
    assert.equal((capturedBody?.consent as { granted?: boolean })?.granted, true);
    assert.equal(turn.toolExecutions.length, 1);
    assert.equal(turn.toolExecutions[0].bookingStatus, 'pending_approval');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

