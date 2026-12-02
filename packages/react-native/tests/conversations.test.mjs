import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, rejectsWithCode } from './helpers/harness.mjs';

async function ready() {
  const harness = createHarness();
  await harness.client.initialize();
  return harness;
}

test('anonymous customers can create a conversation, send a message and receive the AI answer', async () => {
  const { client, backend } = await ready();
  const conversation = await client.conversations.create();
  assert.equal(conversation.status, 'active');

  const result = await client.conversations.sendMessage(conversation.id, '  Do you open on Sundays?  ');

  assert.equal(result.mode, 'ai');
  assert.equal(result.userMessage.content, 'Do you open on Sundays?', 'content is trimmed');
  assert.equal(result.assistantMessage.content, 'Echo: Do you open on Sundays?');
  assert.deepEqual(result.assistantMessage.citations, [{ sourceId: 'doc-1', title: 'FAQ' }]);
  assert.deepEqual(result.answer, { grounded: true, status: 'answered' });
  assert.equal(result.idempotentReplay, false);
  assert.equal(backend.counters.aiCalls, 1);
  assert.equal(client.getState().identified, false);
});

test('conversation creation sends a unique key and recovers a lost response without a duplicate', async () => {
  const { client, backend } = await ready();
  backend.dropResponse(/POST \/conversations$/, 1);
  const conversation = await client.conversations.create();
  const requests = backend.requestsTo('POST /conversations');

  assert.equal(requests.length, 2);
  assert.match(requests[0].headers.get('idempotency-key'), /^m_[0-9a-f]{32}$/);
  assert.equal(requests[0].headers.get('idempotency-key'), requests[1].headers.get('idempotency-key'));
  assert.equal(backend.conversations.size, 1);
  assert.ok(backend.conversations.has(conversation.id));
});

test('concurrent creation retries share one pending key; completed calls get a fresh key', async () => {
  const { client, backend } = await ready();
  const [a, b] = await Promise.all([client.conversations.create(), client.conversations.create()]);
  assert.equal(a.id, b.id);
  assert.equal(backend.conversations.size, 1);

  const next = await client.conversations.create();
  assert.notEqual(next.id, a.id);
  assert.equal(backend.conversations.size, 2);
  const keys = backend.requestsTo('POST /conversations').map((request) => request.headers.get('idempotency-key'));
  assert.notEqual(keys[0], keys.at(-1));
});

test('message history is returned in order and paginates forward with afterSequence', async () => {
  const { client } = await ready();
  const { id } = await client.conversations.create();
  for (const text of ['one', 'two', 'three']) await client.conversations.sendMessage(id, text);

  const first = await client.conversations.listMessages(id, { limit: 4 });
  assert.deepEqual(first.messages.map((m) => m.sequenceNumber), [1, 2, 3, 4]);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextAfterSequence, 4);

  const second = await client.conversations.listMessages(id, { afterSequence: first.nextAfterSequence, limit: 4 });
  assert.deepEqual(second.messages.map((m) => m.sequenceNumber), [5, 6]);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextAfterSequence, null);
});

test('conversations paginate newest-first with an opaque cursor', async () => {
  const { client } = await ready();
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push((await client.conversations.create()).id);

  const first = await client.conversations.list({ limit: 2 });
  assert.deepEqual(first.conversations.map((c) => c.id), [ids[4], ids[3]]);
  assert.ok(first.nextCursor);

  const second = await client.conversations.list({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.conversations.map((c) => c.id), [ids[2], ids[1]]);
  const third = await client.conversations.list({ limit: 2, cursor: second.nextCursor });
  assert.deepEqual(third.conversations.map((c) => c.id), [ids[0]]);
  assert.equal(third.nextCursor, null);
});

test('every send carries a unique Idempotency-Key header, never a body field', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  const a = await client.conversations.sendMessage(id, 'a');
  const b = await client.conversations.sendMessage(id, 'b');

  const sends = backend.requestsTo(`POST /conversations/${id}/messages`);
  assert.equal(sends.length, 2);
  assert.notEqual(sends[0].headers.get('idempotency-key'), sends[1].headers.get('idempotency-key'));
  assert.equal(sends[0].headers.get('idempotency-key'), a.idempotencyKey);
  assert.equal(b.idempotencyKey, sends[1].headers.get('idempotency-key'));
  assert.deepEqual(Object.keys(sends[0].body), ['content']);
  assert.match(a.idempotencyKey, /^m_[0-9a-f]{32}$/);
});

test('idempotency: a send whose response was lost is retried automatically and processed exactly once', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  backend.dropResponse(/POST \/conversations\/.*\/messages/, 1);

  const result = await client.conversations.sendMessage(id, 'Book me a table');

  assert.equal(result.idempotentReplay, true, 'the retry received the stored result');
  assert.equal(backend.counters.aiCalls, 1, 'the AI ran once, quota was consumed once');
  const history = await client.conversations.listMessages(id);
  assert.equal(history.messages.filter((m) => m.role === 'user').length, 1);
  const keys = backend.requestsTo(`POST /conversations/${id}/messages`).map((e) => e.headers.get('idempotency-key'));
  assert.equal(new Set(keys).size, 1, 'all attempts reused one key');
});

