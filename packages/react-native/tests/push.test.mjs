// Mobile 11 SDK tests. FCM is replaced by a scriptable fake bridge (tests/helpers/fake-push.mjs)
// and the server by the in-memory fake backend; nothing here talks to real Firebase.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  NOTIFICATION_CHANNEL_ID, OnusSyncClient, buildConversationDeepLink, createFirebaseMessaging, parseConversationDeepLink, parseNotificationData,
} from '../dist/index.js';
import { createHarness, eventNames, rejectsWithCode } from './helpers/harness.mjs';

const payload = (conversationId, type = 'handoff_reply') => ({ messageId: `m-${randomUUID()}`, data: { onussync: '1', type, conversationId } });

async function ready(options) {
  const harness = createHarness(options);
  await harness.client.initialize();
  return harness;
}
const onlyToken = (backend) => [...backend.pushTokens.values()][0];

test('enable: asks permission, registers the FCM token for this device, and creates the channel', async () => {
  const { client, push, backend, events } = await ready();
  const result = await client.push.enable({ appVersionName: '1.2.3' });

  assert.equal(result.status, 'enabled');
  assert.deepEqual(result.preferences, { handoffReplies: true, handoffStatus: true, conversationUpdates: true });
  assert.equal(push.calls.requestPermission, 1);
  assert.equal(push.calls.ensureChannel, 1);
  assert.equal(onlyToken(backend).token, push.state.token);
  assert.equal(client.push.isEnabled, true);
  assert.ok(eventNames(events).includes('pushTokenRegistered'));
  const put = backend.requestsTo('PUT /push/token')[0];
  assert.deepEqual(Object.keys(put.body).sort(), ['appVersionName', 'token'], 'no tenant, device, or customer identifiers are ever sent');
  assert.match(put.headers.get('authorization'), /^Bearer oma_/);
  assert.equal(NOTIFICATION_CHANNEL_ID, 'onussync_conversations');
});

test('permission denied: no token is requested and nothing reaches the server', async () => {
  const { client, push, backend, events } = await ready({ pushOptions: { promptResult: 'denied' } });
  const result = await client.push.enable();

  assert.deepEqual(result, { status: 'permission_denied', permission: 'denied' });
  assert.equal(push.calls.getToken, 0);
  assert.equal(backend.requestsTo('PUT /push/token').length, 0);
  assert.equal(client.push.isEnabled, false);
  assert.ok(events.some((e) => e.name === 'pushPermissionChanged' && e.info.permission === 'denied'));
  // The conversation features are unaffected.
  assert.equal((await client.conversations.create()).status, 'active');
});

test('permission previously denied: enable does not re-prompt when requestPermission is false', async () => {
  const { client, push } = await ready({ pushOptions: { permission: 'denied' } });

  assert.equal((await client.push.enable({ requestPermission: false })).status, 'permission_denied');
  assert.equal(push.calls.requestPermission, 0);
  // Already granted skips the prompt entirely.
  const granted = await ready({ pushOptions: { permission: 'granted' } });
  assert.equal((await granted.client.push.enable()).status, 'enabled');
  assert.equal(granted.push.calls.requestPermission, 0);
});

test('token refresh is synchronized, in order, and a failed sync is retried on the next sync()', async () => {
  const { client, push, backend } = await ready();
  await client.push.enable();
  const first = push.state.token;

  const second = push.rotateToken();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(onlyToken(backend).token, second);
  assert.notEqual(second, first);
  assert.equal(backend.pushTokens.size, 1, 'rotation replaces the registration');

  // Offline during a refresh: nothing is lost, and the next sync registers the new token.
  backend.failNetwork(/PUT \/push\/token$/, 10);
  const third = push.rotateToken();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(onlyToken(backend).token, second, 'server still has the previous token');
  backend.clearFaults();
  await client.push.sync();
  assert.equal(onlyToken(backend).token, third);

  // Preferences survive rotation on the server and are not resent.
  const body = backend.requestsTo('PUT /push/token').at(-1).body;
  assert.equal(body.preferences, undefined);
});

test('refresh events are ignored when push is not enabled (no registration for a signed-out device)', async () => {
  const { client, push, backend } = await ready();
  await client.push.listen();
  push.rotateToken();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.requestsTo('PUT /push/token').length, 0);
});

