import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { OnusSyncProvider, useOnusChat, useOnusSync } from '../dist/index.js';
import { createHarness } from './helpers/harness.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mount(client, chatOptions, providerProps = {}) {
  const seen = { current: null };
  function Probe() {
    const sync = useOnusSync();
    const chat = useOnusChat(chatOptions);
    seen.current = { sync, chat };
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(h(OnusSyncProvider, { client, ...providerProps }, h(Probe)));
  });
  return { seen, unmount: () => act(async () => renderer.unmount()) };
}

async function settle(predicate, label = 'condition') {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const ids = (seen) => seen.current.chat.messages.map((m) => `${m.role}:${m.content}:${m.status}`);

test('the provider initializes the client on mount and useOnusSync exposes lifecycle state', async () => {
  const { client, backend } = createHarness();
  const { seen, unmount } = await mount(client);

  await settle(() => seen.current.sync.isReady, 'ready');
  assert.equal(seen.current.sync.state.status, 'ready');
  assert.equal(seen.current.sync.isIdentified, false);
  assert.equal(seen.current.sync.error, null);
  assert.equal(backend.counters.registrations, 1);
  await unmount();
});

test('invalid configuration is reported through the hook instead of crashing the tree', async () => {
  const seen = { current: null };
  function Probe() {
    seen.current = useOnusSync();
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(h(OnusSyncProvider, { config: { publicAppId: 'x', baseUrl: 'nope' } }, h(Probe)));
  });

  assert.equal(seen.current.client, null);
  assert.equal(seen.current.error.code, 'INVALID_CONFIG');
  assert.equal(seen.current.isReady, false);
  await assert.rejects(seen.current.initialize(), (e) => e.code === 'INVALID_CONFIG');
  await act(async () => renderer.unmount());
});

test('initialization failure is visible and the app can retry', async () => {
  const { client, backend } = createHarness();
  backend.failNetwork(/installations\/challenges/, 10);
  const { seen, unmount } = await mount(client);

  await settle(() => seen.current.sync.state.status === 'error', 'error state');
  assert.equal(seen.current.sync.error.code, 'NETWORK_ERROR');

  backend.clearFaults();
  await act(async () => {
    await seen.current.sync.initialize();
  });
  assert.equal(seen.current.sync.isReady, true);
  assert.equal(seen.current.sync.error, null);
  await unmount();
});

test('useOnusChat: sends optimistically, shows typing, and replaces the local message with the stored pair', async () => {
  const { client, backend } = createHarness();
  const { seen, unmount } = await mount(client);
  await settle(() => seen.current.sync.isReady && !seen.current.chat.isLoadingHistory, 'ready');
  assert.deepEqual(seen.current.chat.messages, []);

  await act(async () => {
    assert.equal(await seen.current.chat.send('Hello there'), true);
  });

  await settle(() => !seen.current.chat.isSending, 'send finished');
  assert.deepEqual(ids(seen), ['user:Hello there:sent', 'assistant:Echo: Hello there:sent']);
  assert.equal(seen.current.chat.isAssistantTyping, false);
  assert.equal(seen.current.chat.mode, 'ai');
  assert.ok(seen.current.chat.conversation.id);
  assert.equal(backend.counters.aiCalls, 1);
  await unmount();
});