test('idempotency: the caller retrying with the same key replays; a different message on the same key conflicts', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  const first = await client.conversations.sendMessage(id, 'hello', { idempotencyKey: 'order-42' });
  const again = await client.conversations.sendMessage(id, 'hello', { idempotencyKey: 'order-42' });

  assert.equal(again.idempotentReplay, true);
  assert.equal(again.userMessage.id, first.userMessage.id);
  assert.equal(backend.counters.aiCalls, 1);
  await rejectsWithCode(client.conversations.sendMessage(id, 'different', { idempotencyKey: 'order-42' }), 'CONFLICT');
});

test('send validates input locally before any network call', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  const before = backend.log.length;

  await rejectsWithCode(client.conversations.sendMessage(id, '   '), 'VALIDATION_ERROR');
  await rejectsWithCode(client.conversations.sendMessage(id, 'x'.repeat(4001)), 'VALIDATION_ERROR');
  await rejectsWithCode(client.conversations.sendMessage(id, 'ok', { idempotencyKey: 'bad key!' }), 'VALIDATION_ERROR');
  await rejectsWithCode(client.conversations.sendMessage('../../auth/logout', 'ok'), 'VALIDATION_ERROR');
  await rejectsWithCode(client.conversations.get('not-a-uuid'), 'VALIDATION_ERROR');
  assert.equal(backend.log.length, before);
});

test('handoff to a human: the AI stops, operator replies arrive through history, and the customer can return to the AI', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  await client.conversations.sendMessage(id, 'I need a person');

  const handoff = await client.conversations.requestHandoff(id, 'Complicated refund');
  assert.equal(handoff.created, true);
  assert.equal(handoff.conversation.status, 'pending_human');
  assert.equal((await client.conversations.requestHandoff(id)).created, false, 'idempotent while open');

  const human = await client.conversations.sendMessage(id, 'Are you there?');
  assert.equal(human.mode, 'human');
  assert.equal(human.assistantMessage, null);
  assert.equal(human.answer, null);
  assert.equal(backend.counters.aiCalls, 1, 'no AI call while a human owns the conversation');

  backend.operatorReply(id, 'Hi, Sam here.');
  const history = await client.conversations.listMessages(id, { afterSequence: human.userMessage.sequenceNumber });
  assert.deepEqual(history.messages.map((m) => [m.role, m.content]), [['operator', 'Hi, Sam here.']]);

  const back = await client.conversations.returnToAi(id);
  assert.equal(back.status, 'active');
  assert.equal((await client.conversations.sendMessage(id, 'Thanks')).mode, 'ai');
});

test('closed conversations reject sends and handoffs with explicit errors', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  backend.closeConversation(id);

  await rejectsWithCode(client.conversations.sendMessage(id, 'hi'), 'CONVERSATION_CLOSED');
  await rejectsWithCode(client.conversations.requestHandoff(id), 'CONVERSATION_CLOSED');
  await rejectsWithCode(client.conversations.returnToAi(id), 'CONVERSATION_CLOSED');
});

test('another customer\'s conversation is indistinguishable from a missing one', async () => {
  const alice = await ready();
  const { id } = await alice.client.conversations.create();
  const bob = createHarness({ backend: alice.backend });
  await bob.client.initialize();

  await rejectsWithCode(bob.client.conversations.get(id), 'NOT_FOUND');
  await rejectsWithCode(bob.client.conversations.listMessages(id), 'NOT_FOUND');
  await rejectsWithCode(bob.client.conversations.sendMessage(id, 'hi'), 'NOT_FOUND');
});

test('a response for a different conversation than requested is rejected', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  backend.respondWith(/GET \/conversations\/.*\/messages/, () =>
    new Response(JSON.stringify({ conversationId: '11111111-1111-4111-8111-111111111111', messages: [], hasMore: false, nextAfterSequence: null }), { status: 200 }));
  await rejectsWithCode(client.conversations.listMessages(id), 'INVALID_RESPONSE');
});

test('malformed message payloads are rejected rather than surfaced to the app', async () => {
  const { client, backend } = await ready();
  const { id } = await client.conversations.create();
  const bad = [
    { role: 'root' },
    { sequenceNumber: '1' },
    { createdAt: 'yesterday' },
    { id: 'abc' },
  ];

  for (const patch of bad) {
    backend.respondWith(/GET \/conversations\/.*\/messages/, () =>
      new Response(JSON.stringify({
        conversationId: id,
        messages: [{ id: '22222222-2222-4222-8222-222222222222', sequenceNumber: 1, role: 'user', content: 'x', citations: [], createdAt: '2026-12-02T12:00:00.000Z', ...patch }],
        hasMore: false,
        nextAfterSequence: null,
      }), { status: 200 }));
    await rejectsWithCode(client.conversations.listMessages(id), 'INVALID_RESPONSE');
  }
});

test('plan limits are surfaced as PLAN_LIMIT_REACHED and not retried like rate limits', async () => {
  const { client, backend, sleeps } = await ready();
  const { id } = await client.conversations.create();
  backend.failWith(/POST \/conversations\/.*\/messages/, 429, 'PLAN_AI_REQUEST_LIMIT_EXCEEDED', 5);

  const error = await rejectsWithCode(client.conversations.sendMessage(id, 'hi'), 'PLAN_LIMIT_REACHED');
  assert.equal(error.retryable, false);
  assert.equal(sleeps.length, 0);
  assert.equal(client.getState().status, 'ready');
});