test('notification received and opened: validated, normalized, and delivered to callbacks and subscribers', async () => {
  const { client, push, events } = await ready();
  await client.push.enable();
  const conversationId = randomUUID();
  const opened = [];
  const received = [];
  client.push.subscribe('opened', (n) => opened.push(n));
  client.push.subscribe('received', (n) => received.push(n));
  client.push.subscribe('opened', () => { throw new Error('a throwing listener must not break others'); });

  push.emitForeground(payload(conversationId));
  push.emitOpened(payload(conversationId.toUpperCase(), 'handoff_status'));

  assert.deepEqual(received, [{ type: 'handoff_reply', conversationId, deepLink: `shopapp://conversations/${conversationId}`, foreground: true }]);
  assert.deepEqual(opened, [{ type: 'handoff_status', conversationId, deepLink: `shopapp://conversations/${conversationId}`, foreground: false }]);
  assert.ok(events.some((e) => e.name === 'notificationReceived'));
  assert.ok(events.some((e) => e.name === 'notificationOpened'));
});

test('forged, foreign and malformed payloads are ignored', async () => {
  const { client, push, events } = await ready();
  await client.push.enable();
  const seen = [];
  client.push.subscribe('opened', (n) => seen.push(n));
  client.push.subscribe('received', (n) => seen.push(n));
  const id = randomUUID();

  for (const message of [
    null, {}, { data: null }, { data: {} },
    { data: { type: 'handoff_reply', conversationId: id } },                                  // no contract marker
    { data: { onussync: '2', type: 'handoff_reply', conversationId: id } },                    // wrong version
    { data: { onussync: '1', type: 'steal_tokens', conversationId: id } },                    // unknown type
    { data: { onussync: '1', type: 'handoff_reply', conversationId: 'not-a-uuid' } },
    { data: { onussync: '1', type: 'handoff_reply', conversationId: `${id}/../../etc` } },
    { data: { onussync: '1', type: 'handoff_reply', conversationId: 42 } },
    { data: { firebase: 'something else entirely' } },
  ]) {
    push.emitOpened(message);
    push.emitForeground(message);
  }

  assert.deepEqual(seen, []);
  assert.ok(!events.some((e) => e.name === 'notificationOpened' || e.name === 'notificationReceived'));
});

test('cold start: the notification that launched the app is delivered once, even without a session', async () => {
  const conversationId = randomUUID();
  const message = payload(conversationId);
  const { client, push } = createHarness({ pushOptions: { permission: 'granted', initial: message } });
  const opened = [];
  client.push.subscribe('opened', (n) => opened.push(n));

  await client.push.listen();
  await client.push.listen();
  push.emitOpened(message); // the same tap reported again by the opened-app event

  assert.equal(opened.length, 1);
  assert.equal(opened[0].conversationId, conversationId);
  assert.equal(client.getState().hasSession, false, 'handling a tap needs no network');
});

test('the full handoff flow: push arrives, the app opens the conversation and fetches the reply securely', async () => {
  const { client, push, backend } = await ready();
  await client.push.enable();
  const conversation = await client.conversations.create();
  await client.conversations.requestHandoff(conversation.id, 'Need a person');

  backend.operatorReply(conversation.id, 'Hi, Priya here. Your code is 4242.');
  assert.equal(backend.pushOutbox.length, 1);
  const [{ token, data }] = backend.pushOutbox;
  assert.equal(token, push.state.token, 'the push is addressed to this device');
  assert.ok(!JSON.stringify(data).includes('Priya') && !JSON.stringify(data).includes('4242'), 'the push carries no message text');

  const opened = [];
  client.push.subscribe('opened', (n) => opened.push(n));
  push.emitOpened({ messageId: 'x1', data });
  assert.equal(opened[0].conversationId, conversation.id);

  const page = await client.conversations.listMessages(opened[0].conversationId);
  assert.deepEqual(page.messages.map((m) => [m.role, m.content]), [['operator', 'Hi, Priya here. Your code is 4242.']]);
  assert.match(backend.requestsTo(`GET /conversations/${conversation.id}/messages`)[0].headers.get('authorization'), /^Bearer oma_/);

  // A forged conversation ID in a push cannot expose another customer's data: the server refuses.
  const other = createHarness();
  await other.client.initialize();
  const foreign = await other.client.conversations.create();
  await rejectsWithCode(client.conversations.listMessages(foreign.id), 'NOT_FOUND');
});

