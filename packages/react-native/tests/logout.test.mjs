import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, rejectsWithCode } from './helpers/harness.mjs';

async function ready() {
  const harness = createHarness();
  await harness.client.initialize();
  return harness;
}

test('logout revokes the session on the server and deletes local tokens', async () => {
  const { client, backend, security } = await ready();
  const [session] = [...backend.sessionsById.values()];

  await client.logout();

  assert.equal(session.revoked, true);
  assert.equal(client.getState().hasSession, false);
  assert.equal(client.getState().deviceRegistered, true, 'the device stays registered');
  assert.equal(security.store.has('onussync.pub_app_0123456789abcdef.session'), false);
});

test('the revoked access token is useless afterwards, even if copied before logout', async () => {
  const { client, backend } = await ready();
  const token = backend.sessionsById.values().next().value.accessToken;
  await client.logout();

  const response = await backend.fetch('https://api.onussync.test/api/v1/mobile/conversations', { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 401);
});

test('after logout the next call transparently starts a new session on the same device', async () => {
  const { client, backend } = await ready();
  await client.logout();
  await client.conversations.list();

  assert.equal(client.getState().hasSession, true);
  assert.equal(backend.counters.registrations, 1);
  assert.equal(backend.counters.authentications, 2);
});

test('logout while the session is already dead server-side still succeeds', async () => {
  const { client, backend } = await ready();
  const [deviceId] = [...backend.devices.keys()];
  backend.revokeAllSessions(deviceId);

  await client.logout();
  assert.equal(client.getState().hasSession, false);
});

test('a logout that cannot reach the server is reported, keeps the session, and can be retried', async () => {
  const { client, backend, events } = await ready();
  backend.failNetwork(/POST \/auth\/logout$/, 99);

  const error = await rejectsWithCode(client.logout(), 'LOGOUT_INCOMPLETE');
  assert.equal(error.retryable, true);
  assert.equal(client.getState().hasSession, true, 'the user is not told they are signed out when they are not');
  assert.ok(events.some((e) => e.name === 'error' && e.info.code === 'LOGOUT_INCOMPLETE'));

  backend.clearFaults();
  await client.logout();
  assert.equal(client.getState().hasSession, false);
});

test('force logout clears local state even when the server is unreachable', async () => {
  const { client, backend, security } = await ready();
  backend.failNetwork(/POST \/auth\/logout$/, 99);

  await client.logout({ force: true });

  assert.equal(client.getState().hasSession, false);
  assert.equal(security.store.has('onussync.pub_app_0123456789abcdef.session'), false);
});

test('logoutAll revokes every session of the device and reports the count', async () => {
  const first = await ready();
  const { client, backend } = first;
  // A second session on the same device (for example created before an app data glitch).
  const second = createHarness({ backend, security: first.security });
  await second.client.initialize();
  await client.conversations.list();

  const device = [...backend.devices.keys()][0];
  const extra = await backend.fetch('https://api.onussync.test/api/v1/mobile/auth/challenges', { method: 'POST', body: JSON.stringify({ publicAppId: backend.app.publicAppId, deviceId: device }) });
  assert.equal(extra.status, 201);

  const revoked = await client.logoutAll();
  assert.ok(revoked >= 1);
  assert.ok([...backend.sessionsById.values()].every((s) => s.revoked));
  assert.equal(client.getState().hasSession, false);
});

test('listSessions marks the current session; revoking another session works; revoking the current one clears local tokens', async () => {
  const { client, backend, events } = await ready();
  const [deviceId] = [...backend.devices.keys()];
  backend.sessionsById.set('99999999-9999-4999-8999-999999999999', { id: '99999999-9999-4999-8999-999999999999', deviceId, revoked: false, refreshExpiresAt: backend.now.value + 1000, retired: new Set() });

  const sessions = await client.listSessions();
  assert.equal(sessions.length, 2);
  const current = sessions.find((s) => s.current);
  const other = sessions.find((s) => !s.current);

  await client.revokeSession(other.sessionId);
  assert.equal((await client.listSessions()).length, 1);
  await rejectsWithCode(client.revokeSession('88888888-8888-4888-8888-888888888888'), 'NOT_FOUND');
  await rejectsWithCode(client.revokeSession('nope'), 'VALIDATION_ERROR');

  await client.revokeSession(current.sessionId);
  assert.equal(client.getState().hasSession, false);
  assert.ok(events.some((e) => e.name === 'sessionEnded' && e.info.reason === 'session_revoked'));
});

test('resetDevice makes a best-effort logout, wipes local state and allows a clean re-registration', async () => {
  const { client, backend } = await ready();
  const [session] = [...backend.sessionsById.values()];

  await client.resetDevice();

  assert.equal(session.revoked, true);
  assert.equal(client.getState().status, 'uninitialized');
  assert.equal((await client.initialize()).status, 'ready');
  assert.equal(backend.counters.registrations, 2);
});
