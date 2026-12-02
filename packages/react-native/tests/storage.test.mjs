import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFakeBackend } from './helpers/fake-backend.mjs';
import { createFakeSecurity } from './helpers/fake-security.mjs';
import { createHarness } from './helpers/harness.mjs';

test('tokens and device identity live only in Keystore-backed secure storage', async () => {
  const { client, security } = createHarness();
  await client.initialize();

  const names = [...security.store.keys()].sort();
  assert.deepEqual(names, ['onussync.pub_app_0123456789abcdef.device', 'onussync.pub_app_0123456789abcdef.session']);
  assert.ok(security.keys.has('onussync.pub_app_0123456789abcdef.device-key'));
  assert.match(security.store.get(names[1]), /"refreshToken":"omr_/);
});

test('the SDK source never references AsyncStorage, MMKV, or other plain storage', () => {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const file of walk(new URL('../src', import.meta.url).pathname).filter((f) => /\.tsx?$/.test(f))) {
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /AsyncStorage|MMKV|localStorage|SecureStore|SharedPreferences/, file);
  }
});

test('a restarted app reuses the stored device and session without any network registration', async () => {
  const first = createHarness();
  await first.client.initialize();
  const registrations = first.backend.counters.registrations;
  const authentications = first.backend.counters.authentications;

  const restarted = createHarness({ backend: first.backend, security: first.security });
  await restarted.client.initialize();
  await restarted.client.conversations.list();

  assert.equal(first.backend.counters.registrations, registrations);
  assert.equal(first.backend.counters.authentications, authentications);
  assert.equal(restarted.client.getState().deviceRegistered, true);
});

test('a restart with an expired access token refreshes instead of re-registering', async () => {
  const first = createHarness();
  await first.client.initialize();
  first.backend.advance(20 * 60_000);

  const restarted = createHarness({ backend: first.backend, security: first.security });
  await restarted.client.initialize();

  assert.equal(first.backend.counters.refreshes, 1);
  assert.equal(first.backend.counters.registrations, 1);
});

test('corrupt or tampered stored values are discarded, not trusted, and the device re-registers', async () => {
  for (const corrupt of ['not json', '{"deviceId":"x"}', '[]', '{"deviceId":"00000000-0000-4000-8000-000000000000","keyFingerprint":"zz","baseUrl":"x","registeredAt":1}']) {
    const first = createHarness();
    await first.client.initialize();
    first.security.store.set('onussync.pub_app_0123456789abcdef.device', corrupt);

    const restarted = createHarness({ backend: first.backend, security: first.security });
    assert.equal((await restarted.client.initialize()).status, 'ready');
    assert.equal(first.backend.counters.registrations, 2, corrupt);
  }
});

test('a corrupted session blob re-authenticates with the device key, keeping the registration', async () => {
  const first = createHarness();
  await first.client.initialize();
  first.security.store.set('onussync.pub_app_0123456789abcdef.session', '{"accessToken":"stolen"}');

  const restarted = createHarness({ backend: first.backend, security: first.security });
  await restarted.client.initialize();

  assert.equal(first.backend.counters.registrations, 1);
  assert.equal(first.backend.counters.authentications, 2);
});

test('if the Keystore key is lost the stored registration is invalid and the device registers again', async () => {
  const first = createHarness();
  await first.client.initialize();
  first.security.keys.clear();

  const restarted = createHarness({ backend: first.backend, security: first.security });
  await restarted.client.initialize();

  assert.equal(first.backend.counters.registrations, 2);
});

test('pointing the SDK at a different server does not reuse the old registration', async () => {
  const first = createHarness();
  await first.client.initialize();

  const other = createHarness({ backend: createFakeBackend(), security: first.security, config: { baseUrl: 'https://staging.onussync.test' } });
  await other.client.initialize();

  assert.equal(other.backend.counters.registrations, 1);
});

test('two apps in one process never share keys or tokens', async () => {
  const security = createFakeSecurity();
  const a = createHarness({ security, backendOptions: { publicAppId: 'pub_app_aaaaaaaaaaaaaaaa' } });
  const b = createHarness({ security, backendOptions: { publicAppId: 'pub_app_bbbbbbbbbbbbbbbb' } });
  await a.client.initialize();
  await b.client.initialize();

  assert.equal(security.keys.size, 2);
  assert.equal(security.store.size, 4);
  assert.equal(a.backend.counters.registrations, 1);
  assert.equal(b.backend.counters.registrations, 1);
});

test('a secure-storage write failure for a rotated session is reported but the working session survives', async () => {
  const { client, backend, security, events } = createHarness();
  await client.initialize();
  backend.advance(20 * 60_000);
  security.control.storageWriteError = new Error('disk full');

  await client.conversations.list();

  assert.ok(events.some((e) => e.name === 'error' && e.info.code === 'STORAGE_ERROR'));
});

test('a failed rotated-session write removes the retired session blob so restart cannot replay it', async () => {
  const { client, backend, security } = createHarness();
  await client.initialize();
  backend.advance(20 * 60_000);
  security.control.storageWriteError = new Error('disk full');

  await client.conversations.list();

  const sessionKey = 'onussync.pub_app_0123456789abcdef.session';
  assert.equal(security.store.has(sessionKey), false);
  assert.equal(client.getState().hasSession, true, 'the rotated credentials remain usable in memory');

  security.control.storageWriteError = null;
  const restarted = createHarness({ backend, security });
  await restarted.client.initialize();

  assert.equal(backend.counters.refreshReuseDetected, 0);
  assert.equal(backend.counters.authentications, 2, 'the device key establishes a fresh session');
});

test('a failed device-record write aborts registration instead of leaving an unrecoverable half state', async () => {
  const { client, security } = createHarness();
  security.control.storageWriteError = new Error('keystore locked');
  await assert.rejects(client.initialize());
  assert.equal(client.getState().deviceRegistered, false);
});

test('resetDevice deletes tokens, registration and the Keystore key', async () => {
  const { client, security } = createHarness();
  await client.initialize();
  await client.resetDevice();

  assert.equal(security.store.size, 0);
  assert.equal(security.keys.size, 0);
});
