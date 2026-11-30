import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNodeCacheKey,
  MAX_CACHE_PAYLOAD_BYTES,
  ScopedRedisCache,
} from '../dist/integrations/redis/cache.js';
import {
  buildRateLimitKey,
  createRateLimitMiddleware,
} from '../dist/integrations/redis/rate-limiter.js';
import {
  buildExactCacheKeyHash,
  executeWithExactCache,
  isExactCacheEligibleInput,
  isExactCacheEligibleResponse,
} from '../dist/modules/conversations/exact-cache.js';

function createMemoryCacheAdapter() {
  const store = new Map();
  return {
    store,
    adapter: {
      async get(key) {
        return store.has(key) ? store.get(key) : null;
      },
      async set(key, value, options) {
        if (options?.NX && store.has(key)) {
          return null;
        }
        store.set(key, value);
        return 'OK';
      },
      async del(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        let count = 0;
        for (const k of list) {
          if (store.delete(k)) count += 1;
        }
        return count;
      },
      async unlink(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        let count = 0;
        for (const k of list) {
          if (store.delete(k)) count += 1;
        }
        return count;
      },
      async scan(cursor, options) {
        const prefix = (options?.MATCH ?? '').replace(/\*$/, '');
        const keys = [...store.keys()].filter((k) => k.startsWith(prefix));
        return { cursor: '0', keys };
      },
      async eval(_script, options) {
        const key = options.keys[0];
        const expectedToken = options.arguments[0];
        if (store.get(key) === expectedToken) {
          store.delete(key);
          return 1;
        }
        return 0;
      },
    },
  };
}

test('buildNodeCacheKey enforces tenant scope and rejects delimiter/wildcard injection', () => {
  const key = buildNodeCacheKey(
    {
      businessId: 'biz-123',
      namespace: 'exact_ai',
      version: 'e1',
      key: 'abc123',
    },
    'onussync',
  );
  assert.equal(key, 'onussync:node:v1:t:biz-123:exact_ai:e1:abc123');

  for (const bad of ['', 'biz:other', 'biz*', 'biz space', 'a/b']) {
    assert.throws(() =>
      buildNodeCacheKey({
        businessId: bad,
        namespace: 'exact_ai',
        version: 'e1',
        key: 'abc',
      }),
    );
  }
});

