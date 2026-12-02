import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TestRenderer, { act } from 'react-test-renderer';
// Headless entry point import (no @onus-sync/react/ui import required)
import { OnusSyncProvider, useOnusChat, useOnusSync } from '../dist/index.js';
import { OnusChat, OnusConversationHistory, darkTheme, enStrings, taStrings } from '../dist/ui/index.js';
import { createHarness } from './helpers/harness.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function settle(predicate, label = 'condition') {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('headless hooks work without importing UI and support retry with idempotency', async () => {
  const { client, backend } = createHarness();
  const seen = { current: null };

  function HeadlessProbe() {
    const sync = useOnusSync();
    const chat = useOnusChat({ loadConversationList: true });
    seen.current = { sync, chat };
    return null;
  }

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(h(OnusSyncProvider, { client }, h(HeadlessProbe)));
  });

  await settle(() => seen.current.sync.isReady, 'ready');

  // Force failure on first sendMessage, then retry with the same idempotencyKey
  const sentKeys = [];
  let failNextMessage = true;
  backend.hooks.onRequest = ({ method, path, headers }) => {
    if (method === 'POST' && path.endsWith('/messages')) {
      sentKeys.push(headers.get('idempotency-key'));
      if (failNextMessage) {
        failNextMessage = false;
        backend.hooks.nextResponse = new Response(
          JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Temporary reject' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
    }
  };

  await act(async () => {
    const ok = await seen.current.chat.send('Hello headless');
    assert.equal(ok, false);
  });

  const failedMsg = seen.current.chat.messages.find((m) => m.status === 'failed');
  assert.ok(failedMsg);

  await act(async () => {
    const ok = await seen.current.chat.retry(failedMsg.localId);
    assert.equal(ok, true);
  });

  assert.equal(sentKeys.length, 2);
  assert.equal(sentKeys[0], sentKeys[1], 'retry must reuse the original idempotencyKey');
  assert.equal(seen.current.chat.messages.length, 2);
  assert.equal(seen.current.chat.messages[1].content, 'Echo: Hello headless');

  await act(async () => {
    renderer.unmount();
  });
  client.destroy();
});

test('OnusSyncProvider cleans up and optionally logs out on unmount', async () => {
  const { client, backend } = createHarness();
  let renderer;

  await act(async () => {
    renderer = TestRenderer.create(
      h(OnusSyncProvider, { client, logoutOnUnmount: true }, h('div', null, 'child')),
    );
  });

  await settle(() => client.getState().status === 'ready', 'ready');

  await act(async () => {
    renderer.unmount();
  });

  await settle(() => backend.counters.logouts === 1, 'logout on unmount');
  assert.equal(backend.counters.logouts, 1);
  client.destroy();
});

test('OnusChat supports themes, brand colors, Tamil/English localization, and component overrides', async () => {
  const { client } = createHarness();
  await client.initialize();

  const htmlTa = renderToStaticMarkup(
    h(
      OnusSyncProvider,
      { client, autoInitialize: false },
      h(OnusChat, {
        theme: darkTheme,
        primaryColor: '#7C3AED',
        locale: 'ta',
        title: 'மருத்துவமனை உதவி',
        welcomeMessage: 'வணக்கம்!',
        suggestedQuestions: ['நேரம் என்ன?'],
      }),
    ),
  );

  assert.match(htmlTa, /மருத்துவமனை உதவி/);
  assert.match(htmlTa, /வணக்கம்!/);
  assert.match(htmlTa, /நேரம் என்ன\?/);
  assert.match(htmlTa, new RegExp(taStrings.talkToHumanLabel));
  assert.match(htmlTa, /#7C3AED/i);

  // Component override test
  const CustomHeader = ({ title }) => h('div', { 'data-custom': 'true' }, `CUSTOM:${title}`);
  const htmlOverride = renderToStaticMarkup(
    h(
      OnusSyncProvider,
      { client, autoInitialize: false },
      h(OnusChat, {
        locale: 'en',
        title: 'Override Title',
        components: { Header: CustomHeader },
      }),
    ),
  );

  assert.match(htmlOverride, /CUSTOM:Override Title/);
  assert.match(htmlOverride, new RegExp(enStrings.sendLabel));

  // Conversation history component test
  const historyHtml = renderToStaticMarkup(
    h(OnusConversationHistory, {
      conversations: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          status: 'active',
          messageCount: 4,
          createdAt: '2026-12-01T10:00:00.000Z',
          lastMessageAt: '2026-12-01T10:05:00.000Z',
        },
      ],
      isLoading: false,
      hasMore: true,
      onSelectConversation: () => undefined,
      onLoadMore: () => undefined,
    }),
  );

  assert.match(historyHtml, /4 msgs/);
  assert.match(historyHtml, new RegExp(enStrings.historyLoadMore));

  client.destroy();
});
