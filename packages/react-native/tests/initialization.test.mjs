import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OnusSyncClient, OnusSyncError } from '../dist/index.js';
import { BASE_URL, createHarness, eventNames, rejectsWithCode } from './helpers/harness.mjs';

const valid = { publicAppId: 'pub_app_0123456789abcdef', baseUrl: BASE_URL };

test('configuration is validated eagerly with clear errors', () => {
  const cases = [
    [{ ...valid, publicAppId: 'short' }, /publicAppId/],
    [{ ...valid, baseUrl: 'not a url' }, /baseUrl/],
    [{ ...valid, baseUrl: 'http://api.example.com' }, /https/],
    [{ ...valid, baseUrl: 'https://user:pw@api.example.com' }, /credentials/],
    [{ ...valid, baseUrl: 'https://api.example.com?x=1' }, /query/],
    [{ ...valid, timeoutMs: 5 }, /timeoutMs/],
    [{ ...valid, retry: { maxRetries: 50 } }, /maxRetries/],
    [{ ...valid, playIntegrityCloudProjectNumber: 'abc' }, /project number/],
  ];

  for (const [config, pattern] of cases) {
    assert.throws(() => new OnusSyncClient(config), (error) => error instanceof OnusSyncError && error.code === 'INVALID_CONFIG' && pattern.test(error.message));
  }
});

test('http is allowed only with the explicit development flag; a trailing slash is normalized', () => {
  assert.doesNotThrow(() => new OnusSyncClient({ ...valid, baseUrl: 'http://10.0.2.2:3000', allowInsecureHttp: true }));
  assert.doesNotThrow(() => new OnusSyncClient({ ...valid, baseUrl: 'https://api.example.com/' }));
});

test('initialize registers the device, authenticates, and reports ready', async () => {
  const { client, backend, events } = createHarness();
  assert.equal(client.getState().status, 'uninitialized');

  const state = await client.initialize();

  assert.equal(state.status, 'ready');
  assert.equal(state.deviceRegistered, true);
  assert.equal(state.hasSession, true);
  assert.equal(state.identified, false);
  assert.equal(backend.counters.registrations, 1);
  assert.equal(backend.counters.authentications, 1);
  assert.deepEqual(eventNames(events), ['deviceRegistered', 'sessionStarted']);
  const statuses = events.filter((e) => e.name === 'state').map((e) => e.info.status).filter((status, i, all) => status !== all[i - 1]);
  assert.deepEqual(statuses, ['initializing', 'ready']);
});

test('initialize is idempotent and concurrent calls share one registration', async () => {
  const { client, backend } = createHarness();

  await Promise.all([client.initialize(), client.initialize(), client.initialize()]);
  await client.initialize();

  assert.equal(backend.counters.registrations, 1);
  assert.equal(backend.counters.authentications, 1);
});

test('a first launch with no network fails cleanly, then recovers on retry', async () => {
  const { client, backend } = createHarness();
  backend.failNetwork(/installations\/challenges/, 10);

  const error = await rejectsWithCode(client.initialize(), 'NETWORK_ERROR');
  assert.equal(error.retryable, true);
  assert.equal(client.getState().status, 'error');
  assert.equal(client.getState().error.code, 'NETWORK_ERROR');

  backend.clearFaults();
  assert.equal((await client.initialize()).status, 'ready');
  assert.equal(backend.counters.registrations, 1);
});

test('without the native module, initialize reports NATIVE_MODULE_UNAVAILABLE instead of crashing', async () => {
  const client = new OnusSyncClient(valid);
  await rejectsWithCode(client.initialize(), 'NATIVE_MODULE_UNAVAILABLE');
  assert.equal(client.getState().status, 'error');
});

test('a throwing host callback never breaks the SDK', async () => {
  const { makeClient } = createHarness();
  const client = makeClient({ callbacks: { onStateChange: () => { throw new Error('boom'); }, onError: () => { throw new Error('boom'); } } });
  assert.equal((await client.initialize()).status, 'ready');
});

test('subscribe notifies on state changes and stops after unsubscribe', async () => {
  const { client } = createHarness();
  let calls = 0;
  const unsubscribe = client.subscribe(() => { calls += 1; });
  await client.initialize();
  assert.ok(calls >= 2);
  unsubscribe();
  const seen = calls;
  await client.logout();
  assert.equal(calls, seen);
});

test('calls made before initialize still work: the first request initializes lazily', async () => {
  const { client, backend } = createHarness();
  const conversation = await client.conversations.create();
  assert.match(conversation.id, /^[0-9a-f-]{36}$/);
  assert.equal(backend.counters.registrations, 1);
});
