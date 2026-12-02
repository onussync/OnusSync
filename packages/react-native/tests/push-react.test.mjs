// Mobile 11: the useOnusPush hook (fake FCM bridge; no device, no Firebase).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createElement as h } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { OnusSyncProvider, useOnusPush } from '../dist/index.js';
import { createHarness } from './helpers/harness.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mount(client, options) {
  const seen = { current: null };
  function Probe() {
    seen.current = useOnusPush(options);
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(h(OnusSyncProvider, { client }, h(Probe)));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { seen, unmount: () => act(async () => renderer.unmount()) };
}

const message = (conversationId) => ({ messageId: `m-${randomUUID()}`, data: { onussync: '1', type: 'handoff_reply', conversationId } });

test('useOnusPush: enable, tap handling, foreground sync, and cleanup', async () => {
  const { client, push, backend } = createHarness({ pushOptions: { permission: 'undetermined' } });
  const opened = [];
  const received = [];
  let onAppState;
  const appState = { addEventListener: (_type, listener) => { onAppState = listener; return { remove() { onAppState = null; } }; } };
  const { seen, unmount } = await mount(client, { onOpen: (n) => opened.push(n), onReceive: (n) => received.push(n), appState });

  assert.equal(seen.current.permission, 'undetermined');
  assert.equal(seen.current.enabled, false);

  let result;
  await act(async () => { result = await seen.current.enable(); });
  assert.equal(result.status, 'enabled');
  assert.equal(seen.current.enabled, true);
  assert.equal(seen.current.permission, 'granted');

  const conversationId = randomUUID();
  await act(async () => { push.emitOpened(message(conversationId)); push.emitForeground(message(conversationId)); });
  assert.equal(opened[0].conversationId, conversationId);
  assert.equal(received[0].foreground, true);

  // Returning to the foreground re-registers a token the server lost.
  backend.pushTokens.clear();
  await act(async () => { onAppState('active'); await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.equal(backend.pushTokens.size, 1);

  await act(async () => { await seen.current.disable(); });
  assert.equal(seen.current.enabled, false);

  await unmount();
  assert.equal(onAppState, null, 'the AppState subscription is removed on unmount');
  const before = opened.length;
  push.emitOpened(message(conversationId));
  assert.equal(opened.length, before, 'handlers are unsubscribed on unmount');
});

test('useOnusPush: a denied prompt leaves push disabled without throwing', async () => {
  const { client, push } = createHarness({ pushOptions: { promptResult: 'denied' } });
  const { seen, unmount } = await mount(client, {});
  let result;
  await act(async () => { result = await seen.current.enable(); });

  assert.equal(result.status, 'permission_denied');
  assert.equal(seen.current.enabled, false);
  assert.equal(seen.current.permission, 'denied');
  assert.equal(push.calls.getToken, 0);
  await unmount();
});

test('useOnusPush: a tap that cold-started the app reaches onOpen on mount', async () => {
  const conversationId = randomUUID();
  const { client } = createHarness({ pushOptions: { permission: 'granted', initial: message(conversationId) } });
  const opened = [];
  const { unmount } = await mount(client, { onOpen: (n) => opened.push(n) });

  assert.deepEqual(opened.map((n) => n.conversationId), [conversationId]);
  await unmount();
});