test('ScopedRedisCache enforces JSON validation, size bounds, TTL bounds, and graceful degradation', async () => {
  const { adapter } = createMemoryCacheAdapter();
  const cache = new ScopedRedisCache({
    getAdapter: async () => adapter,
    keyPrefix: 'onussync',
  });

  const scope = {
    businessId: 'biz-1',
    namespace: 'cfg',
    version: 'v1',
    key: 'item-1',
  };

  assert.equal(await cache.setJson(scope, { ok: true }, 0), false);
  assert.equal(await cache.setJson(scope, { ok: true }, 60), true);

  const hit = await cache.getJson(scope, (raw) =>
    typeof raw === 'object' && raw !== null && raw.ok === true ? raw : null,
  );
  assert.deepEqual(hit, { ok: true });

  // Oversized payload is rejected before writing
  const oversized = { text: 'x'.repeat(MAX_CACHE_PAYLOAD_BYTES + 10) };
  assert.equal(await cache.setJson(scope, oversized, 60), false);

  // Prefix invalidation removes scoped entries without KEYS/FLUSHDB
  assert.equal(await cache.invalidatePrefix({ businessId: 'biz-1', namespace: 'cfg', version: 'v1' }), 1);
  assert.equal(await cache.getJson(scope, (raw) => raw), null);

  // Redis outage degrades gracefully
  const brokenCache = new ScopedRedisCache({
    getAdapter: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(await brokenCache.getJson(scope, (raw) => raw), null);
  assert.equal(await brokenCache.setJson(scope, { ok: true }, 60), false);
  assert.equal(await brokenCache.deleteKey(scope), false);
});

test('createRateLimitMiddleware enforces 429 Retry-After, fail-closed 503, and fail-open policies', async () => {
  assert.equal(
    buildRateLimitKey({ policyName: 'ai_turn', scopeKey: 't:b1:u:u1', prefix: 'onussync' }),
    'onussync:node:v1:rl:ai_turn:t:b1:u:u1',
  );

  let count = 0;
  const evaluator = {
    async consume() {
      count += 1;
      return {
        allowed: count <= 2,
        limit: 2,
        remaining: Math.max(0, 2 - count),
        retryAfterSeconds: 42,
      };
    },
  };

  const mw = createRateLimitMiddleware({
    policyName: 'test_policy',
    maxRequests: 2,
    windowSeconds: 60,
    failClosed: true,
    keyExtractor: () => 'u1',
    isEnabled: () => true,
    evaluator,
  });

  const runMw = async (middleware) => {
    const headers = {};
    let nextErr;
    let nextCalled = false;
    await middleware(
      { ip: '127.0.0.1' },
      {
        set(k, v) {
          headers[k] = v;
        },
      },
      (err) => {
        nextCalled = true;
        nextErr = err;
      },
    );
    return { headers, nextCalled, nextErr };
  };

  const r1 = await runMw(mw);
  assert.equal(r1.nextCalled, true);
  assert.equal(r1.nextErr, undefined);
  assert.equal(r1.headers['X-RateLimit-Remaining'], '1');

  const r2 = await runMw(mw);
  assert.equal(r2.nextErr, undefined);

  const r3 = await runMw(mw);
  assert.equal(r3.nextErr.statusCode, 429);
  assert.equal(r3.nextErr.code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(r3.headers['Retry-After'], '42');

  const failingEvaluator = {
    async consume() {
      throw new Error('Redis down');
    },
  };

  const failClosedMw = createRateLimitMiddleware({
    policyName: 'test_closed',
    maxRequests: 2,
    windowSeconds: 60,
    failClosed: true,
    keyExtractor: () => 'u1',
    isEnabled: () => true,
    evaluator: failingEvaluator,
  });
  const closedRes = await runMw(failClosedMw);
  assert.equal(closedRes.nextErr.statusCode, 503);
  assert.equal(closedRes.nextErr.code, 'RATE_LIMIT_UNAVAILABLE');

  const failOpenMw = createRateLimitMiddleware({
    policyName: 'test_open',
    maxRequests: 2,
    windowSeconds: 60,
    failClosed: false,
    keyExtractor: () => 'u1',
    isEnabled: () => true,
    evaluator: failingEvaluator,
  });
  const openRes = await runMw(failOpenMw);
  assert.equal(openRes.nextErr, undefined);
});

test('exact-cache eligibility, identity isolation, epoch invalidation, and singleflight protection', async () => {
  assert.equal(
    isExactCacheEligibleInput({ userMessage: 'What are your check-in hours?', priorMessagesCount: 0 }),
    true,
  );
  assert.equal(
    isExactCacheEligibleInput({ userMessage: 'What are your check-in hours?', priorMessagesCount: 2 }),
    false,
  );
  assert.equal(
    isExactCacheEligibleInput({ userMessage: 'Can I book an appointment tomorrow?', priorMessagesCount: 0 }),
    false,
  );
  assert.equal(
    isExactCacheEligibleInput({ userMessage: 'Check my booking status', priorMessagesCount: 0 }),
    false,
  );
  assert.equal(
    isExactCacheEligibleInput({ userMessage: 'Transfer me to a human operator', priorMessagesCount: 0 }),
    false,
  );

  const baseAssistant = {
    displayName: 'Hotel Helper',
    systemInstructions: 'Secret prompt instructions',
    fallbackMessage: 'Sorry',
    language: 'en',
    tone: 'professional',
    modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 },
    allowedTools: [],
    allowedKnowledgeScopes: ['public'],
    knowledgeLocationScope: 'business_wide',
    knowledgeLocationIds: [],
  };

  const groundedResponse = {
    contractVersion: '1.0',
    requestId: 'req-12345678',
    mode: 'gemini',
    model: 'gemini-2.5-flash-lite',
    promptVersion: 'respond-v1',
    grounded: true,
    status: 'completed',
    answer: 'Check-in starts at 3:00 PM [C1].',
    citations: [{ sourceId: 'doc-1', chunkId: 'chunk-1', title: 'hotel.txt' }],
    toolProposals: [],
    usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20, latencyMs: 100 },
  };
  assert.equal(isExactCacheEligibleResponse(groundedResponse), true);
  assert.equal(
    isExactCacheEligibleResponse({ ...groundedResponse, status: 'abstained', grounded: false, citations: [] }),
    false,
  );
  assert.equal(
    isExactCacheEligibleResponse({
      ...groundedResponse,
      toolProposals: [{ toolName: 'lookup_availability', arguments: {} }],
    }),
    false,
  );

  const h1 = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: 'loc-1',
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
  });
  const h2 = buildExactCacheKeyHash({
    businessId: 'biz-2',
    locationId: 'loc-1',
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
  });
  assert.notEqual(h1, h2);

  // Epoch bump invalidates previous entries and concurrent identical requests share work
  const { adapter, store } = createMemoryCacheAdapter();
  const cache = new ScopedRedisCache({ getAdapter: async () => adapter, keyPrefix: 'onussync' });
  let epoch = 1;
  let aiCalls = 0;

  const [rA, rB] = await Promise.all([
    executeWithExactCache({
      requestId: 'req-a1234567',
      businessId: 'biz-1',
      locationId: null,
      assistantId: 'ast-1',
      assistantVersionId: 'ver-1',
      aiRuntimeFingerprint: 'fp-test',
      channel: 'playground',
      assistant: baseAssistant,
      userMessage: 'What are check-in hours?',
      priorMessagesCount: 0,
      getKnowledgeEpoch: async () => epoch,
      executeAi: async () => {
        aiCalls += 1;
        await new Promise((r) => setTimeout(r, 80));
        return groundedResponse;
      },
      cache,
      enabled: true,
      ttlSeconds: 60,
      singleflightWaitMs: 500,
    }),
    executeWithExactCache({
      requestId: 'req-b1234567',
      businessId: 'biz-1',
      locationId: null,
      assistantId: 'ast-1',
      assistantVersionId: 'ver-1',
      aiRuntimeFingerprint: 'fp-test',
      channel: 'playground',
      assistant: baseAssistant,
      userMessage: 'What are check-in hours?',
      priorMessagesCount: 0,
      getKnowledgeEpoch: async () => epoch,
      executeAi: async () => {
        aiCalls += 1;
        return groundedResponse;
      },
      cache,
      enabled: true,
      ttlSeconds: 60,
      singleflightWaitMs: 500,
    }),
  ]);

  assert.equal(aiCalls, 1);
  assert.equal(rA.cacheHit || rB.cacheHit, true);
  // Ensure raw systemInstructions are not stored in Redis
  for (const val of store.values()) {
    assert.equal(val.includes('Secret prompt instructions'), false);
  }

  // Knowledge epoch bump forces a miss
  epoch = 2;
  const rC = await executeWithExactCache({
    requestId: 'req-c1234567',
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
    priorMessagesCount: 0,
    getKnowledgeEpoch: async () => epoch,
    executeAi: async () => {
      aiCalls += 1;
      return groundedResponse;
    },
    cache,
    enabled: true,
    ttlSeconds: 60,
  });
  assert.equal(rC.cacheHit, false);
  assert.equal(aiCalls, 2);

  // Runtime fingerprint change invalidates cache key
  const hModel1 = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-model-a',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
  });
  const hModel2 = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-model-b',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
  });
  assert.notEqual(hModel1, hModel2);

  // Query normalization does not merge meaningfully different queries
  const qCheckIn = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What is check-in time?',
  });
  const qCheckOut = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What is check-out time?',
  });
  const qNegated = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'Pets are not allowed?',
  });
  const qAffirm = buildExactCacheKeyHash({
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    knowledgeEpoch: 1,
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'Pets are allowed?',
  });
  assert.notEqual(qCheckIn, qCheckOut);
  assert.notEqual(qNegated, qAffirm);

  // Null runtime fingerprint bypasses cache reads and writes
  let noFpCalls = 0;
  const noFp1 = await executeWithExactCache({
    requestId: 'req-nofp-1',
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    aiRuntimeFingerprint: null,
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
    priorMessagesCount: 0,
    getKnowledgeEpoch: async () => 2,
    executeAi: async () => {
      noFpCalls += 1;
      return groundedResponse;
    },
    cache,
    enabled: true,
    ttlSeconds: 60,
  });
  assert.equal(noFp1.cacheHit, false);
  assert.equal(noFpCalls, 1);

  // Unauthorized/stale cached citation is rejected and triggers recomputation
  let staleCiteCalls = 0;
  const staleCiteRes = await executeWithExactCache({
    requestId: 'req-stalecite-1',
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
    priorMessagesCount: 0,
    getKnowledgeEpoch: async () => 2,
    verifyCachedCitations: async () => false,
    executeAi: async () => {
      staleCiteCalls += 1;
      return groundedResponse;
    },
    cache,
    enabled: true,
    ttlSeconds: 60,
  });
  assert.equal(staleCiteRes.cacheHit, false);
  assert.equal(staleCiteCalls, 1);

  // Consent-granted turns bypass exact cache
  assert.equal(
    isExactCacheEligibleInput({
      userMessage: 'What are check-in hours?',
      priorMessagesCount: 0,
      consentGranted: true,
    }),
    false,
  );

  // Cache hit returns fresh requestId and zero LLM token usage
  const hitRes = await executeWithExactCache({
    requestId: 'req-fresh-9999',
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
    priorMessagesCount: 0,
    getKnowledgeEpoch: async () => 2,
    executeAi: async () => {
      throw new Error('Should not execute AI on cache hit');
    },
    cache,
    enabled: true,
    ttlSeconds: 60,
  });
  assert.equal(hitRes.cacheHit, true);
  assert.equal(hitRes.response.requestId, 'req-fresh-9999');
  assert.equal(hitRes.response.usage.totalTokens, 0);
  assert.equal(hitRes.response.usage.latencyMs, 0);

  // Subsequent turn with priorMessagesCount > 0 bypasses exact cache
  let followUpCalls = 0;
  const followUp = await executeWithExactCache({
    requestId: 'req-followup-1',
    businessId: 'biz-1',
    locationId: null,
    assistantId: 'ast-1',
    assistantVersionId: 'ver-1',
    aiRuntimeFingerprint: 'fp-test',
    channel: 'playground',
    assistant: baseAssistant,
    userMessage: 'What are check-in hours?',
    priorMessagesCount: 2,
    getKnowledgeEpoch: async () => 2,
    executeAi: async () => {
      followUpCalls += 1;
      return groundedResponse;
    },
    cache,
    enabled: true,
    ttlSeconds: 60,
  });
  assert.equal(followUp.cacheHit, false);
  assert.equal(followUpCalls, 1);
});

test('singleflight lock expiration preserves ownership and prevents slow worker from deleting new lock', async () => {
  const { adapter, store } = createMemoryCacheAdapter();
  const cache = new ScopedRedisCache({ getAdapter: async () => adapter, keyPrefix: 'onussync' });
  const lockScope = {
    businessId: 'biz-1',
    namespace: 'exact_ai_lock',
    version: 'e1',
    key: 'slow-query',
  };

  const firstLock = await cache.acquireLock(lockScope, 1);
  assert.equal(firstLock.acquired, true);

  // Simulate TTL expiry and acquisition by a second worker
  await cache.deleteKey(lockScope);
  const secondLock = await cache.acquireLock(lockScope, 10);
  assert.equal(secondLock.acquired, true);
  assert.notEqual(firstLock.ownerToken, secondLock.ownerToken);

  // Slow first worker finishes and tries to release its expired token: must NOT delete second worker's lock
  const releasedOld = await cache.releaseLock(lockScope, firstLock.ownerToken);
  assert.equal(releasedOld, false);
  assert.equal(store.size, 1);

  const releasedNew = await cache.releaseLock(lockScope, secondLock.ownerToken);
  assert.equal(releasedNew, true);
  assert.equal(store.size, 0);
});

