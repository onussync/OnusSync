import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, rejectsWithCode } from './helpers/harness.mjs';

test('conversations and messages support idempotency and pagination', async () => {
  const { client, backend } = createHarness();
  await client.initialize();

  const c1 = await client.conversations.create();
  const c2 = await client.conversations.create();
  assert.equal(backend.counters.conversationsCreated, 2);

  // Cursor pagination for conversation history
  const page1 = await client.conversations.list({ limit: 1 });
  assert.equal(page1.conversations.length, 1);
  assert.equal(page1.conversations[0].id, c2.id);
  assert.ok(page1.nextCursor);

  const page2 = await client.conversations.list({ limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.conversations.length, 1);
  assert.equal(page2.conversations[0].id, c1.id);
  assert.equal(page2.nextCursor, null);

  // Idempotent message sending
  const sent1 = await client.conversations.sendMessage(c1.id, 'Hello clinic', { idempotencyKey: 'msg-key-1' });
  const sent2 = await client.conversations.sendMessage(c1.id, 'Hello clinic', { idempotencyKey: 'msg-key-1' });
  assert.equal(sent1.idempotentReplay, false);
  assert.equal(sent2.idempotentReplay, true);
  assert.equal(sent1.userMessage.id, sent2.userMessage.id);
  assert.equal(backend.counters.messagesSent, 1);

  await client.conversations.sendMessage(c1.id, 'Second question');

  // Sequence pagination for messages (4 total messages: 2 user + 2 assistant)
  const msgPage1 = await client.conversations.listMessages(c1.id, { afterSequence: 0, limit: 2 });
  assert.equal(msgPage1.messages.length, 2);
  assert.equal(msgPage1.hasMore, true);
  assert.equal(msgPage1.nextAfterSequence, 2);

  const msgPage2 = await client.conversations.listMessages(c1.id, {
    afterSequence: msgPage1.nextAfterSequence,
    limit: 2,
  });
  assert.equal(msgPage2.messages.length, 2);
  assert.equal(msgPage2.hasMore, false);
  assert.equal(msgPage2.nextAfterSequence, null);

  client.destroy();
});

test('handoff lifecycle transitions between AI and human modes and handles accepted conflict', async () => {
  const { client, backend } = createHarness();
  await client.initialize();

  const conv = await client.conversations.create();
  const handoff = await client.conversations.requestHandoff(conv.id, 'Need a nurse');
  assert.equal(handoff.created, true);
  assert.equal(handoff.conversation.status, 'pending_human');

  // Sending in human mode returns mode: 'human' and null assistantMessage
  const humanMsg = await client.conversations.sendMessage(conv.id, 'Are you there?');
  assert.equal(humanMsg.mode, 'human');
  assert.equal(humanMsg.assistantMessage, null);

  // Return to AI while still pending
  const returned = await client.conversations.returnToAi(conv.id);
  assert.equal(returned.status, 'active');

  // Re-request handoff and simulate operator accepting it
  await client.conversations.requestHandoff(conv.id);
  backend.conversations.get(conv.id).status = 'human_active';
  backend.conversations.get(conv.id).handoffAccepted = true;

  await rejectsWithCode(client.conversations.returnToAi(conv.id), 'HANDOFF_ALREADY_ACCEPTED');
  client.destroy();
});

test('offline and unavailable states are surfaced cleanly', async () => {
  const { client, backend } = createHarness();
  backend.app.status = 'disabled';

  await rejectsWithCode(client.initialize(), 'APP_DISABLED');
  assert.equal(client.getState().status, 'unavailable');

  // Simulate browser offline
  backend.app.status = 'active';
  const originalNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: false },
    configurable: true,
  });

  try {
    await rejectsWithCode(client.initialize(), 'OFFLINE');
    assert.equal(client.getState().status, 'offline');
    assert.equal(client.getState().isOnline, false);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
    client.destroy();
  }
});