test('preferences: set through the SDK and respected by the server; unregistered devices get NOT_FOUND', async () => {
  const { client, backend } = await ready();
  await rejectsWithCode(client.push.setPreferences({ handoffReplies: false }), 'NOT_FOUND');
  await client.push.enable({ preferences: { handoffStatus: false } });
  assert.deepEqual(onlyToken(backend).preferences, { handoffReplies: true, handoffStatus: false, conversationUpdates: true });

  const updated = await client.push.setPreferences({ handoffReplies: false });
  assert.deepEqual(updated, { handoffReplies: false, handoffStatus: false, conversationUpdates: true });
  const conversation = await client.conversations.create();
  backend.operatorReply(conversation.id, 'hello');
  assert.equal(backend.pushOutbox.length, 0, 'no push for a turned-off preference');
  assert.deepEqual((await client.push.getRegistration()).preferences, updated);
  await assert.rejects(client.push.setPreferences({}), { code: 'VALIDATION_ERROR' });
});

test('logout unregisters the token, deletes the local FCM token, and stops events', async () => {
  const { client, push, backend } = await ready();
  await client.push.enable();
  const oldToken = push.state.token;
  const opened = [];
  client.push.subscribe('opened', (n) => opened.push(n));

  await client.logout();

  assert.equal(backend.pushTokens.size, 0, 'the server removed the token with the session');
  assert.equal(push.calls.deleteToken, 1, 'the next user of this phone gets a different FCM token');
  assert.equal(client.push.isEnabled, false);
  assert.deepEqual(push.listenerCounts(), { refresh: 0, foreground: 0, opened: 0 });
  push.emitOpened(payload(randomUUID()));
  assert.deepEqual(opened, []);
  // A new session does not silently re-register: the app opts in again.
  await client.conversations.list();
  assert.equal(backend.pushTokens.size, 0);
  assert.equal((await client.push.enable()).status, 'enabled');
  assert.notEqual(onlyToken(backend).token, oldToken);
});

test('logoutAll, resetDevice and a revoked device all clear push state', async () => {
  const a = await ready();
  await a.client.push.enable();
  await a.client.logoutAll();
  assert.equal(a.backend.pushTokens.size, 0);
  assert.equal(a.client.push.isEnabled, false);

  const b = await ready();
  await b.client.push.enable();
  await b.client.resetDevice();
  assert.equal(b.client.push.isEnabled, false);
  assert.ok(b.push.calls.deleteToken >= 1);

  const c = await ready();
  await c.client.push.enable();
  const [deviceId] = [...c.backend.devices.keys()];
  c.backend.revokeDevice(deviceId);
  assert.equal(c.backend.pushTokens.size, 0, 'the server dropped the token when the device was revoked');
  await rejectsWithCode(c.client.conversations.list(), 'DEVICE_NOT_AUTHORIZED');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(c.client.push.isEnabled, false);
  assert.ok(c.push.calls.deleteToken >= 1);
});

test('disable removes the server registration and the local token but keeps the session', async () => {
  const { client, push, backend } = await ready();
  await client.push.enable();
  await client.push.disable();

  assert.equal(backend.pushTokens.size, 0);
  assert.equal(push.calls.deleteToken, 1);
  assert.equal(client.getState().hasSession, true);
  assert.equal(client.push.isEnabled, false);

  // A failed disable keeps push enabled so the app can retry; a registered token never looks off.
  await client.push.enable();
  backend.failNetwork(/DELETE \/push\/token$/, 10);
  await assert.rejects(client.push.disable());
  assert.equal(client.push.isEnabled, true);
});

test('session expiry: an expired access token is refreshed transparently for push calls', async () => {
  const { client, backend } = await ready();
  await client.push.enable();
  backend.advance(20 * 60_000);
  await client.push.sync();

  assert.equal(backend.counters.refreshes, 1);
  assert.equal(backend.pushTokens.size, 1);

  // The refresh token itself expires: the device authenticates again and push re-registers.
  backend.advance(40 * 86_400_000);
  const sessionsBefore = backend.counters.authentications;
  await client.push.sync();
  assert.equal(backend.counters.authentications, sessionsBefore + 1);
  assert.equal(backend.pushTokens.size, 1);
});