test('useOnusChat: the typing indicator is on while the assistant answers', async () => {
  const { client } = createHarness();
  const { seen, unmount } = await mount(client);
  await settle(() => seen.current.sync.isReady && !seen.current.chat.isLoadingHistory, 'ready');

  // Hold the AI answer until released so the in-flight state can be observed.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const original = client.conversations.sendMessage.bind(client.conversations);
  client.conversations.sendMessage = async (...args) => { await gate; return original(...args); };

  let sending;
  await act(async () => {
    sending = seen.current.chat.send('Slow question');
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(seen.current.chat.isSending, true);
  assert.equal(seen.current.chat.isAssistantTyping, true);
  assert.equal(seen.current.chat.messages.at(-1).status, 'sending');

  await act(async () => {
    release();
    await sending;
  });
  assert.equal(seen.current.chat.isSending, false);
  assert.equal(seen.current.chat.isAssistantTyping, false);
  await unmount();
});

test('useOnusChat: a failed send is marked failed, then retry reuses the same idempotency key and succeeds exactly once', async () => {
  const { client, backend } = createHarness({ config: { retry: { maxRetries: 0 } } });
  const { seen, unmount } = await mount(client);
  await settle(() => seen.current.sync.isReady && !seen.current.chat.isLoadingHistory, 'ready');
  await act(async () => { await seen.current.chat.send('first'); });

  backend.dropResponse(/POST \/conversations\/.*\/messages/, 1); // processed by the server, response lost
  let ok;
  await act(async () => { ok = await seen.current.chat.send('second'); });

  assert.equal(ok, false);
  const failed = seen.current.chat.messages.find((m) => m.status === 'failed');
  assert.equal(failed.content, 'second');
  assert.equal(failed.error.code, 'NETWORK_ERROR');
  assert.equal(seen.current.chat.error.code, 'NETWORK_ERROR');

  await act(async () => { ok = await seen.current.chat.retry(failed.localId); });

  assert.equal(ok, true);
  assert.deepEqual(ids(seen), ['user:first:sent', 'assistant:Echo: first:sent', 'user:second:sent', 'assistant:Echo: second:sent']);
  assert.equal(backend.counters.aiCalls, 2, 'the retried message was processed once');
  const sends = backend.requestsTo(`POST /conversations/${seen.current.chat.conversation.id}/messages`);
  assert.equal(sends.at(-1).headers.get('idempotency-key'), sends.at(-2).headers.get('idempotency-key'));
  await unmount();
});

test('useOnusChat: resumes the latest open conversation with its history on mount', async () => {
  const first = createHarness();
  await first.client.initialize();
  const old = await first.client.conversations.create();
  first.backend.closeConversation(old.id);
  const open = await first.client.conversations.create();
  await first.client.conversations.sendMessage(open.id, 'earlier question');

  const restarted = createHarness({ backend: first.backend, security: first.security });
  const { seen, unmount } = await mount(restarted.client);
  await settle(() => seen.current.chat.messages.length === 2, 'history');

  assert.equal(seen.current.chat.conversation.id, open.id);
  assert.deepEqual(ids(seen), ['user:earlier question:sent', 'assistant:Echo: earlier question:sent']);
  await unmount();
});

test('useOnusChat: resumes an open conversation older than the first page of closed conversations', async () => {
  const first = createHarness();
  await first.client.initialize();
  const open = await first.client.conversations.create();

  for (let i = 0; i < 12; i += 1) {
    const closed = await first.client.conversations.create();
    first.backend.closeConversation(closed.id);
  }

  const restarted = createHarness({ backend: first.backend, security: first.security });
  const { seen, unmount } = await mount(restarted.client);
  await settle(() => seen.current.chat.conversation?.id === open.id, 'older open conversation');

  const pages = first.backend.requestsTo('GET /conversations');
  assert.ok(pages.some((request) => request.url.searchParams.get('cursor')), 'resume reads the next cursor page');
  await unmount();
});

test('useOnusChat: long history loads in pages up to a cap, then loadMoreHistory continues', async () => {
  const first = createHarness();
  await first.client.initialize();
  const { id } = await first.client.conversations.create();
  for (let i = 0; i < 4; i += 1) await first.client.conversations.sendMessage(id, `q${i}`); // 8 messages

  const restarted = createHarness({ backend: first.backend, security: first.security });
  const { seen, unmount } = await mount(restarted.client, { pageSize: 2, maxInitialMessages: 4 });
  await settle(() => seen.current.chat.messages.length === 4, 'first pages');

  assert.equal(seen.current.chat.hasMoreHistory, true);
  await act(async () => { await seen.current.chat.loadMoreHistory(); });
  await act(async () => { await seen.current.chat.loadMoreHistory(); });
  assert.equal(seen.current.chat.messages.length, 8);
  assert.equal(seen.current.chat.hasMoreHistory, false);
  assert.deepEqual(seen.current.chat.messages.map((m) => m.sequenceNumber), [1, 2, 3, 4, 5, 6, 7, 8]);
  await unmount();
});

test('useOnusChat: handoff switches to human mode, polling delivers operator replies, return-to-AI switches back', async () => {
  const { client, backend } = createHarness();
  const { seen, unmount } = await mount(client, { pollIntervalMs: 20 });
  await settle(() => seen.current.sync.isReady && !seen.current.chat.isLoadingHistory, 'ready');
  await act(async () => { await seen.current.chat.send('help'); });

  let ok;
  await act(async () => { ok = await seen.current.chat.requestHuman('Need a person'); });
  assert.equal(ok, true);
  assert.equal(seen.current.chat.mode, 'human');

  await act(async () => { await seen.current.chat.send('anyone there?'); });
  assert.equal(backend.counters.aiCalls, 1);
  assert.equal(seen.current.chat.messages.at(-1).role, 'user');

  backend.operatorReply(seen.current.chat.conversation.id, 'Hi, a human here');
  await settle(() => seen.current.chat.messages.some((m) => m.role === 'operator'), 'operator reply');
  assert.equal(seen.current.chat.messages.filter((m) => m.content === 'anyone there?').length, 1, 'no duplicates from polling');

  await act(async () => { ok = await seen.current.chat.returnToAi(); });
  assert.equal(ok, true);
  assert.equal(seen.current.chat.mode, 'ai');
  await unmount();
});

test('useOnusChat: a closed conversation is reflected and startNewConversation begins a fresh one', async () => {
  const { client, backend } = createHarness();
  const { seen, unmount } = await mount(client);
  await settle(() => seen.current.sync.isReady && !seen.current.chat.isLoadingHistory, 'ready');
  await act(async () => { await seen.current.chat.send('hi'); });
  const firstId = seen.current.chat.conversation.id;
  backend.closeConversation(firstId);

  await act(async () => { await seen.current.chat.send('still there?'); });
  assert.equal(seen.current.chat.mode, 'closed');
  assert.equal(seen.current.chat.error.code, 'CONVERSATION_CLOSED');

  await act(async () => { seen.current.chat.startNewConversation(); });
  assert.equal(seen.current.chat.messages.length, 0);
  await act(async () => { await seen.current.chat.send('new topic'); });
  assert.notEqual(seen.current.chat.conversation.id, firstId);
  assert.equal(seen.current.chat.mode, 'ai');
  await unmount();
});

test('identity and logout flow through the hooks: history follows the customer and is cleared on logout', async () => {
  const phone = createHarness();
  await phone.client.initialize();
  await phone.client.identity.link(async ({ nonce }) => phone.backend.signAssertion({ customerId: 'cust-9', nonce }));
  const { id } = await phone.client.conversations.create();
  await phone.client.conversations.sendMessage(id, 'from my phone');

  const tablet = createHarness({ backend: phone.backend });
  const { seen, unmount } = await mount(tablet.client);
  await settle(() => seen.current.sync.isReady && !seen.current.chat.isLoadingHistory, 'tablet ready');
  assert.equal(seen.current.chat.messages.length, 0);

  await act(async () => {
    await seen.current.sync.linkCustomer(async ({ nonce }) => phone.backend.signAssertion({ customerId: 'cust-9', nonce }));
  });
  await settle(() => seen.current.chat.messages.length === 2, 'history after link');
  assert.equal(seen.current.sync.isIdentified, true);
  assert.equal(seen.current.chat.conversation.id, id);

  await act(async () => { await seen.current.sync.logout(); });
  await settle(() => seen.current.chat.messages.length === 0, 'cleared');
  assert.equal(seen.current.sync.isIdentified, false);
  assert.equal(seen.current.chat.conversation, null);
  await unmount();
});

test('hooks used outside the provider fail with a clear message', async () => {
  function Bad() {
    useOnusSync();
    return null;
  }
  const originalError = console.error;
  console.error = () => undefined;
  try {
    await assert.rejects(
      async () => {
        await act(async () => {
          TestRenderer.create(h(Bad));
        });
      },
      /inside <OnusSyncProvider>/,
    );
  } finally {
    console.error = originalError;
  }
});
