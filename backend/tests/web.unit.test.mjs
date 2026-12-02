// Web SDK unit tests (no database): validation, token crypto, replay encryption, CORS, and rate limiters.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

Object.assign(process.env, {
  PORT: '3000',
  NODE_ENV: 'test',
  CORS_ORIGIN: 'http://localhost:5173',
  AI_SERVICE_URL: 'http://127.0.0.1:8001',
  AI_SERVICE_TIMEOUT_MS: '5000',
  AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
  DATABASE_URL: 'postgresql://test:example-password@127.0.0.1:9/never_used',
  DATABASE_CONNECTION_TIMEOUT_MS: '5000',
  DATABASE_IDLE_TIMEOUT_MS: '30000',
  DATABASE_QUERY_TIMEOUT_MS: '5000',
});

const {
  validateWebPublicAppId,
  validateCreateWebSessionInput,
  validateRefreshWebSessionInput,
  validateRefreshOperationId,
  validateConversationCreateIdempotencyKey,
  validateCreateConversationBody,
  validateListConversationsQuery,
  validateMessagesQuery,
  validateMessageInput,
  validateHandoffInput,
  encodeCursor,
} = await import('../dist/modules/web/web.validation.js');

const {
  generateWebTokenPair,
  parseWebBearerToken,
  deriveWebRefreshReplayKey,
  encryptWebRefreshReplay,
  decryptWebRefreshReplay,
  WEB_ACCESS_TOKEN_PATTERN,
  WEB_REFRESH_TOKEN_PATTERN,
} = await import('../dist/modules/web/web.crypto.js');

const { webCors } = await import('../dist/modules/web/web.middleware.js');
const { createWebLimiters } = await import('../dist/modules/web/web.routes.js');

const validAppId = 'wa_testapp1234567890';
const validationError = { statusCode: 400, code: 'VALIDATION_ERROR' };

test('validateWebPublicAppId accepts wa_ slugs and rejects invalid IDs', () => {
  assert.equal(validateWebPublicAppId(validAppId), validAppId);
  assert.equal(validateWebPublicAppId('wa_a1b2c3d4e5f6g7h8'), 'wa_a1b2c3d4e5f6g7h8');

  for (const bad of [
    '', 'wa_short', 'ma_testapp1234567890', '11111111-1111-4111-8111-111111111111',
    `wa_${'a'.repeat(65)}`, 'wa_bad space', 'wa_bad!char', null, undefined, 123,
  ]) {
    assert.throws(() => validateWebPublicAppId(bad), validationError, `rejects ${String(bad)}`);
  }
});

