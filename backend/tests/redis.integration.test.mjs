import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import test from 'node:test';
import { createClient } from 'redis';
import { env } from '../dist/config/env.js';
import { requestAiResponse } from '../dist/integrations/ai/ai-client.js';
import { ScopedRedisCache } from '../dist/integrations/redis/cache.js';
import {
  buildRateLimitKey,
  createRateLimitMiddleware,
} from '../dist/integrations/redis/rate-limiter.js';
import {
  checkRedisReadiness,
  closeRedisClient,
  getRedisClient,
  resetRedisClientForTests,
} from '../dist/integrations/redis/redis.js';
import { executeWithExactCache } from '../dist/modules/conversations/exact-cache.js';

const testRedisUrl = process.env.TEST_REDIS_URL;
const aiBackendDirectory = new URL('../../ai-backend', import.meta.url).pathname;
const aiBackendPython = `${aiBackendDirectory}/.venv/bin/python`;

async function reserveEphemeralPort() {
  const srv = createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const port = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

test('live Docker Redis integration: cache hit/miss, TTL, tenant/location isolation, epoch, rate limit, singleflight, and outage recovery', { skip: !testRedisUrl }, async () => {
  const client = createClient({
    url: testRedisUrl,
    disableOfflineQueue: true,
    socket: { connectTimeout: 3000 },
  });
  await client.connect();
  assert.equal(await client.ping(), 'PONG');

  const testPrefix = `onussync_test_${Date.now()}`;
  const adapter = {
    get: (k) => client.get(k),
    set: (k, v, opts) => client.set(k, v, opts),
    del: (k) => client.del(k),
    unlink: (k) => client.unlink(k),
    scan: (c, opts) => client.scan(c, opts),
    eval: (s, opts) => client.eval(s, opts),
  };
  const cache = new ScopedRedisCache({
    getAdapter: async () => adapter,
    keyPrefix: testPrefix,
  });

  try {
    // 1. Tenant isolation & TTL expiration
    const scopeT1 = { businessId: 'tenant-a', namespace: 'kv', version: 'v1', key: 'k1' };
    const scopeT2 = { businessId: 'tenant-b', namespace: 'kv', version: 'v1', key: 'k1' };
    await cache.setJson(scopeT1, { tenant: 'a' }, 1);
    await cache.setJson(scopeT2, { tenant: 'b' }, 5);

    assert.deepEqual(await cache.getJson(scopeT1, (v) => v), { tenant: 'a' });
    assert.deepEqual(await cache.getJson(scopeT2, (v) => v), { tenant: 'b' });

    await new Promise((r) => setTimeout(r, 1150));
    assert.equal(await cache.getJson(scopeT1, (v) => v), null);
    assert.deepEqual(await cache.getJson(scopeT2, (v) => v), { tenant: 'b' });

    // 2. Concurrent rate limiting against real Redis Lua script
    const rlScript = `
      local current = redis.call('INCR', KEYS[1])
      if current == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
      local ttlMs = redis.call('PTTL', KEYS[1])
      if ttlMs < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) ttlMs = tonumber(ARGV[1]) end
      return { current, ttlMs }
    `;
    const rlKey = buildRateLimitKey({
      policyName: 'live_test',
      scopeKey: `t:tenant-a:u:user-1`,
      prefix: testPrefix,
    });
    const evaluator = {
      async consume(key, maxRequests, windowSeconds) {
        const res = await client.eval(rlScript, {
          keys: [key],
          arguments: [String(windowSeconds * 1000)],
        });
        const current = Number(res[0]);
        const ttlMs = Math.max(1, Number(res[1]));
        return {
          allowed: current <= maxRequests,
          limit: maxRequests,
          remaining: Math.max(0, maxRequests - current),
          retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
        };
      },
    };
    const mw = createRateLimitMiddleware({
      policyName: 'live_test',
      maxRequests: 3,
      windowSeconds: 30,
      failClosed: true,
      keyExtractor: () => 't:tenant-a:u:user-1',
      isEnabled: () => true,
      evaluator,
    });

    const invoke = () =>
      new Promise((resolve) => {
        const headers = {};
        mw({ ip: '127.0.0.1' }, { set: (k, v) => (headers[k] = v) }, (err) =>
          resolve({ err, headers }),
        );
      });
    const results = await Promise.all([invoke(), invoke(), invoke(), invoke(), invoke()]);
    const allowedCount = results.filter((r) => !r.err).length;
    const blocked = results.filter((r) => r.err?.statusCode === 429);
    assert.equal(allowedCount, 3);
    assert.equal(blocked.length, 2);
    assert.ok(Number(blocked[0].headers['Retry-After']) >= 1);
    assert.ok(rlKey.includes(testPrefix));

    // 3. Concurrent duplicate-work protection + location isolation + epoch invalidation
    const assistant = {
      displayName: 'Support',
      systemInstructions: 'Answer from docs only.',
      fallbackMessage: 'Fallback',
      language: 'en',
      tone: 'professional',
      modelSettings: { temperature: 0.1, maxOutputTokens: 256, maxContextMessages: 5 },
      allowedTools: [],
      allowedKnowledgeScopes: ['public'],
      knowledgeLocationScope: 'business_wide',
      knowledgeLocationIds: [],
    };
    const sampleResponse = {
      contractVersion: '1.0',
      requestId: 'req-live-0001',
      mode: 'mock',
      model: 'mock',
      promptVersion: 'respond-v1',
      grounded: true,
      status: 'completed',
      answer: 'Lobby opens at 7 AM [C1].',
      citations: [{ sourceId: 'd1', chunkId: 'c1', title: 'faq.txt' }],
      toolProposals: [],
      usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10, latencyMs: 50 },
    };

    let epoch = 1;
    let calls = 0;
    const runTurn = (reqId, locId = 'loc-1') =>
      executeWithExactCache({
        requestId: reqId,
        businessId: 'tenant-a',
        locationId: locId,
        assistantId: 'ast-1',
        assistantVersionId: 'ver-1',
        aiRuntimeFingerprint: 'fp-live',
        channel: 'playground',
        assistant,
        userMessage: 'When does the lobby open?',
        priorMessagesCount: 0,
        getKnowledgeEpoch: async () => epoch,
        executeAi: async () => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 80));
          return sampleResponse;
        },
        cache,
        enabled: true,
        ttlSeconds: 30,
        singleflightWaitMs: 1000,
      });

    const [t1, t2] = await Promise.all([runTurn('req-live-1', 'loc-1'), runTurn('req-live-2', 'loc-1')]);
    assert.equal(calls, 1);
    assert.equal(t1.cacheHit || t2.cacheHit, true);

    // Different location must miss
    const tLoc2 = await runTurn('req-live-3', 'loc-2');
    assert.equal(tLoc2.cacheHit, false);
    assert.equal(calls, 2);

    // Epoch bump must miss
    epoch = 2;
    const tEpoch2 = await runTurn('req-live-4', 'loc-1');
    assert.equal(tEpoch2.cacheHit, false);
    assert.equal(calls, 3);

    // 4. Live singleflight lock expiry & ownership protection against real Redis
    const lockScope = {
      businessId: 'tenant-a',
      namespace: 'exact_ai_lock',
      version: 'e1',
      key: 'ttl-expiry-live',
    };
    const lock1 = await cache.acquireLock(lockScope, 1);
    assert.equal(lock1.acquired, true);
    await new Promise((r) => setTimeout(r, 1150));
    const lock2 = await cache.acquireLock(lockScope, 5);
    assert.equal(lock2.acquired, true);
    assert.equal(await cache.releaseLock(lockScope, lock1.ownerToken), false);
    assert.equal(await cache.releaseLock(lockScope, lock2.ownerToken), true);
  } finally {
    // Cleanup only keys created under testPrefix using SCAN + UNLINK
    let cursor = '0';
    do {
      const page = await client.scan(cursor, { MATCH: `${testPrefix}:*`, COUNT: 100 });
      cursor = page.cursor;
      if (page.keys.length > 0) {
        await client.unlink(page.keys);
      }
    } while (cursor !== '0');
    await client.quit();
  }
});

