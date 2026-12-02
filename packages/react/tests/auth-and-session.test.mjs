import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, rejectsWithCode } from './helpers/harness.mjs';

test('initialize creates a web session, loads remote config, and resumes across client instances', async () => {
  const { client, makeClient, backend } = createHarness();

  const state = await client.initialize();
  assert.equal(state.status, 'ready');
  assert.equal(state.hasSession, true);
  assert.ok(state.sessionId);
  assert.equal(state.assistant?.name, 'Clinic Assistant');
  assert.equal(state.uiConfig?.headerTitle, 'Clinic Support');
  assert.equal(backend.counters.sessionsCreated, 1);

  // Second client sharing the same storage resumes without creating a new session.
  const client2 = makeClient();
  const state2 = await client2.initialize();
  assert.equal(state2.status, 'ready');
  assert.equal(state2.sessionId, state.sessionId);
  assert.equal(backend.counters.sessionsCreated, 1);

  client.destroy();
  client2.destroy();
});

test('refresh-token rotation uses X-Refresh-Operation-Id and replays safely on transient failure', async () => {
  const { client, backend } = createHarness();
  await client.initialize();

  // Force server access token expiry so the next API call receives 401 and triggers refresh.
  backend.expireAccessTokens();

  const opIds = [];
  let failOnce = true;
  backend.hooks.onRequest = ({ method, path, headers }) => {
    if (method === 'POST' && path === '/sessions/refresh') {
      opIds.push(headers.get('x-refresh-operation-id'));
      if (failOnce) {
        failOnce = false;
        backend.hooks.nextResponse = new Error('transient network drop');
      }
    }
  };

  const page = await client.conversations.list();
  assert.deepEqual(page.conversations, []);
  assert.equal(backend.counters.refreshes, 1);
  assert.equal(opIds.length, 2);
  assert.ok(opIds[0]);
  assert.equal(opIds[0], opIds[1], 'retried refresh must reuse the same X-Refresh-Operation-Id');

  client.destroy();
});

test('expired refresh token transitions to expired state when autoReauthenticate is false', async () => {
  const { makeClient, backend, events } = createHarness();
  const client = makeClient({ autoReauthenticate: false });
  await client.initialize();

  backend.expireAllTokens();
  await rejectsWithCode(client.conversations.list(), 'SESSION_EXPIRED');

  assert.equal(client.getState().status, 'expired');
  assert.equal(client.getState().hasSession, false);
  assert.ok(events.some((e) => e.name === 'sessionExpired'));

  // Calling initialize() again recovers with a fresh session.
  const recovered = await client.initialize();
  assert.equal(recovered.status, 'ready');
  assert.equal(recovered.hasSession, true);

  client.destroy();
});

test('logout revokes the server session and clears local storage', async () => {
  const { client, makeClient, backend } = createHarness();
  await client.initialize();
  const firstSessionId = client.getState().sessionId;

  await client.logout();
  assert.equal(backend.counters.logouts, 1);
  assert.equal(client.getState().hasSession, false);

  const client2 = makeClient();
  await client2.initialize();
  assert.notEqual(client2.getState().sessionId, firstSessionId);
  assert.equal(backend.counters.sessionsCreated, 2);

  client.destroy();
  client2.destroy();
});

test('strict API response validation rejects malformed payloads with INVALID_RESPONSE', async () => {
  const { client, backend } = createHarness();
  backend.hooks.nextResponse = new Response(JSON.stringify({ sessionId: 'not-a-uuid' }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });

  await rejectsWithCode(client.initialize(), 'INVALID_RESPONSE');
  assert.equal(client.getState().status, 'error');
  client.destroy();
});