test('web token generation, prefix patterns, and bearer parsing', () => {
  const pair = generateWebTokenPair();
  assert.match(pair.accessToken, WEB_ACCESS_TOKEN_PATTERN);
  assert.match(pair.refreshToken, WEB_REFRESH_TOKEN_PATTERN);
  assert.notEqual(pair.accessTokenHash, pair.refreshTokenHash);
  assert.match(pair.accessTokenHash, /^[0-9a-f]{64}$/);
  assert.match(pair.refreshTokenHash, /^[0-9a-f]{64}$/);

  assert.equal(parseWebBearerToken(`Bearer ${pair.accessToken}`), pair.accessToken);
  assert.equal(parseWebBearerToken(`Bearer ${pair.refreshToken}`), null);
  assert.equal(parseWebBearerToken('Bearer oma_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), null);
  assert.equal(parseWebBearerToken('Basic abc'), null);
  assert.equal(parseWebBearerToken(undefined), null);
});

test('refresh replay encryption round-trips and rejects tampering', () => {
  const key = deriveWebRefreshReplayKey('test-internal-auth-secret-at-least-32-characters');
  const pair = generateWebTokenPair();
  const payload = {
    sessionId: randomUUID(),
    tokenType: 'Bearer',
    accessToken: pair.accessToken,
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: pair.refreshToken,
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    refreshOperationId: randomUUID(),
  };

  const encrypted = encryptWebRefreshReplay(payload, key);
  assert.deepEqual(decryptWebRefreshReplay(encrypted, key), payload);
  const parts = encrypted.split('.');
  const flipped = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
  assert.throws(() => decryptWebRefreshReplay(`${parts[0]}.${parts[1]}.${parts[2]}.${flipped}`, key));
  assert.throws(() => decryptWebRefreshReplay('v2.a.b.c', key));
});

test('session, conversation, message, and handoff input validation are strict', () => {
  assert.deepEqual(validateCreateWebSessionInput({ publicAppId: validAppId }), { publicAppId: validAppId });
  assert.throws(() => validateCreateWebSessionInput({ publicAppId: validAppId, businessId: randomUUID() }), validationError);

  const pair = generateWebTokenPair();
  assert.deepEqual(validateRefreshWebSessionInput({ publicAppId: validAppId, refreshToken: pair.refreshToken }), {
    publicAppId: validAppId,
    refreshToken: pair.refreshToken,
  });
  assert.throws(() => validateRefreshWebSessionInput({ publicAppId: validAppId, refreshToken: pair.accessToken }), validationError);

  const opId = randomUUID();
  assert.equal(validateRefreshOperationId(opId), opId);
  assert.equal(validateRefreshOperationId(undefined), null);
  assert.throws(() => validateRefreshOperationId('not-a-uuid'), validationError);

  assert.throws(() => validateConversationCreateIdempotencyKey(undefined), { statusCode: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.equal(validateConversationCreateIdempotencyKey('key-123'), 'key-123');
  validateCreateConversationBody({});
  assert.throws(() => validateCreateConversationBody({ businessId: randomUUID() }), validationError);

  const cursor = encodeCursor('2026-12-02T10:00:00.000000Z', randomUUID());
  const listQuery = validateListConversationsQuery({ limit: '10', cursor });
  assert.equal(listQuery.limit, 10);
  assert.ok(listQuery.after);
  assert.throws(() => validateListConversationsQuery({ cursor: 'bad-cursor' }), validationError);

  assert.deepEqual(validateMessagesQuery({ afterSequence: '5', limit: '25' }), { afterSequence: 5, limit: 25 });
  assert.throws(() => validateMessagesQuery({ limit: '500' }), validationError);

  assert.throws(() => validateMessageInput({ content: 'hello' }, undefined), { statusCode: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.equal(validateMessageInput({ content: 'hello' }, 'idem-1').content, 'hello');
  assert.throws(() => validateMessageInput({ content: 'hello', role: 'assistant' }, 'idem-1'), validationError);

  assert.equal(validateHandoffInput({}).reason, 'Web visitor requested a human.');
  assert.equal(validateHandoffInput({ reason: '  Need billing help  ' }).reason, 'Need billing help');
  assert.throws(() => validateHandoffInput({ reason: 'x'.repeat(501) }), validationError);
});

test('webCors sets security headers, handles OPTIONS, and never enables credentials', () => {
  const headers = new Map();
  let ended = false;
  let statusCode = 0;
  let nextCalled = false;

  const res = {
    vary(name) { headers.set('vary', name); },
    set(name, value) { headers.set(name.toLowerCase(), value); },
    status(code) { statusCode = code; return this; },
    end() { ended = true; },
  };

  webCors(
    { method: 'OPTIONS', header: (name) => (name.toLowerCase() === 'origin' ? 'https://app.customer.com' : undefined) },
    res,
    () => { nextCalled = true; },
  );

  assert.equal(statusCode, 204);
  assert.equal(ended, true);
  assert.equal(nextCalled, false);
  assert.equal(headers.get('access-control-allow-origin'), 'https://app.customer.com');
  assert.equal(headers.get('access-control-allow-credentials'), undefined);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('vary'), 'Origin');
});

test('web rate limiters key by ip, validated publicAppId, and verified webEndUserId', async () => {
  const keys = [];
  const limiters = createWebLimiters({
    isEnabled: () => true,
    evaluator: {
      async consume(key) {
        keys.push(key);
        return { allowed: true, limit: 100, remaining: 99, retryAfterSeconds: 0 };
      },
    },
  });

  const next = () => undefined;
  const noopRes = { set() {}, setHeader() {} };
  await limiters.ip({ ip: '127.0.0.1' }, noopRes, next);
  await limiters.app({ body: { publicAppId: validAppId }, query: {} }, noopRes, next);
  await limiters.app({ body: { publicAppId: 'bad-id' }, query: {} }, noopRes, next);
  await limiters.api({ webSession: { webEndUserId: 'user-123' } }, noopRes, next);

  assert.match(keys[0], /:web_ip:ip:[0-9a-f]{32}$/);
  assert.equal(keys[1].endsWith(`:web_app:app:${validAppId}`), true);
  assert.equal(keys[2].endsWith(':web_app:app:invalid'), true);
  assert.equal(keys[3].endsWith(':web_api:u:user-123'), true);
});