test('live Redis outage recovery without restarting Node.js', { skip: !testRedisUrl }, async () => {
  const mutableEnv = env;
  const origEnabled = mutableEnv.redisEnabled;
  const origUrl = mutableEnv.redisUrl;
  const origTimeout = mutableEnv.redisConnectTimeoutMs;
  resetRedisClientForTests();

  try {
    // Point to unreachable port to simulate outage
    mutableEnv.redisEnabled = true;
    mutableEnv.redisUrl = 'redis://127.0.0.1:6399/0';
    mutableEnv.redisConnectTimeoutMs = 200;

    await assert.rejects(() => checkRedisReadiness(), (err) => err.statusCode === 503);
    // Within cooldown, getRedisClient returns null without hammering connects
    assert.equal(await getRedisClient(), null);

    // Restore valid Redis URL and wait past the 2000 ms cooldown
    await new Promise((r) => setTimeout(r, 2100));
    mutableEnv.redisUrl = testRedisUrl;
    assert.equal(await checkRedisReadiness(), 'ready');
  } finally {
    await closeRedisClient();
    resetRedisClientForTests();
    mutableEnv.redisEnabled = origEnabled;
    mutableEnv.redisUrl = origUrl;
    mutableEnv.redisConnectTimeoutMs = origTimeout;
  }
});

