import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createHarness } from './helpers/harness.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Provide lightweight React Native primitives for Node-based component tests.
const makeHost = (name) =>
  function HostComponent(props) {
    return h(name, props, props.children);
  };

function MockFlatList({ data = [], renderItem, ListEmptyComponent, ListHeaderComponent, ListFooterComponent, ...rest }) {
  const items = data.length > 0 ? data.map((item, index) => renderItem({ item, index })) : ListEmptyComponent ?? null;
  return h('FlatList', rest, ListHeaderComponent ?? null, items, ListFooterComponent ?? null);
}

const mockReactNative = {
  Platform: { OS: 'android' },
  StyleSheet: { create: (styles) => styles },
  View: makeHost('View'),
  Text: makeHost('Text'),
  TextInput: makeHost('TextInput'),
  Pressable: makeHost('Pressable'),
  ActivityIndicator: makeHost('ActivityIndicator'),
  KeyboardAvoidingView: makeHost('KeyboardAvoidingView'),
  Image: makeHost('Image'),
  FlatList: MockFlatList,
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'react-native') return mockReactNative;
  return originalLoad.call(this, request, parent, isMain);
};

const require = createRequire(import.meta.url);
const headless = require('../dist/index.js');
const ui = require('../dist/ui/index.js');

async function settle(predicate, label = 'condition') {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const textOf = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node.children)) return node.children.map(textOf).join(' ');
  return '';
};

const allText = (renderer) => textOf(renderer.toJSON());

test('headless entry does not import UI modules', () => {
  assert.equal('OnusChatView' in headless, false);
  assert.equal(typeof headless.OnusSyncProvider, 'function');
  assert.equal(typeof ui.OnusChatView, 'function');
  assert.equal(typeof ui.OnusConversationHistoryView, 'function');
});

test('OnusChatView renders empty state, sends a message, and displays AI reply', async () => {
  const { client } = createHarness();
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      h(headless.OnusSyncProvider, { client }, h(ui.OnusChatView, { title: 'Test Support' })),
    );
  });

  await settle(() => allText(renderer).includes('Start a conversation'), 'empty state');
  assert.ok(allText(renderer).includes('Test Support'));

  const input = renderer.root.findByType(mockReactNative.TextInput);
  await act(async () => {
    input.props.onChangeText('Hello UI');
  });

  const sendBtn = renderer.root.findAllByType(mockReactNative.Pressable).find((p) => textOf(p.toTree ? p.toTree() : p) || p.props.disabled === false && allText({ toJSON: () => p._fiber?.stateNode }) !== undefined);
  const pressables = renderer.root.findAllByType(mockReactNative.Pressable);
  const sendPressable = pressables[pressables.length - 1];
  await act(async () => {
    sendPressable.props.onPress();
  });

  await settle(() => allText(renderer).includes('Echo: Hello UI'), 'assistant reply');
  assert.ok(allText(renderer).includes('Hello UI'));
  assert.ok(allText(renderer).includes('Talk to a person'));
  assert.equal(Boolean(sendBtn), true);

  await act(async () => renderer.unmount());
});

test('OnusChatView supports dark theme, Tamil localization, string overrides, and logo', async () => {
  const { client } = createHarness();
  const customTheme = ui.createOnusTheme('dark', { colors: { primary: '#9333EA' } });
  let renderer;

  await act(async () => {
    renderer = TestRenderer.create(
      h(
        headless.OnusSyncProvider,
        { client },
        h(ui.OnusChatView, {
          theme: customTheme,
          locale: 'ta',
          strings: { emptyTitle: 'வணக்கம்!' },
          logo: h('Text', { key: 'logo' }, 'LOGO'),
        }),
      ),
    );
  });

  await settle(() => allText(renderer).includes('வணக்கம்!'), 'Tamil empty title');
  assert.ok(allText(renderer).includes('LOGO'));
  assert.ok(allText(renderer).includes('உதவி அரட்டை'));

  await act(async () => renderer.unmount());
});

test('OnusChatView supports component override slots', async () => {
  const { client } = createHarness();
  const CustomHeader = ({ title }) => h('Text', null, `CUSTOM_HEADER:${title}`);
  const CustomComposer = () => h('Text', null, 'CUSTOM_COMPOSER');
  let renderer;

  await act(async () => {
    renderer = TestRenderer.create(
      h(
        headless.OnusSyncProvider,
        { client },
        h(ui.OnusChatView, {
          title: 'Brand',
          components: { Header: CustomHeader, Composer: CustomComposer },
        }),
      ),
    );
  });

  await settle(() => allText(renderer).includes('CUSTOM_HEADER:Brand'), 'custom header');
  assert.ok(allText(renderer).includes('CUSTOM_COMPOSER'));

  await act(async () => renderer.unmount());
});

