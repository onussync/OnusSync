// Overview activity cards: pure helpers (status labels, deep links, timestamps).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approvalLink,
  conversationLink,
  describeConversationStatus,
  formatActivityTime,
  OVERVIEW_ACTIVITY_LIMIT,
} from '../src/features/overview/activity.ts';
import { STATUSES } from '../src/features/conversations/types.ts';

test('every conversation status has a distinct label and a badge tone', () => {
  const labels = STATUSES.map((status) => describeConversationStatus(status).label);
  assert.equal(new Set(labels).size, STATUSES.length);
  assert.deepEqual(describeConversationStatus('pending_human'), { label: 'Waiting for staff', tone: 'warning' });
  assert.deepEqual(describeConversationStatus('closed'), { label: 'Closed', tone: 'neutral' });
});

test('deep links open the selected record in the right workspace and encode ids', () => {
  assert.equal(conversationLink({ id: 'c-1', businessId: 'biz-1' }), '/conversations?workspace=biz-1&conversation=c-1');
  assert.equal(conversationLink({ id: 'a b&c', businessId: 'biz' }), '/conversations?workspace=biz&conversation=a+b%26c');
  assert.equal(approvalLink('ap/1'), '/approvals?approval=ap%2F1');
});

test('timestamps are formatted, and unparseable values are shown as-is', () => {
  assert.notEqual(formatActivityTime('2026-11-30T15:30:00.000Z'), '2026-11-30T15:30:00.000Z');
  assert.equal(formatActivityTime('not-a-date'), 'not-a-date');
});

test('cards show a small, fixed number of rows', () => {
  assert.equal(OVERVIEW_ACTIVITY_LIMIT, 5);
});
