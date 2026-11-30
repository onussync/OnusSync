import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateAiRespondRequest,
  validateAiRespondResponse,
} from '../dist/integrations/ai/ai-contract.js';
import {
  executeWithExactCache,
  isExactCacheEligibleResponse,
} from '../dist/modules/conversations/exact-cache.js';

const REQUEST_ID = 'req_semantic_cache_01';
const UUIDS = {
  business: '11111111-1111-4111-8111-111111111111',
  assistant: '22222222-2222-4222-8222-222222222222',
  version: '33333333-3333-4333-8333-333333333333',
  conversation: '44444444-4444-4444-8444-444444444444',
  actor: '55555555-5555-4555-8555-555555555555',
};

const assistant = {
  displayName: 'Hotel Helper',
  systemInstructions: 'Answer from hotel knowledge.',
  fallbackMessage: 'Sorry',
  language: 'en',
  tone: 'professional',
  modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 },
  allowedTools: [],
  allowedKnowledgeScopes: ['public'],
  knowledgeLocationScope: 'business_wide',
  knowledgeLocationIds: [],
};

const grounded = {
  contractVersion: '1.0',
  requestId: REQUEST_ID,
  mode: 'gemini',
  model: 'gemini-test',
  promptVersion: 'rag-v1',
  grounded: true,
  status: 'completed',
  answer: 'Check-in is at 14:00.',
  citations: [{ sourceId: UUIDS.business, chunkId: UUIDS.assistant, title: 'hotel.txt' }],
  toolProposals: [],
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, latencyMs: 100 },
};

function baseRequest(extra = {}) {
  return {
    contractVersion: '1.0',
    requestId: REQUEST_ID,
    idempotencyKey: null,
    deadlineAtMs: Date.now() + 10_000,
    scope: {
      businessId: UUIDS.business,
      locationId: null,
      assistantId: UUIDS.assistant,
      assistantVersionId: UUIDS.version,
      conversationId: UUIDS.conversation,
      channel: 'playground',
      actorType: 'staff',
      actorId: UUIDS.actor,
    },
    assistant,
    conversation: { messages: [], userMessage: 'What time is check-in?' },
    ...extra,
  };
}

function memoryCache() {
  const store = new Map();
  return {
    store,
    async getJson(scope, validate) {
      const raw = store.get(JSON.stringify(scope));
      return raw === undefined ? null : validate(raw);
    },
    async setJson(scope, value) {
      store.set(JSON.stringify(scope), value);
      return true;
    },
    async acquireLock() {
      return { acquired: true, ownerToken: 'owner' };
    },
    async releaseLock() {},
  };
}

test('AI contract carries optional cacheContext and strict semantic cache marker', () => {
  const request = validateAiRespondRequest(
    baseRequest({ cacheContext: { knowledgeEpoch: 3, semanticCacheAllowed: true } }),
  );
  assert.deepEqual(request.cacheContext, { knowledgeEpoch: 3, semanticCacheAllowed: true });
  assert.equal(validateAiRespondRequest(baseRequest()).cacheContext, undefined);
  for (const bad of [
    { knowledgeEpoch: 0, semanticCacheAllowed: true },
    { knowledgeEpoch: 1, semanticCacheAllowed: 'yes' },
    { knowledgeEpoch: 1, semanticCacheAllowed: true, extra: 1 },
  ]) {
    assert.throws(() => validateAiRespondRequest(baseRequest({ cacheContext: bad })));
  }

  const hit = validateAiRespondResponse({ ...grounded, cache: { layer: 'semantic', similarity: 0.93 } }, REQUEST_ID);
  assert.deepEqual(hit.cache, { layer: 'semantic', similarity: 0.93 });
  for (const bad of [
    { layer: 'exact', similarity: 0.9 },
    { layer: 'semantic', similarity: 1.5 },
    { layer: 'semantic', similarity: 0.9, entryId: 'x' },
  ]) {
    assert.throws(() => validateAiRespondResponse({ ...grounded, cache: bad }, REQUEST_ID));
  }
});

test('exact cache passes semantic context only for eligible turns and never stores semantic hits', async () => {
  const cache = memoryCache();
  const contexts = [];
  const common = {
    requestId: REQUEST_ID,
    businessId: UUIDS.business,
    locationId: null,
    assistantId: UUIDS.assistant,
    assistantVersionId: UUIDS.version,
    aiRuntimeFingerprint: 'fp1',
    channel: 'playground',
    assistant,
    priorMessagesCount: 0,
    getKnowledgeEpoch: async () => 7,
    cache,
    enabled: true,
    singleflightWaitMs: 0,
  };

  const semanticHit = { ...grounded, usage: { ...grounded.usage, totalTokens: 0 }, cache: { layer: 'semantic', similarity: 0.91 } };
  assert.equal(isExactCacheEligibleResponse(semanticHit), false);

  const first = await executeWithExactCache({
    ...common,
    userMessage: 'What time is check-in?',
    executeAi: async (context) => {
      contexts.push(context);
      return semanticHit;
    },
  });
  assert.equal(first.cacheHit, false);
  assert.deepEqual(contexts[0], { knowledgeEpoch: 7, semanticCacheAllowed: true });
  assert.equal(cache.store.size, 0, 'semantic hits must not be copied into the exact cache');

  await executeWithExactCache({
    ...common,
    userMessage: 'What time is check-in?',
    priorMessagesCount: 2,
    executeAi: async (context) => {
      contexts.push(context);
      return grounded;
    },
  });
  assert.equal(contexts[1], null, 'multi-turn turns get no semantic cache context');

  await executeWithExactCache({
    ...common,
    userMessage: 'Book a Deluxe room for me',
    executeAi: async (context) => {
      contexts.push(context);
      return grounded;
    },
  });
  assert.equal(contexts[2], null, 'tool/personal turns get no semantic cache context');

  await executeWithExactCache({
    ...common,
    aiRuntimeFingerprint: null,
    userMessage: 'What time is check-in?',
    executeAi: async (context) => {
      contexts.push(context);
      return grounded;
    },
  });
  assert.equal(contexts[3], null, 'unverified AI runtime gets no semantic cache context');
});

test('retrieval candidate validation accepts a null version claim but still validates explicit ones', async () => {
  const { validateRetrievalCandidatesInput } = await import('../dist/modules/retrieval/retrieval.validation.js');
  const body = (documentVersionId) => ({
    businessId: UUIDS.business,
    allowedVisibilities: ['public'],
    allowedLocationIds: null,
    includeBusinessWide: true,
    candidates: [{ documentId: UUIDS.assistant, documentVersionId, chunkId: UUIDS.version, score: 1 }],
  });
  assert.equal(validateRetrievalCandidatesInput(body(null)).candidates[0].documentVersionId, null);
  assert.equal(validateRetrievalCandidatesInput(body(UUIDS.actor)).candidates[0].documentVersionId, UUIDS.actor);
  assert.throws(() => validateRetrievalCandidatesInput(body('')));
  assert.throws(() => validateRetrievalCandidatesInput(body('not-a-uuid')));
});