test('OnusChatView handles human handoff and HANDOFF_ALREADY_ACCEPTED without faking', async () => {
  const { client, backend } = createHarness();
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      h(headless.OnusSyncProvider, { client }, h(ui.OnusChatView)),
    );
  });

  await settle(() => allText(renderer).includes('Start a conversation'), 'ready');

  const input = renderer.root.findByType(mockReactNative.TextInput);
  await act(async () => {
    input.props.onChangeText('Need agent');
  });
  const pressables = renderer.root.findAllByType(mockReactNative.Pressable);
  await act(async () => {
    pressables[pressables.length - 1].props.onPress();
  });
  await settle(() => allText(renderer).includes('Talk to a person'), 'handoff button visible');

  const talkBtn = renderer.root
    .findAllByType(mockReactNative.Pressable)
    .find((p) => p.findAllByType(mockReactNative.Text).some((t) => t.props.children === 'Talk to a person'));
  await act(async () => {
    talkBtn.props.onPress();
  });

  await settle(() => allText(renderer).includes('Back to AI'), 'pending_human state');
  assert.ok(allText(renderer).includes('Human support requested'));

  // Simulate backend accepting the handoff and returning HANDOFF_ALREADY_ACCEPTED on returnToAi.
  const [conv] = [...backend.conversations.values()];
  conv.status = 'human_active';
  backend.conversations.set(conv.id, conv);

  const returnBtn = renderer.root
    .findAllByType(mockReactNative.Pressable)
    .find((p) => p.findAllByType(mockReactNative.Text).some((t) => t.props.children === 'Back to AI'));
  await act(async () => {
    returnBtn.props.onPress();
  });

  await settle(() => allText(renderer).includes('cannot return to AI right now') || !allText(renderer).includes('Back to AI'), 'human_active locked');
  assert.equal(
    renderer.root
      .findAllByType(mockReactNative.Pressable)
      .some((p) => p.findAllByType(mockReactNative.Text).some((t) => t.props.children === 'Back to AI')),
    false,
  );

  await act(async () => renderer.unmount());
});

test('OnusConversationHistoryView lists conversations and invokes onSelectConversation', async () => {
  const { client } = createHarness();
  await client.initialize();
  const created = await client.conversations.create();
  let selected = null;
  let renderer;

  await act(async () => {
    renderer = TestRenderer.create(
      h(
        headless.OnusSyncProvider,
        { client },
        h(ui.OnusConversationHistoryView, {
          onSelectConversation: (c) => {
            selected = c;
          },
        }),
      ),
    );
  });

  await settle(() => allText(renderer).includes('AI'), 'conversation row loaded');
  const row = renderer.root.findAllByType(mockReactNative.Pressable)[0];
  await act(async () => {
    row.props.onPress();
  });
  assert.equal(selected.id, created.id);

  await act(async () => renderer.unmount());
});

test('OnusChatView applies remote UI config, suggested questions, and developer override precedence', async () => {
  const { backend, security } = createHarness();
  let configFetches = 0;
  const wrappedFetch = async (url, init) => {
    if (String(url).includes('/api/v1/mobile/config')) {
      configFetches += 1;
      return new Response(
        JSON.stringify({
          publicAppId: backend.app.publicAppId,
          ui: {
            mode: 'prebuilt',
            theme: 'dark',
            primaryColor: '#7C3AED',
            secondaryColor: '#0F766E',
            logoUrl: null,
            headerTitle: 'Remote Brand',
            welcomeMessage: 'Remote welcome!',
            language: 'ta',
            showHandoff: false,
            suggestedQuestions: ['Track my order'],
            composer: { placeholder: 'Remote placeholder', borderRadius: 20 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return backend.fetch(url, init);
  };

  const client = new headless.OnusSyncClient({
    publicAppId: backend.app.publicAppId,
    baseUrl: 'https://api.onussync.test',
    fetch: wrappedFetch,
    security,
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      h(headless.OnusSyncProvider, { client }, h(ui.OnusChatView)),
    );
  });

  await settle(() => allText(renderer).includes('Remote Brand'), 'remote header title applied');
  assert.equal(configFetches, 1, 'fetched once during initialize, not on every render');
  assert.ok(allText(renderer).includes('Remote welcome!'));
  assert.ok(allText(renderer).includes('Track my order'));
  assert.equal(allText(renderer).includes('Talk to a person'), false, 'remote showHandoff: false hides handoff');

  // Tapping suggested question sends it.
  const chip = renderer.root
    .findAllByType(mockReactNative.Pressable)
    .find((p) => p.findAllByType(mockReactNative.Text).some((t) => t.props.children === 'Track my order'));
  await act(async () => {
    chip.props.onPress();
  });
  await settle(() => allText(renderer).includes('Echo: Track my order'), 'suggested question sent');

  // Developer props override remote UI settings.
  await act(async () => {
    renderer.update(
      h(
        headless.OnusSyncProvider,
        { client },
        h(ui.OnusChatView, {
          title: 'Developer Override Title',
          locale: 'en',
          showHandoffControls: true,
        }),
      ),
    );
  });

  assert.ok(allText(renderer).includes('Developer Override Title'));
  assert.ok(allText(renderer).includes('Talk to a person'));
  assert.equal(configFetches, 1, 're-render does not re-fetch remote config');

  await act(async () => renderer.unmount());
});

test('SDK preserves local defaults when remote UI config is unavailable (offline fallback)', async () => {
  const { backend, security } = createHarness();
  const offlineConfigFetch = async (url, init) => {
    if (String(url).includes('/api/v1/mobile/config')) {
      return new Response(JSON.stringify({ error: { code: 'SERVER_ERROR', message: 'Unavailable' } }), { status: 503 });
    }
    return backend.fetch(url, init);
  };

  const client = new headless.OnusSyncClient({
    publicAppId: backend.app.publicAppId,
    baseUrl: 'https://api.onussync.test',
    retry: { maxRetries: 0 },
    fetch: offlineConfigFetch,
    security,
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      h(headless.OnusSyncProvider, { client }, h(ui.OnusChatView)),
    );
  });

  await settle(() => allText(renderer).includes('Start a conversation'), 'local defaults used when offline');
  assert.equal(client.getState().status, 'ready');
  assert.equal(client.getState().uiConfig, null);
  assert.ok(allText(renderer).includes('Support Chat'));

  await act(async () => renderer.unmount());
});
