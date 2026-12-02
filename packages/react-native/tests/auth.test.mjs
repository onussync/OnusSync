import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, eventNames, rejectsWithCode } from './helpers/harness.mjs';

const MINUTE = 60_000;

test('the access token is reused until shortly before it expires, then refreshed with rotation', async () => {
  const { client, backend, events } = createHarness();
  await client.initialize();
  await client.conversations.list();
  await client.conversations.list();
  assert.equal(backend.counters.refreshes, 0);

  const tokenBefore = backend.requestsTo('GET /conversations')[0].headers.get('authorization');
  backend.advance(14 * MINUTE + 45_000); // inside the 30 s refresh skew of a 15 min token
  await client.conversations.list();

  assert.equal(backend.counters.refreshes, 1);
  const tokenAfter = backend.requestsTo('GET /conversations').at(-1).headers.get('authorization');
  assert.notEqual(tokenAfter, tokenBefore);
  assert.ok(eventNames(events).includes('sessionRefreshed'));
});

test('refresh sends only the refresh token and publicAppId, and the rotated pair replaces the old one in secure storage', async () => {
  const { client, backend, security } = createHarness();
  await client.initialize();
  const before = JSON.parse([...security.store.entries()].find(([k]) => k.endsWith('.session'))[1]);

  backend.advance(20 * MINUTE);
  await client.conversations.list();

  const [refresh] = backend.requestsTo('POST /auth/sessions/refresh');
  assert.deepEqual(Object.keys(refresh.body).sort(), ['publicAppId', 'refreshToken']);
  assert.equal(refresh.body.refreshToken, before.refreshToken);
  assert.equal(refresh.headers.get('x-refresh-operation-id'), before.refreshOperationId);
  assert.equal(refresh.headers.get('authorization'), null);

  const after = JSON.parse([...security.store.entries()].find(([k]) => k.endsWith('.session'))[1]);
  assert.notEqual(after.refreshToken, before.refreshToken);
  assert.notEqual(after.accessToken, before.accessToken);
  assert.equal(after.sessionId, before.sessionId);
});

test('concurrent requests with an expired token trigger exactly one refresh', async () => {
  const { client, backend } = createHarness();
  await client.initialize();
  backend.advance(20 * MINUTE);

  await Promise.all(Array.from({ length: 8 }, () => client.conversations.list()));

  assert.equal(backend.counters.refreshes, 1);
  assert.equal(backend.counters.refreshReuseDetected, 0);
});

test('a token the server rejects early (clock skew) is refreshed once and the call retried transparently', async () => {
  const { client, backend } = createHarness();
  await client.initialize();
  // The server's clock moves past expiry but the client's does not.
  const lateBackend = backend;
  const sessions = [...lateBackend.sessionsById.values()];
  sessions[0].accessExpiresAt = backend.now.value - 1;

  const page = await client.conversations.list();

  assert.deepEqual(page.conversations, []);
  assert.equal(backend.counters.refreshes, 1);
  assert.equal(backend.requestsTo('GET /conversations').length, 2);
});

test('an expired refresh token falls back to device authentication with a fresh signature', async () => {
  const { client, backend } = createHarness();
  await client.initialize();
  backend.advance(31 * 86_400_000);

  await client.conversations.list();

  assert.equal(backend.counters.refreshes, 0);
  assert.equal(backend.counters.authentications, 2);
});

test('refresh-token reuse is contained: the replayed token is rejected and the SDK recovers via device authentication', async () => {
  const { client, backend, security } = createHarness();
  await client.initialize();
  const stale = JSON.parse([...security.store.entries()].find(([k]) => k.endsWith('.session'))[1]);
  backend.advance(20 * MINUTE);
  await client.conversations.list(); // rotates once

  // An attacker (or a stale copy) replays the retired refresh token.
  const replay = await backend.fetch('https://api.onussync.test/api/v1/mobile/auth/sessions/refresh', {
    method: 'POST',
    headers: { 'X-Refresh-Operation-Id': '99999999-9999-4999-8999-999999999999' },
    body: JSON.stringify({ publicAppId: backend.app.publicAppId, refreshToken: stale.refreshToken }),
  });
  assert.equal(replay.status, 401);
  assert.equal(backend.counters.refreshReuseDetected, 1);

  // The server revoked the family; the legitimate app silently re-authenticates and carries on.
  const page = await client.conversations.list();
  assert.deepEqual(page.conversations, []);
  assert.equal(backend.counters.authentications, 2);
});

test('a refresh that fails on the network keeps the stored session and succeeds on the next attempt', async () => {
  const { client, backend } = createHarness();
  await client.initialize();
  backend.advance(20 * MINUTE);
  backend.failNetwork(/auth\/sessions\/refresh/, 1);

  await rejectsWithCode(client.conversations.list(), 'NETWORK_ERROR');
  assert.equal(client.getState().hasSession, true);
  assert.equal(backend.requestsTo('POST /auth/sessions/refresh').length, 1, 'refresh must never be auto-retried (it rotates a one-time token)');

  await client.conversations.list();
  assert.equal(backend.counters.refreshes, 1);
});

