// Mobile 11 unit tests (no database, no network): the FCM message contract, response
// classification, backoff, request validation, and the HTTP FCM client against a LOCAL MOCK of
// Google's OAuth and FCM endpoints. Nothing here talks to real Firebase.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none', AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum' });

const { buildFcmMessage, classifyFcmResponse, createFcmSender, NOTIFICATION_CHANNEL_ID } = await import('../dist/modules/mobile-push/mobile-push.fcm.js');
const { computePushBackoffSeconds } = await import('../dist/modules/mobile-push/mobile-push.worker.js');
const { validateRegisterTokenBody, validatePreferencesBody } = await import('../dist/modules/mobile-push/mobile-push.validation.js');

const TOKEN = `tok:${'a'.repeat(40)}`;
const SECRET_TEXT = 'my card number is 4111 and email jane@example.com';

test('payload is generic: identifiers only, never message text or contact details', () => {
  for (const eventType of ['handoff_reply', 'handoff_status', 'conversation_update']) {
    const conversationId = randomUUID();
    const { message } = buildFcmMessage({ token: TOKEN, eventType, conversationId });
    assert.deepEqual(message.data, { onussync: '1', type: eventType, conversationId });
    assert.equal(message.android.notification.channel_id, NOTIFICATION_CHANNEL_ID);
    assert.equal(message.android.collapse_key, conversationId);
    const text = JSON.stringify({ ...message, token: undefined });
    assert.ok(!text.includes(SECRET_TEXT) && !/@/.test(text), 'no contact details');
    assert.ok(Object.values(message.data).every((value) => typeof value === 'string'), 'FCM data values are strings');
    assert.ok(message.notification.title.length < 40 && message.notification.body.length < 80);
  }
});

