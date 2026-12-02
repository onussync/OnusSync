import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, rejectsWithCode } from './helpers/harness.mjs';

async function ready(config) {
  const harness = createHarness({ config });
  await harness.client.initialize();
  return harness;
}

test('transient network failures are retried with backoff and then succeed', async () => {
  const { client, backend, sleeps, events } = await ready();
  backend.failNetwork(/GET \/conversations$/, 2);

  const page = await client.conversations.list();

  assert.deepEqual(page.conversations, []);
  assert.equal(sleeps.length, 2);
  assert.ok(sleeps[0] <= 10 && sleeps[1] <= 20, `jittered exponential backoff within bounds: ${sleeps}`);
  assert.equal(events.filter((e) => e.name === 'retry').length, 2);
});

test('retries are bounded: after maxRetries the failure is surfaced', async () => {
  const { client, backend } = await ready();
  backend.failNetwork(/GET \/conversations$/, 99);

  const error = await rejectsWithCode(client.conversations.list(), 'NETWORK_ERROR');
  assert.equal(error.retryable, true);
  assert.equal(backend.requestsTo('GET /conversations').length, 3); // 1 + 2 retries
});

test('maxRetries: 0 disables automatic retries', async () => {
  const { client, backend } = await ready({ retry: { maxRetries: 0 } });
  backend.failNetwork(/GET \/conversations$/, 1);
  await rejectsWithCode(client.conversations.list(), 'NETWORK_ERROR');
  assert.equal(backend.requestsTo('GET /conversations').length, 1);
});

test('requests time out and the timeout is retryable', async () => {
  const { client, backend } = await ready({ timeoutMs: 1000, retry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 } });
  backend.hang(/GET \/conversations$/, 5);

  const started = Date.now();
  const error = await rejectsWithCode(client.conversations.list(), 'TIMEOUT');
  assert.equal(error.retryable, true);
  assert.ok(Date.now() - started >= 1900, 'two attempts each waited for the timeout');
  assert.equal(backend.requestsTo('GET /conversations').length, 2);
});

test('rate limiting (429) honors Retry-After; server 5xx is retried; client 4xx is not', async () => {
  const { client, backend, sleeps } = await ready({ retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 5000 } });

  backend.failWith(/GET \/conversations$/, 429, 'RATE_LIMIT_EXCEEDED', 1, { 'Retry-After': '2' });
  await client.conversations.list();
  assert.deepEqual(sleeps, [2000]);

  backend.failWith(/GET \/conversations$/, 503, 'SERVICE_UNAVAILABLE', 1);
  await client.conversations.list();

  const before = backend.requestsTo('GET /conversations').length;
  backend.failWith(/GET \/conversations$/, 400, 'VALIDATION_ERROR', 5);
  await rejectsWithCode(client.conversations.list(), 'VALIDATION_ERROR');
  assert.equal(backend.requestsTo('GET /conversations').length - before, 1);
});

test('one-time-secret calls are never retried automatically', async () => {
  const { client, backend } = createHarness();
  backend.failNetwork(/POST \/installations$/, 1);
  await rejectsWithCode(client.initialize(), 'NETWORK_ERROR');
  assert.equal(backend.requestsTo('POST /installations').length, 1);

  const second = createHarness();
  await second.client.initialize();
  second.backend.failNetwork(/POST \/identity\/(nonces|link)/, 3);
  await rejectsWithCode(second.client.identity.link(async () => 'x'.repeat(30)), 'NETWORK_ERROR');
  assert.equal(second.backend.requestsTo('POST /identity/nonces').length, 1);
});

test('non-JSON, oversized or wrong-shaped bodies become INVALID_RESPONSE, never raw exceptions', async () => {
  const { client, backend } = await ready();
  for (const body of ['<html>gateway</html>', '[]', '{"conversations":"nope","nextCursor":null}', 'null']) {
    backend.respondWith(/GET \/conversations$/, () => new Response(body, { status: 200 }));
    await rejectsWithCode(client.conversations.list(), 'INVALID_RESPONSE');
  }
});

test('error responses with hostile bodies produce a safe, bounded error', async () => {
  const { client, backend } = await ready();
  backend.respondWith(/GET \/conversations$/, () => new Response(JSON.stringify({ error: { code: 'lowercase<script>', message: 'x'.repeat(5000) } }), { status: 418 }));
  const error = await rejectsWithCode(client.conversations.list(), 'UNKNOWN');
  assert.equal(error.serverCode, undefined);
  assert.ok(error.message.length <= 300);

  backend.respondWith(/GET \/conversations$/, () => new Response('<html>Bad gateway</html>', { status: 502 }), 5);
  await rejectsWithCode(client.conversations.list(), 'SERVER_ERROR');
});

test('errors never contain tokens, keys, or signatures', async () => {
  const { client, backend, security } = await ready();
  backend.failNetwork(/GET \/conversations$/, 99);
  const error = await rejectsWithCode(client.conversations.list(), 'NETWORK_ERROR');
  const dump = JSON.stringify({ message: error.message, code: error.code, name: error.name });
  assert.doesNotMatch(dump, /oma_|omr_|PRIVATE/);
  assert.equal(security.calls.sign.length, 2);
});