test('a lost refresh response is recovered by replaying the same operation ID and token pair', async () => {
  const { client, backend, security } = createHarness();
  await client.initialize();
  backend.advance(20 * MINUTE);
  backend.dropResponse(/auth\/sessions\/refresh/, 1);

  await rejectsWithCode(client.conversations.list(), 'NETWORK_ERROR');
  const pending = JSON.parse([...security.store.entries()].find(([k]) => k.endsWith('.session'))[1]);
  assert.ok(pending.refreshOperationId);

  await client.conversations.list();
  const attempts = backend.requestsTo('POST /auth/sessions/refresh');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].headers.get('x-refresh-operation-id'), attempts[1].headers.get('x-refresh-operation-id'));
  assert.equal(attempts[0].body.refreshToken, attempts[1].body.refreshToken);
  assert.equal(backend.counters.refreshes, 1);
  assert.equal(backend.counters.refreshReuseDetected, 0);
});

test('same operation ID replays the identical refresh response; an expired replay window refuses it', async () => {
  const { client, backend, security } = createHarness();
  await client.initialize();
  const first = JSON.parse([...security.store.entries()].find(([k]) => k.endsWith('.session'))[1]);
  backend.advance(20 * MINUTE);
  await client.conversations.list();
  const rotated = JSON.parse([...security.store.entries()].find(([k]) => k.endsWith('.session'))[1]);
  const headers = { 'X-Refresh-Operation-Id': first.refreshOperationId };
  const body = JSON.stringify({ publicAppId: backend.app.publicAppId, refreshToken: first.refreshToken });
  const replay = await backend.fetch('https://api.onussync.test/api/v1/mobile/auth/sessions/refresh', { method: 'POST', headers, body });
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).session, {
    sessionId: rotated.sessionId, tokenType: 'Bearer', accessToken: rotated.accessToken,
    accessTokenExpiresAt: new Date(rotated.accessTokenExpiresAt).toISOString(), refreshToken: rotated.refreshToken,
    refreshTokenExpiresAt: new Date(rotated.refreshTokenExpiresAt).toISOString(), refreshOperationId: rotated.refreshOperationId,
  });

  backend.advance(61_000);
  const expired = await backend.fetch('https://api.onussync.test/api/v1/mobile/auth/sessions/refresh', { method: 'POST', headers, body });
  assert.equal(expired.status, 401);
  assert.equal(backend.counters.refreshReuseDetected, 0, 'a matching late retry is expired, not theft');
});

test('a session revoked server-side is replaced by a new one without user action', async () => {
  const { client, backend } = createHarness();
  await client.initialize();
  const [deviceId] = [...backend.devices.keys()];
  backend.revokeAllSessions(deviceId);

  await client.conversations.list();

  assert.equal(backend.counters.authentications, 2);
});

test('a revoked device ends in the revoked state, stops calling the server, and recovers only through resetDevice()', async () => {
  const { client, backend, events } = createHarness();
  await client.initialize();
  const [deviceId] = [...backend.devices.keys()];
  backend.revokeDevice(deviceId);

  await rejectsWithCode(client.conversations.list(), 'DEVICE_NOT_AUTHORIZED');
  assert.equal(client.getState().status, 'revoked');
  assert.equal(client.getState().hasSession, false);
  assert.ok(events.some((e) => e.name === 'sessionEnded' && e.info.reason === 'device_revoked'));

  const calls = backend.log.length;
  await rejectsWithCode(client.conversations.list(), 'DEVICE_NOT_AUTHORIZED');
  assert.equal(backend.log.length, calls, 'no further network calls while revoked');

  await client.resetDevice();
  assert.equal(client.getState().status, 'uninitialized');
  assert.equal((await client.initialize()).status, 'ready');
  assert.equal(backend.counters.registrations, 2);
});

test('a suspended tenant and a disabled app are reported as unavailable and recover when service resumes', async () => {
  const { client, backend } = createHarness();
  await client.initialize();

  backend.tenant.suspended = true;
  const suspended = await rejectsWithCode(client.conversations.list(), 'TENANT_SUSPENDED');
  assert.equal(suspended.retryable, false);
  assert.equal(client.getState().status, 'unavailable');

  backend.tenant.suspended = false;
  await client.conversations.list();
  assert.equal(client.getState().status, 'ready');

  backend.app.disabled = true;
  await rejectsWithCode(client.conversations.list(), 'APP_DISABLED');
  assert.equal(client.getState().status, 'unavailable');
  assert.equal(client.getState().deviceRegistered, true, 'a disabled app does not wipe the device identity');
});

test('maintenance mode is retried with the server-provided delay, then surfaced', async () => {
  const { makeClient, backend, sleeps } = createHarness();
  const client = makeClient({ retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 10_000 } });
  await client.initialize();
  backend.failWith(/GET \/conversations$/, 503, 'PLATFORM_MAINTENANCE', 5, { 'Retry-After': '3' });

  const error = await rejectsWithCode(client.conversations.list(), 'MAINTENANCE');
  assert.equal(error.retryable, true);
  assert.equal(error.retryAfterSeconds, 3);
  assert.deepEqual(sleeps, [3000, 3000]);

  // A huge Retry-After is capped so a bad value cannot stall the app.
  sleeps.length = 0;
  backend.clearFaults();
  backend.failWith(/GET \/conversations$/, 503, 'PLATFORM_MAINTENANCE', 5, { 'Retry-After': '900' });
  await rejectsWithCode(client.conversations.list(), 'MAINTENANCE');
  assert.deepEqual(sleeps, [10_000, 10_000]);
});
