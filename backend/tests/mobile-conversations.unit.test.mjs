// Mobile 07: pure-logic tests (no database): the customer policy applied to mobile actors, the
// AI-boundary channel/actor mapping, and request validation.
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.AI_INTERNAL_AUTH_SECRET ??= 'test-internal-auth-secret-32-chars-minimum';
process.env.DATABASE_URL ??= 'postgresql://sentinel:sentinel@127.0.0.1:9/never_used';

const { isCustomerActor, resolveTurnPolicy, toAiActor, toAiChannel, VISITOR_ALLOWED_TOOLS } =
  await import('../dist/modules/conversations/conversations.service.js');
const validation = await import('../dist/modules/mobile-conversations/mobile-conversations.validation.js');

const everyTool = ['lookup_availability', 'request_lead_capture', 'request_appointment_booking', 'request_human_handoff', 'lookup_knowledge'];
const version = { allowedTools: everyTool, allowedKnowledgeScopes: ['public', 'staff_only'] };
const mobile = { type: 'mobile', endUserId: '11111111-1111-4111-8111-111111111111' };

test('a mobile actor gets exactly the visitor policy', () => {
  const policy = resolveTurnPolicy(mobile, version);
  assert.deepEqual(policy.allowedKnowledgeScopes, ['public']);
  assert.ok(policy.allowedTools.every((tool) => VISITOR_ALLOWED_TOOLS.includes(tool)));
  assert.ok(!policy.allowedTools.includes('request_human_handoff'));
  assert.deepEqual(policy, resolveTurnPolicy({ type: 'visitor', sessionId: 's' }, version));
  // Staff keep their full policy.
  assert.deepEqual(resolveTurnPolicy({ type: 'staff', userId: 'u' }, version), version);
});

test('mobile actors are customers and are presented to the AI service as visitors', () => {
  assert.equal(isCustomerActor(mobile), true);
  assert.equal(isCustomerActor({ type: 'visitor', sessionId: 's' }), true);
  assert.equal(isCustomerActor({ type: 'staff', userId: 'u' }), false);
  assert.deepEqual(toAiActor(mobile), { actorType: 'visitor', actorId: mobile.endUserId });
  assert.deepEqual(toAiActor({ type: 'staff', userId: 'u' }), { actorType: 'staff', actorId: 'u' });
  assert.equal(toAiChannel('mobile'), 'visitor');
  assert.equal(toAiChannel('visitor'), 'visitor');
  assert.equal(toAiChannel('playground'), 'playground');
});

test('message input requires an Idempotency-Key and rejects everything but content and consent', () => {
  const ok = validation.validateMessageInput({ content: '  hello  ' }, 'key-1');
  assert.deepEqual(ok, { content: 'hello', idempotencyKey: 'key-1' });
  assert.throws(() => validation.validateMessageInput({ content: 'hi' }, undefined), { code: 'IDEMPOTENCY_KEY_REQUIRED' });
  for (const body of [null, [], 'x', { content: 'hi', role: 'assistant' }, { content: 'hi', idempotencyKey: 'k' }, { content: 'hi', businessId: 'x' }, { content: '' }, { content: 1 }]) {
    assert.throws(() => validation.validateMessageInput(body, 'key-1'), { statusCode: 400 }, JSON.stringify(body));
  }
});

test('create and handoff bodies are strict', () => {
  assert.doesNotThrow(() => validation.validateCreateConversationBody(undefined));
  assert.doesNotThrow(() => validation.validateCreateConversationBody({}));
  assert.throws(() => validation.validateCreateConversationBody({ assistantId: 'x' }), { code: 'VALIDATION_ERROR' });
  assert.deepEqual(validation.validateHandoffInput(undefined), { reason: 'Mobile user requested a human.' });
  assert.deepEqual(validation.validateHandoffInput({ reason: ' help ' }), { reason: 'help' });
  assert.throws(() => validation.validateHandoffInput({ reason: 5 }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validation.validateHandoffInput({ reason: 'x'.repeat(501) }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validation.validateHandoffInput({ other: 1 }), { code: 'VALIDATION_ERROR' });
});

test('list and message queries are bounded; cursors are validated', () => {
  assert.deepEqual(validation.validateListConversationsQuery({}), { limit: 20, after: null });
  assert.equal(validation.validateListConversationsQuery({ limit: '50' }).limit, 50);
  for (const query of [{ limit: '0' }, { limit: '51' }, { limit: '1.5' }, { limit: ['1'] }, { offset: '1' }, { cursor: 5 }, { cursor: '!!' }, { cursor: 'a'.repeat(300) }]) {
    assert.throws(() => validation.validateListConversationsQuery(query), { code: 'VALIDATION_ERROR' }, JSON.stringify(query));
  }
  const id = '22222222-2222-4222-8222-222222222222';
  const cursor = validation.encodeCursor('2026-12-02T10:00:00.123456Z', id);
  assert.deepEqual(validation.validateListConversationsQuery({ cursor }).after, { createdAt: '2026-12-02T10:00:00.123456Z', id });
  assert.throws(() => validation.validateListConversationsQuery({ cursor: validation.encodeCursor('2026-12-02', id) }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validation.validateListConversationsQuery({ cursor: validation.encodeCursor('2026-12-02T10:00:00.123456Z', 'nope') }), { code: 'VALIDATION_ERROR' });
  assert.deepEqual(validation.validateMessagesQuery({}), { afterSequence: 0, limit: 50 });
  assert.throws(() => validation.validateMessagesQuery({ limit: '101' }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validation.validateMessagesQuery({ afterSequence: '-1' }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validation.validateConversationId('x'), { code: 'VALIDATION_ERROR' });
});