test('response classification: success, invalid tokens, transient and permanent failures', () => {
  assert.deepEqual(classifyFcmResponse(200, null, null), { outcome: 'sent' });
  assert.equal(classifyFcmResponse(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, null).outcome, 'invalid_token');
  assert.equal(classifyFcmResponse(403, { error: { status: 'PERMISSION_DENIED', details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } }, null).outcome, 'invalid_token');
  assert.equal(classifyFcmResponse(400, { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } }, null).outcome, 'invalid_token');
  // A bad payload is a bug on our side: it must not delete a healthy token.
  assert.equal(classifyFcmResponse(400, { error: { status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload' } }, null).outcome, 'permanent');
  assert.deepEqual(classifyFcmResponse(429, { error: { status: 'RESOURCE_EXHAUSTED' } }, '17'), { outcome: 'retryable', code: 'fcm_rate_limited', retryAfterSeconds: 17 });
  assert.equal(classifyFcmResponse(503, { error: { status: 'UNAVAILABLE' } }, null).outcome, 'retryable');
  assert.equal(classifyFcmResponse(500, null, null).outcome, 'retryable');
  assert.equal(classifyFcmResponse(401, null, null).outcome, 'retryable');
  assert.equal(classifyFcmResponse(403, { error: { status: 'PERMISSION_DENIED' } }, null).outcome, 'permanent');
});

test('backoff grows, is jittered within 20%, honors Retry-After, and is capped at one hour', () => {
  const fixed = () => 0.5;
  const first = computePushBackoffSeconds(1, null, fixed);
  const third = computePushBackoffSeconds(3, null, fixed);
  assert.ok(third > first);
  assert.ok(computePushBackoffSeconds(1, null, () => 0) >= Math.round(first * 0.8));
  assert.equal(computePushBackoffSeconds(1, 500, fixed), 500);
  assert.equal(computePushBackoffSeconds(30, null, fixed), 3600);
  assert.equal(computePushBackoffSeconds(1, 99999, fixed), 3600);
});

test('validation: strict bodies, no tenant/customer identifiers accepted', () => {
  const good = validateRegisterTokenBody({ token: TOKEN, appVersionName: '1.2.3', preferences: { handoffStatus: false } });
  assert.deepEqual(good, { token: TOKEN, appVersionName: '1.2.3', preferences: { handoffStatus: false } });
  for (const body of [
    undefined, null, [], {}, { token: 'short' }, { token: `${TOKEN} bad` }, { token: TOKEN, businessId: randomUUID() },
    { token: TOKEN, tenantId: randomUUID() }, { token: TOKEN, customerId: 'c1' }, { token: TOKEN, mobileDeviceId: randomUUID() },
    { token: TOKEN, appVersionName: '<script>' }, { token: TOKEN, preferences: { other: true } }, { token: TOKEN, preferences: { handoffReplies: 'yes' } },
    { token: 'x'.repeat(5000) },
  ]) {
    assert.throws(() => validateRegisterTokenBody(body), (error) => error.code === 'VALIDATION_ERROR', JSON.stringify(body)?.slice(0, 60));
  }
  assert.throws(() => validatePreferencesBody({}), /At least one/);
  assert.throws(() => validatePreferencesBody({ businessId: randomUUID() }), /unsupported/);
  assert.deepEqual(validatePreferencesBody({ handoffReplies: false }), { handoffReplies: false });
});

test('HTTP client against a local mock of Google OAuth + FCM (not real Firebase)', async (t) => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const seen = { tokenRequests: 0, sends: [] };
  let fcmStatus = 200;
  let fcmBody = { name: 'projects/p/messages/1' };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/token') {
        seen.tokenRequests += 1;
        const assertion = new URLSearchParams(body).get('assertion').split('.');
        seen.claims = JSON.parse(Buffer.from(assertion[1], 'base64url').toString('utf8'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: `ya29.mock-${seen.tokenRequests}`, expires_in: 3600 }));
        return;
      }
      seen.sends.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(fcmStatus, { 'content-type': 'application/json', ...(fcmStatus === 429 ? { 'retry-after': '12' } : {}) });
      res.end(JSON.stringify(fcmBody));
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const sender = createFcmSender({
    projectId: 'demo-project', serviceAccount: { clientEmail: 'svc@demo-project.iam.gserviceaccount.com', privateKey: pem },
    tokenUrl: `${base}/token`, baseUrl: base,
  });
  const conversationId = randomUUID();
  const send = () => sender.send({ token: TOKEN, eventType: 'handoff_reply', conversationId });

  assert.deepEqual(await send(), { outcome: 'sent' });
  assert.equal(seen.sends[0].url, '/v1/projects/demo-project/messages:send');
  assert.equal(seen.sends[0].auth, 'Bearer ya29.mock-1');
  assert.equal(seen.sends[0].body.message.data.conversationId, conversationId);
  assert.equal(seen.claims.iss, 'svc@demo-project.iam.gserviceaccount.com');
  assert.equal(seen.claims.scope, 'https://www.googleapis.com/auth/firebase.messaging');
  await send();
  assert.equal(seen.tokenRequests, 1, 'the access token is cached between sends');

  fcmStatus = 429; fcmBody = { error: { status: 'RESOURCE_EXHAUSTED' } };
  assert.deepEqual(await send(), { outcome: 'retryable', code: 'fcm_rate_limited', retryAfterSeconds: 12 });
  fcmStatus = 404; fcmBody = { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } };
  assert.equal((await send()).outcome, 'invalid_token');
  fcmStatus = 401; fcmBody = { error: { status: 'UNAUTHENTICATED' } };
  assert.equal((await send()).outcome, 'retryable');
  fcmStatus = 200; fcmBody = {};
  await send();
  assert.equal(seen.tokenRequests, 2, 'a 401 drops the cached access token so the retry re-authenticates');

  // Unreachable endpoint: transient, and nothing sensitive in the result.
  const dead = createFcmSender({ projectId: 'demo-project', serviceAccount: { clientEmail: 'a@b.c', privateKey: pem }, tokenUrl: 'http://127.0.0.1:1/token', baseUrl: 'http://127.0.0.1:1' });
  const failed = await dead.send({ token: TOKEN, eventType: 'handoff_reply', conversationId });
  assert.deepEqual(failed, { outcome: 'retryable', code: 'fcm_network_error', retryAfterSeconds: null });
});