test('live multi-turn LangGraph conversation continues cleanly after an exact-cache hit', {
  skip: !testRedisUrl || !existsSync(aiBackendPython),
  timeout: 25_000,
}, async (t) => {
  const aiPort = await reserveEphemeralPort();
  const mutableEnv = env;
  const origAiUrl = mutableEnv.aiServiceUrl;
  mutableEnv.aiServiceUrl = `http://127.0.0.1:${aiPort}`;

  const aiChild = spawn(
    aiBackendPython,
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(aiPort)],
    {
      cwd: aiBackendDirectory,
      env: {
        ...process.env,
        AI_INTERNAL_AUTH_SECRET: env.aiInternalAuthSecret,
        AI_GENERATION_MODE: 'mock',
        AI_ORCHESTRATION_MODE: 'langgraph',
        AI_LOG_LEVEL: 'WARNING',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  t.after(async () => {
    mutableEnv.aiServiceUrl = origAiUrl;
    if (aiChild.exitCode === null && aiChild.signalCode === null) {
      aiChild.kill('SIGTERM');
      await once(aiChild, 'exit');
    }
  });

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const probe = await fetch(`http://127.0.0.1:${aiPort}/api/v1/health`);
      if (probe.status === 200) {
        await probe.arrayBuffer();
        ready = true;
        break;
      }
    } catch {
      // wait for uvicorn
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(ready, 'FastAPI did not become ready.');

  const redisClient = createClient({ url: testRedisUrl });
  await redisClient.connect();
  const prefix = `onussync_lg_mt_${Date.now()}`;
  const cache = new ScopedRedisCache({
    getAdapter: async () => ({
      get: (k) => redisClient.get(k),
      set: (k, v, opts) => redisClient.set(k, v, opts),
      del: (k) => redisClient.del(k),
      unlink: (k) => redisClient.unlink(k),
      scan: (c, opts) => redisClient.scan(c, opts),
      eval: (s, opts) => redisClient.eval(s, opts),
    }),
    keyPrefix: prefix,
  });

  try {
    const assistant = {
      displayName: 'Concierge',
      systemInstructions: 'Answer concisely.',
      fallbackMessage: 'Fallback',
      language: 'en',
      tone: 'professional',
      modelSettings: { temperature: 0.2, maxOutputTokens: 256, maxContextMessages: 10 },
      allowedTools: [],
      allowedKnowledgeScopes: ['public'],
      knowledgeLocationScope: 'business_wide',
      knowledgeLocationIds: [],
    };
    const scopeBase = {
      businessId: '11111111-1111-4111-8111-111111111111',
      locationId: null,
      assistantId: '22222222-2222-4222-8222-222222222222',
      assistantVersionId: '33333333-3333-4333-8333-333333333333',
      channel: 'playground',
      actorType: 'staff',
      actorId: '44444444-4444-4444-8444-444444444444',
    };

    // Seed exact cache with a grounded informational Turn 1 answer
    const seededTurn1 = {
      contractVersion: '1.0',
      requestId: 'req-seed-1111',
      mode: 'mock',
      model: 'mock',
      promptVersion: 'respond-v1',
      grounded: true,
      status: 'completed',
      answer: 'Check-in is at 3:00 PM [C1].',
      citations: [{ sourceId: 'doc-1', chunkId: 'chunk-1', title: 'hotel.txt' }],
      toolProposals: [],
      usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25, latencyMs: 50 },
    };

    // Prime cache
    await executeWithExactCache({
      requestId: 'req-prime-1111',
      businessId: scopeBase.businessId,
      locationId: null,
      assistantId: scopeBase.assistantId,
      assistantVersionId: scopeBase.assistantVersionId,
      aiRuntimeFingerprint: 'fp-lg-mock',
      channel: 'playground',
      assistant,
      userMessage: 'What time is check-in?',
      priorMessagesCount: 0,
      getKnowledgeEpoch: async () => 1,
      executeAi: async () => seededTurn1,
      cache,
      enabled: true,
      ttlSeconds: 60,
    });

    // Turn 1 in a fresh conversation hits exact cache
    const convId = '55555555-5555-4555-8555-555555555555';
    const turn1 = await executeWithExactCache({
      requestId: 'req-conv-turn-1',
      businessId: scopeBase.businessId,
      locationId: null,
      assistantId: scopeBase.assistantId,
      assistantVersionId: scopeBase.assistantVersionId,
      aiRuntimeFingerprint: 'fp-lg-mock',
      channel: 'playground',
      assistant,
      userMessage: 'What time is check-in?',
      priorMessagesCount: 0,
      getKnowledgeEpoch: async () => 1,
      executeAi: async () => {
        throw new Error('Turn 1 should hit exact cache');
      },
      cache,
      enabled: true,
      ttlSeconds: 60,
    });
    assert.equal(turn1.cacheHit, true);
    assert.equal(turn1.response.usage.totalTokens, 0);

    // Turn 2 in the same conversation includes Turn 1 messages and calls live LangGraph
    let langgraphCalls = 0;
    const turn2 = await executeWithExactCache({
      requestId: 'req-conv-turn-2',
      businessId: scopeBase.businessId,
      locationId: null,
      assistantId: scopeBase.assistantId,
      assistantVersionId: scopeBase.assistantVersionId,
      aiRuntimeFingerprint: 'fp-lg-mock',
      channel: 'playground',
      assistant,
      userMessage: 'Can I request early check-in?',
      priorMessagesCount: 2,
      getKnowledgeEpoch: async () => 1,
      executeAi: async () => {
        langgraphCalls += 1;
        return requestAiResponse({
          requestId: 'req-conv-turn-2',
          idempotencyKey: null,
          scope: { ...scopeBase, conversationId: convId },
          assistant,
          conversation: {
            messages: [
              { role: 'user', content: 'What time is check-in?', sequenceNumber: 1 },
              { role: 'assistant', content: turn1.response.answer, sequenceNumber: 2 },
            ],
            userMessage: 'Can I request early check-in?',
          },
        });
      },
      cache,
      enabled: true,
      ttlSeconds: 60,
    });
    assert.equal(turn2.cacheHit, false);
    assert.equal(langgraphCalls, 1);
    assert.equal(turn2.response.status, 'completed');
    assert.equal(turn2.response.requestId, 'req-conv-turn-2');
  } finally {
    let cursor = '0';
    do {
      const p = await redisClient.scan(cursor, { MATCH: `${prefix}:*`, COUNT: 100 });
      cursor = p.cursor;
      if (p.keys.length > 0) await redisClient.unlink(p.keys);
    } while (cursor !== '0');
    await redisClient.quit();
  }
});