test('a session that restarts re-registers a token the server dropped (for example one FCM rejected)', async () => {
  const { client, backend } = await ready();
  await client.push.enable();
  backend.pushTokens.clear(); // server removed it after an FCM UNREGISTERED response
  const before = backend.counters.pushRegistrations;

  await client.push.sync();

  assert.equal(backend.counters.pushRegistrations, before + 1);
  assert.equal(backend.pushTokens.size, 1);
});

test('permission revoked in system settings: sync disables push and tells the server', async () => {
  const { client, push, backend } = await ready();
  await client.push.enable();
  push.state.permission = 'denied';

  await client.push.sync();

  assert.equal(client.push.isEnabled, false);
  assert.equal(backend.pushTokens.size, 0);
});

test('the FCM token never reaches storage, logs or state, only the authenticated PUT body', async () => {
  const { client, push, security, backend, events } = await ready();
  const logged = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...args) => logged.push(args.join(' '));
  try {
    await client.push.enable();
    push.rotateToken();
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    Object.assign(console, original);
  }
  const tokens = [...backend.requestsTo('PUT /push/token').map((r) => r.body.token)];

  assert.equal(tokens.length, 2);
  for (const token of tokens) {
    assert.ok(![...security.store.values()].some((value) => value.includes(token)), 'not in secure storage');
    assert.ok(!logged.some((line) => line.includes(token)), 'not logged');
    assert.ok(!JSON.stringify(events).includes(token), 'not in callbacks');
    assert.ok(!JSON.stringify(client.getState()).includes(token), 'not in state');
  }
});

test('enable surfaces a missing Firebase module and token failures as PUSH_UNAVAILABLE', async () => {
  const noMessaging = new OnusSyncClient({
    publicAppId: 'pub_app_0123456789abcdef', baseUrl: 'https://api.onussync.test', fetch: createHarness().backend.fetch,
    security: createHarness().security,
  });
  await rejectsWithCode(noMessaging.push.enable(), 'PUSH_UNAVAILABLE');

  const { client, push } = await ready({ pushOptions: { permission: 'granted' } });
  push.state.getTokenError = new Error('SERVICE_NOT_AVAILABLE');
  const error = await rejectsWithCode(client.push.enable(), 'PUSH_UNAVAILABLE');
  assert.equal(error.retryable, true);
  assert.ok(!error.message.includes('SERVICE_NOT_AVAILABLE'), 'library error details are not leaked into the message');
});

test('server-side conflicts and tenant state map to stable SDK errors', async () => {
  const { client, backend } = await ready();
  backend.failWith(/PUT \/push\/token$/, 409, 'PUSH_TOKEN_CONFLICT', 1);
  await rejectsWithCode(client.push.enable(), 'CONFLICT');
  backend.tenant.suspended = true;
  await rejectsWithCode(client.push.enable(), 'TENANT_SUSPENDED');
  backend.tenant.suspended = false;
  backend.app.disabled = true;
  await rejectsWithCode(client.push.enable(), 'APP_DISABLED');
});

test('deep link helpers are strict', () => {
  const id = randomUUID();
  assert.equal(buildConversationDeepLink('shopapp', id), `shopapp://conversations/${id}`);
  assert.equal(parseConversationDeepLink(`shopapp://conversations/${id}`), id);
  assert.equal(parseConversationDeepLink(`shopapp://conversations/${id.toUpperCase()}`, 'shopapp'), id);
  for (const bad of [
    `other://conversations/${id}`, `shopapp://conversations/${id}/extra`, `shopapp://conversations/${id}?x=1`, `shopapp://conversations/not-a-uuid`,
    `shopapp://conversation/${id}`, `https://conversations/${id}`, `javascript://conversations/${id}`, `shopapp:conversations/${id}`, '', null, 42, 'x'.repeat(500),
  ]) {
    assert.equal(parseConversationDeepLink(bad, 'shopapp'), null, String(bad));
  }
  assert.throws(() => buildConversationDeepLink('https', id));
  assert.throws(() => buildConversationDeepLink('shopapp', 'x'));
  assert.equal(parseNotificationData({ data: { onussync: '1', type: 'handoff_reply', conversationId: id } }, { deepLinkScheme: null, foreground: false }).deepLink, null);
});

