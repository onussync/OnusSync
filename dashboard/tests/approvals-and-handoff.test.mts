import assert from 'node:assert/strict';
import test from 'node:test';
import { ApprovalsApi, formatApprovalError } from '../src/features/approvals/api.ts';
import { ConversationApi, formatConversationError } from '../src/features/conversations/api.ts';
import { OperationsApi } from '../src/features/operations/api.ts';
import { ApiClientError } from '../src/services/api/client.ts';

const ownerMembership = {
  businessId: 'biz-1',
  businessName: 'Biz One',
  role: 'owner' as const,
};

function mockFetchSequence(
  handler: (url: string, init?: RequestInit) => Promise<{ status: number; body: unknown }>,
) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await handler(String(input), init);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function makeApproval(overrides: Record<string, unknown> = {}) {
  return {
    id: 'app-1',
    businessId: 'biz-1',
    locationId: 'loc-1',
    conversationId: 'conv-1',
    actionType: 'confirm_booking',
    targetResourceType: 'booking_request',
    targetResourceId: 'book-1',
    actionVersion: 1,
    argumentHash: 'a'.repeat(64),
    status: 'pending',
    expiresAt: '2030-01-01T12:00:00.000Z',
    requestedByUserId: 'user-1',
    decidedByUserId: null,
    decidedAt: null,
    decisionReason: null,
    threadId: 'tenant:biz-1:conv:conv-1',
    workflowRunId: 'run-1',
    interruptId: 'int-1',
    resumeStatus: 'pending',
    resumedMessageId: null,
    createdAt: '2030-01-01T10:00:00.000Z',
    updatedAt: '2030-01-01T10:00:00.000Z',
    ...overrides,
  };
}

test('ApprovalsApi lists, inspects, approves, rejects, retries resume, and rejects cross-tenant payloads', async () => {
  const calls: Array<{ url: string; method?: string; headers?: HeadersInit }> = [];
  const restore = mockFetchSequence(async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers });
    if (url.includes('/approvals?status=pending&locationId=loc-1')) {
      return { status: 200, body: { approvals: [makeApproval()], total: 1 } };
    }
    if (url.endsWith('/approvals/app-1')) {
      return {
        status: 200,
        body: {
          approval: makeApproval(),
          auditEvents: [
            {
              id: 'ev-1',
              businessId: 'biz-1',
              approvalId: 'app-1',
              eventType: 'created',
              actorUserId: 'user-1',
              previousStatus: null,
              newStatus: 'pending',
              metadata: {},
              createdAt: '2030-01-01T10:00:00.000Z',
            },
          ],
        },
      };
    }
    if (url.endsWith('/approvals/app-1/approve')) {
      return {
        status: 200,
        body: {
          approval: makeApproval({ status: 'approved', resumeStatus: 'completed' }),
          bookingId: 'book-1',
          bookingStatus: 'confirmed',
          replayed: false,
          resumeSucceeded: true,
        },
      };
    }
    if (url.endsWith('/approvals/app-1/reject')) {
      return {
        status: 200,
        body: {
          approval: makeApproval({ status: 'rejected', resumeStatus: 'completed' }),
          bookingId: 'book-1',
          bookingStatus: 'denied',
          resumeSucceeded: true,
        },
      };
    }
    if (url.endsWith('/approvals/app-1/resume')) {
      return {
        status: 200,
        body: {
          approval: makeApproval({ status: 'approved', resumeStatus: 'completed' }),
          resumedMessageId: 'msg-9',
          resumeSucceeded: true,
        },
      };
    }
    if (url.includes('/approvals?status=expired')) {
      return { status: 200, body: { approvals: [makeApproval({ businessId: 'foreign-biz' })], total: 1 } };
    }
    return { status: 404, body: {} };
  });

  try {
    const api = new ApprovalsApi(ownerMembership, new AbortController().signal);
    const list = await api.listApprovals({ status: 'pending', locationId: 'loc-1' });
    assert.equal(list.total, 1);
    assert.equal(list.approvals[0].id, 'app-1');

    const detail = await api.getApprovalDetail('app-1');
    assert.equal(detail.auditEvents.length, 1);

    const approved = await api.approveBooking('app-1', 'Verified slot', 'idem-approve-1');
    assert.equal(approved.bookingStatus, 'confirmed');
    assert.equal(approved.resumeSucceeded, true);

    const rejected = await api.rejectBooking('app-1', 'No staff');
    assert.equal(rejected.bookingStatus, 'denied');

    const resumed = await api.retryResume('app-1');
    assert.equal(resumed.resumedMessageId, 'msg-9');

    await assert.rejects(
      api.listApprovals({ status: 'expired' }),
      (err: unknown) => err instanceof ApiClientError && err.code === 'INVALID_APPROVALS_RESPONSE',
    );
  } finally {
    restore();
  }
});

