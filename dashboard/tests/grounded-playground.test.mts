// Step 11.03: grounded playground metadata, AI pause rules, and approval status presentation.
import assert from 'node:assert/strict';
import test from 'node:test';
import { describeApprovalStatus } from '../src/features/approvals/status.ts';
import {
  aiAvailability,
  classifyAssistantResponse,
  describeTurnFailure,
  parseCitations,
  selectableStatuses,
  traceReference,
} from '../src/features/conversations/responseDetails.ts';
import { ApiClientError } from '../src/services/api/client.ts';

const cite = (n: number, extra: Record<string, unknown> = {}) => ({
  sourceId: `doc-${n}`, chunkId: `chunk-${n}-aaaaaaaa`, title: `Policy ${n}`, ...extra,
});

test('parseCitations keeps only allowlisted fields, dedupes chunks, and counts unreadable entries', () => {
  const raw = JSON.stringify([
    cite(1, { text: 'PRIVATE SOURCE TEXT', businessId: 'other-tenant' }),
    cite(1),
    cite(2, { title: '  Multi\n line   title ' }),
    { sourceId: 'doc-3', chunkId: 'bad chunk id with spaces', title: 'Broken' },
    { sourceId: 'doc-4', title: 'Missing chunk' },
    'not-an-object',
  ]);
  const parsed = parseCitations(raw);
  assert.equal(parsed.malformed, false);
  assert.deepEqual(parsed.citations, [
    { sourceId: 'doc-1', chunkId: 'chunk-1-aaaaaaaa', title: 'Policy 1' },
    { sourceId: 'doc-2', chunkId: 'chunk-2-aaaaaaaa', title: 'Multi line title' },
  ]);
  assert.equal(parsed.unreadable, 3);
  assert.ok(!JSON.stringify(parsed).includes('PRIVATE SOURCE TEXT'), 'source text never survives parsing');
  assert.ok(!JSON.stringify(parsed).includes('other-tenant'));
});

test('parseCitations reports missing, malformed, and oversized citation data without throwing', () => {
  assert.deepEqual(parseCitations(undefined), { citations: [], unreadable: 0, malformed: false });
  assert.deepEqual(parseCitations(null), { citations: [], unreadable: 0, malformed: false });
  assert.equal(parseCitations('{not json').malformed, true);
  assert.equal(parseCitations('{"sourceId":"x"}').malformed, true);
  assert.equal(parseCitations(42).malformed, true);
  const many = parseCitations(JSON.stringify(Array.from({ length: 25 }, (_, i) => cite(i))));
  assert.equal(many.citations.length, 20);
  assert.equal(many.unreadable, 5);
  const long = parseCitations(JSON.stringify([cite(1, { title: 'x'.repeat(500) })]));
  assert.equal(long.citations[0]!.title.length, 200);
});

test('traceReference exposes only an identifier-shaped request ID', () => {
  assert.equal(traceReference({ requestId: '3f1c2a7e-1111-4222-8333-444455556666' }), '3f1c2a7e-1111-4222-8333-444455556666');
  assert.equal(traceReference({}), null);
  assert.equal(traceReference({ requestId: '' }), null);
  assert.equal(traceReference({ requestId: 'user said: my email is a@b.test' }), null);
  assert.equal(traceReference({ requestId: 'x'.repeat(129) }), null);
  assert.equal(traceReference({ requestId: 123 }), null);
});

test('classifyAssistantResponse distinguishes grounded, abstained, ungrounded, and unknown responses', () => {
  assert.equal(classifyAssistantResponse({ aiStatus: 'completed', grounded: true }).state, 'grounded');
  assert.equal(classifyAssistantResponse({ aiStatus: 'abstained', grounded: false }).state, 'abstained');
  // An abstention is never presented as grounded, even with inconsistent metadata.
  assert.equal(classifyAssistantResponse({ aiStatus: 'abstained', grounded: true }).state, 'abstained');
  assert.equal(classifyAssistantResponse({ aiStatus: 'completed', grounded: false }).state, 'ungrounded');
  assert.equal(classifyAssistantResponse({}).state, 'unknown');
});

test('aiAvailability never reports AI as active unless the backend status is active with no pending approval', () => {
  const playground = 'playground' as const;
  assert.deepEqual(
    { ...aiAvailability({ status: 'active', channel: playground }, 0), reason: '' },
    { state: 'active', canSubmit: true, label: 'AI active', reason: '' },
  );
  for (const status of ['pending_human', 'human_active'] as const) {
    const result = aiAvailability({ status, channel: playground }, 0);
    assert.equal(result.state, 'paused_handoff');
    assert.equal(result.canSubmit, false);
    assert.match(result.label, /paused/);
  }
  assert.equal(aiAvailability({ status: 'active', channel: playground }, 1).state, 'paused_approval');
  assert.equal(aiAvailability({ status: 'human_active', channel: playground }, 1).state, 'paused_handoff');
  assert.equal(aiAvailability({ status: 'closed', channel: playground }, 0).canSubmit, false);
  assert.equal(aiAvailability({ status: 'active', channel: 'visitor' }, 0).canSubmit, false);
});

test('status selector cannot move a conversation into or out of human handoff', () => {
  assert.deepEqual(selectableStatuses('active'), ['active', 'closed']);
  assert.deepEqual(selectableStatuses('pending_human'), ['pending_human', 'closed']);
  assert.deepEqual(selectableStatuses('human_active'), ['human_active', 'closed']);
  assert.deepEqual(selectableStatuses('closed'), ['closed', 'active']);
});

test('describeTurnFailure separates AI unavailability from other failed turns', () => {
  for (const code of ['AI_SERVICE_UNAVAILABLE', 'AI_SERVICE_TIMEOUT', 'AI_RATE_LIMITED']) {
    assert.equal(describeTurnFailure(new ApiClientError({ status: 503, code, message: 'x' })).kind, 'unavailable');
  }
  assert.equal(describeTurnFailure(new ApiClientError({ status: 502, code: 'AI_SERVICE_INVALID_RESPONSE', message: 'x' })).kind, 'failed');
  assert.equal(describeTurnFailure(new Error('network')).kind, 'failed');
});

test('describeApprovalStatus labels every approval state and blocks decisions on non-pending or expired requests', () => {
  const now = Date.parse('2030-01-01T12:00:00.000Z');
  const future = '2030-01-01T13:00:00.000Z';
  const past = '2030-01-01T11:59:59.000Z';
  assert.deepEqual(describeApprovalStatus({ status: 'pending', expiresAt: future }, now), { status: 'pending', label: 'Pending decision', tone: 'warning', decidable: true });
  assert.deepEqual(describeApprovalStatus({ status: 'pending', expiresAt: past }, now), { status: 'expired', label: 'Expired', tone: 'danger', decidable: false });
  assert.equal(describeApprovalStatus({ status: 'approved', expiresAt: past }, now).label, 'Approved · booking confirmed');
  assert.equal(describeApprovalStatus({ status: 'rejected', expiresAt: future }, now).label, 'Rejected · booking denied');
  for (const status of ['approved', 'rejected', 'expired', 'cancelled'] as const) {
    assert.equal(describeApprovalStatus({ status, expiresAt: future }, now).decidable, false, status);
  }
});