test('configuration: deepLinkScheme must be a safe custom scheme', () => {
  const base = { publicAppId: 'pub_app_0123456789abcdef', baseUrl: 'https://api.onussync.test' };
  for (const scheme of ['https', 'javascript', 'Bad Scheme', '1abc', 'a', 'intent']) {
    assert.throws(() => new OnusSyncClient({ ...base, deepLinkScheme: scheme }), { code: 'INVALID_CONFIG' }, scheme);
  }
  assert.doesNotThrow(() => new OnusSyncClient({ ...base, deepLinkScheme: 'my-shop' }));
});

function stubFirebase(overrides = {}) {
  const log = [];
  return {
    log,
    module: {
      getMessaging: () => 'messaging-instance',
      getToken: async (m) => { assert.equal(m, 'messaging-instance'); return 't'.repeat(30); },
      deleteToken: async () => { log.push('delete'); },
      onTokenRefresh: () => { log.push('refresh'); return () => log.push('off-refresh'); },
      onMessage: (_m, listener) => { listener({ data: { a: '1' } }); return () => undefined; },
      onNotificationOpenedApp: () => () => undefined,
      getInitialNotification: async () => null,
      hasPermission: async () => 1,
      ...overrides,
    },
  };
}
const permissionBridge = (apiLevel, { granted = false, result = 'granted' } = {}) => {
  const state = { granted, prompts: 0 };
  return {
    state,
    bridge: {
      apiLevel,
      check: async () => state.granted,
      request: async () => { state.prompts += 1; if (result === 'granted') state.granted = true; return result; },
    },
  };
};

test('the Firebase adapter: Android 13+ prompts through PermissionsAndroid (RNFB never prompts on Android)', async () => {
  const { module } = stubFirebase();
  const granted = permissionBridge(34);
  const bridge = createFirebaseMessaging({ firebase: module, permissions: granted.bridge });

  assert.equal(await bridge.getPermission(), 'undetermined');
  assert.equal(await bridge.requestPermission(), 'granted');
  assert.equal(granted.state.prompts, 1);
  assert.equal(await bridge.requestPermission(), 'granted');
  assert.equal(granted.state.prompts, 1, 'no second prompt once granted');

  const denied = permissionBridge(34, { result: 'denied' });
  assert.equal(await createFirebaseMessaging({ firebase: module, permissions: denied.bridge }).requestPermission(), 'denied');
  const blocked = permissionBridge(34, { result: 'never_ask_again' });
  assert.equal(await createFirebaseMessaging({ firebase: module, permissions: blocked.bridge }).requestPermission(), 'denied');

  // Notifications switched off in system settings count as not granted even if the permission is held.
  const off = permissionBridge(34, { granted: true });
  assert.equal(await createFirebaseMessaging({ firebase: stubFirebase({ hasPermission: async () => 0 }).module, permissions: off.bridge }).getPermission(), 'undetermined');
});

test('the Firebase adapter: before Android 13 there is no prompt, only the system-settings switch', async () => {
  const old = permissionBridge(31);
  const on = createFirebaseMessaging({ firebase: stubFirebase().module, permissions: old.bridge });
  assert.equal(await on.getPermission(), 'granted');
  assert.equal(await on.requestPermission(), 'granted');
  assert.equal(old.state.prompts, 0);
  const off = createFirebaseMessaging({ firebase: stubFirebase({ hasPermission: async () => 0 }).module, permissions: old.bridge });
  assert.equal(await off.requestPermission(), 'denied');
  assert.equal(old.state.prompts, 0);
});

test('the Firebase adapter wires the modular API through one messaging instance', async () => {
  const { module, log } = stubFirebase();
  const bridge = createFirebaseMessaging({ firebase: module, permissions: permissionBridge(34).bridge, ensureChannel: async () => { log.push('channel'); } });
  const messages = [];

  assert.equal((await bridge.getToken()).length, 30);
  bridge.onForegroundMessage((m) => messages.push(m));
  assert.deepEqual(messages, [{ data: { a: '1' } }]);
  bridge.onTokenRefresh(() => undefined)();
  await bridge.deleteToken();
  await bridge.ensureChannel();
  assert.deepEqual(log, ['refresh', 'off-refresh', 'delete', 'channel']);
  // Without the library installed the failure is explicit, not a crash.
  await rejectsWithCode(createFirebaseMessaging({ permissions: permissionBridge(34).bridge }).getToken(), 'PUSH_UNAVAILABLE');
});