test('formatApprovalError and formatConversationError surface clear 403/404/409 messages', () => {
  assert.match(
    formatApprovalError(new ApiClientError({ status: 409, code: 'APPROVAL_EXPIRED', message: 'raw' })),
    /expired/,
  );
  assert.match(
    // Step 11.03: the backend code is SLOT_CAPACITY_EXCEEDED (approvals.repository.ts); the
    // earlier SLOT_CAPACITY_EXHAUSTED mapping never matched a real response.
    formatApprovalError(new ApiClientError({ status: 409, code: 'SLOT_CAPACITY_EXCEEDED', message: 'raw' })),
    /capacity is full/,
  );
  assert.match(
    formatApprovalError(new ApiClientError({ status: 403, code: 'FORBIDDEN', message: 'raw' })),
    /permission/,
  );
  assert.match(
    formatConversationError(new ApiClientError({ status: 409, code: 'CONVERSATION_NOT_ACTIVE', message: 'raw' })),
    /human handoff or closed/,
  );
  assert.match(
    formatConversationError(new ApiClientError({ status: 404, code: 'NOT_FOUND', message: 'raw' })),
    /not found/,
  );
});

test('OperationsApi handles slot confirmedCount and booking cancellation', async () => {
  const restore = mockFetchSequence(async (url, init) => {
    if (url.endsWith('/appointments/slots')) {
      return {
        status: 200,
        body: {
          businessId: 'biz-1',
          slots: [
            {
              id: 'slot-1',
              businessId: 'biz-1',
              locationId: 'loc-1',
              resourceId: 'res-1',
              startsAt: '2030-01-01T10:00:00.000Z',
              endsAt: '2030-01-01T10:30:00.000Z',
              capacity: 2,
              confirmedCount: 1,
              status: 'available',
              createdAt: '2030-01-01T09:00:00.000Z',
              updatedAt: '2030-01-01T09:00:00.000Z',
            },
          ],
        },
      };
    }
    if (url.endsWith('/appointments/bookings/book-1/cancel') && init?.method === 'POST') {
      return {
        status: 200,
        body: {
          businessId: 'biz-1',
          bookingRequest: {
            id: 'book-1',
            businessId: 'biz-1',
            locationId: 'loc-1',
            resourceId: 'res-1',
            slotId: 'slot-1',
            leadId: null,
            conversationId: null,
            customerName: 'Jane',
            customerEmail: 'jane@example.com',
            customerPhone: null,
            notes: null,
            consentGranted: true,
            status: 'cancelled',
            createdAt: '2030-01-01T09:00:00.000Z',
            updatedAt: '2030-01-01T09:05:00.000Z',
          },
        },
      };
    }
    return { status: 404, body: {} };
  });

  try {
    const api = new OperationsApi(ownerMembership, new AbortController().signal);
    const slots = await api.listSlots();
    assert.equal(slots[0].confirmedCount, 1);
    assert.equal(slots[0].capacity - slots[0].confirmedCount, 1);

    const cancelled = await api.cancelBooking('book-1');
    assert.equal(cancelled.status, 'cancelled');
  } finally {
    restore();
  }
});

test('ConversationApi supports handoff accept, operator message, and return-to-ai', async () => {
  const baseConv = {
    id: 'conv-1',
    businessId: 'biz-1',
    locationId: 'loc-1',
    assistantId: 'asst-1',
    assistantVersionId: 'ver-1',
    channel: 'playground',
    status: 'pending_human',
    assignedOperatorUserId: null,
    handoffReason: 'Customer requested human',
    messageCount: 2,
    createdAt: '2030-01-01T10:00:00.000Z',
    updatedAt: '2030-01-01T10:00:00.000Z',
  };

  const restore = mockFetchSequence(async (url) => {
    if (url.endsWith('/handoff/accept')) {
      return {
        status: 200,
        body: {
          businessId: 'biz-1',
          conversation: { ...baseConv, status: 'human_active', assignedOperatorUserId: 'user-1' },
          handoff: { id: 'h-1', status: 'accepted' },
        },
      };
    }
    if (url.endsWith('/operator-messages')) {
      return {
        status: 201,
        body: {
          businessId: 'biz-1',
          conversationId: 'conv-1',
          message: {
            id: 'msg-op-1',
            businessId: 'biz-1',
            conversationId: 'conv-1',
            sequenceNumber: 3,
            role: 'operator',
            content: 'Hello from operator',
            metadata: {},
            createdAt: '2030-01-01T10:02:00.000Z',
          },
          idempotentReplay: false,
        },
      };
    }
    if (url.endsWith('/handoff/return-to-ai')) {
      return {
        status: 200,
        body: {
          businessId: 'biz-1',
          conversation: { ...baseConv, status: 'active', assignedOperatorUserId: null, handoffReason: null },
        },
      };
    }
    return { status: 404, body: {} };
  });

  try {
    const api = new ConversationApi(ownerMembership, new AbortController().signal);
    const accepted = await api.acceptHandoff('conv-1');
    assert.equal(accepted.conversation.status, 'human_active');
    assert.equal(accepted.conversation.assignedOperatorUserId, 'user-1');

    const opMsg = await api.sendOperatorMessage('conv-1', 'Hello from operator', 'op-key-1');
    assert.equal(opMsg.message.role, 'operator');

    const returned = await api.returnToAi('conv-1');
    assert.equal(returned.status, 'active');
    assert.equal(returned.assignedOperatorUserId, null);
  } finally {
    restore();
  }
});

