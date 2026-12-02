import { createHash } from 'node:crypto';
import { env } from '../../config/env.js';
import type {
  AiCacheContext,
  AiCitation,
  AiRespondRequest,
  AiRespondResponse,
} from '../../integrations/ai/ai-contract.js';
import { scopedRedisCache, type ScopedRedisCache } from '../../integrations/redis/cache.js';
import { isRedisEnabled } from '../../integrations/redis/redis.js';
import type { ConversationChannel } from './conversations.types.js';

const NON_CACHEABLE_QUERY_PATTERN =
  /\b(my|mine|i want|i'd like|i need to|book|booking|appointment|slot|availability|available|schedule|reschedule|cancel|approve|reject|lead|contact me|call me|email me|human|operator|agent|representative|handoff)\b/i;

export interface ExactCacheIdentityInput {
  businessId: string;
  locationId: string | null;
  assistantId: string;
  assistantVersionId: string;
  knowledgeEpoch: number;
  aiRuntimeFingerprint: string;
  channel: ConversationChannel;
  assistant: AiRespondRequest['assistant'];
  userMessage: string;
}

export interface CachedExactAiPayload {
  businessId: string;
  locationId: string | null;
  assistantVersionId: string;
  knowledgeEpoch: number;
  mode: AiRespondResponse['mode'];
  model: string;
  promptVersion: string;
  grounded: true;
  status: 'completed';
  answer: string;
  citations: AiCitation[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    latencyMs: number;
  };
}

export function isExactCacheEligibleInput(options: {
  userMessage: string;
  priorMessagesCount: number;
  consentGranted?: boolean;
}): boolean {
  if (options.priorMessagesCount > 0 || options.consentGranted === true) {
    return false;
  }
  const trimmed = options.userMessage.trim();
  if (trimmed.length === 0 || trimmed.length > 1000) {
    return false;
  }
  if (NON_CACHEABLE_QUERY_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

export function isExactCacheEligibleResponse(response: AiRespondResponse): boolean {
  return (
    response.status === 'completed' &&
    response.cache === undefined &&
    response.grounded === true &&
    response.citations.length > 0 &&
    response.toolProposals.length === 0 &&
    (response.pendingInterrupt === undefined || response.pendingInterrupt === null) &&
    response.answer.trim().length > 0
  );
}

export function buildExactCacheKeyHash(input: ExactCacheIdentityInput): string {
  const normalizedQuery = input.userMessage.trim().replace(/\s+/g, ' ').toLowerCase();
  const configHash = createHash('sha256')
    .update(
      JSON.stringify({
        displayName: input.assistant.displayName,
        systemInstructions: input.assistant.systemInstructions,
        fallbackMessage: input.assistant.fallbackMessage,
        language: input.assistant.language,
        tone: input.assistant.tone,
        allowedTools: [...input.assistant.allowedTools].sort(),
      }),
    )
    .digest('hex');

  return createHash('sha256')
    .update(
      JSON.stringify({
        businessId: input.businessId,
        locationId: input.locationId ?? null,
        assistantId: input.assistantId,
        assistantVersionId: input.assistantVersionId,
        knowledgeEpoch: input.knowledgeEpoch,
        aiRuntimeFingerprint: input.aiRuntimeFingerprint,
        channel: input.channel,
        allowedKnowledgeScopes: [...input.assistant.allowedKnowledgeScopes].sort(),
        knowledgeLocationScope: input.assistant.knowledgeLocationScope,
        knowledgeLocationIds: [...input.assistant.knowledgeLocationIds].sort(),
        modelSettings: input.assistant.modelSettings,
        configHash,
        normalizedQuery,
      }),
    )
    .digest('hex');
}

export function validateCachedExactPayload(
  raw: unknown,
  expected: {
    businessId: string;
    locationId: string | null;
    assistantVersionId: string;
    knowledgeEpoch: number;
  },
): CachedExactAiPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (
    record.businessId !== expected.businessId ||
    (record.locationId ?? null) !== expected.locationId ||
    record.assistantVersionId !== expected.assistantVersionId ||
    record.knowledgeEpoch !== expected.knowledgeEpoch ||
    record.grounded !== true ||
    record.status !== 'completed' ||
    typeof record.mode !== 'string' ||
    typeof record.model !== 'string' ||
    typeof record.promptVersion !== 'string' ||
    typeof record.answer !== 'string' ||
    record.answer.trim().length === 0 ||
    !Array.isArray(record.citations) ||
    record.citations.length === 0
  ) {
    return null;
  }

  for (const cite of record.citations) {
    if (
      typeof cite !== 'object' ||
      cite === null ||
      typeof (cite as Record<string, unknown>).sourceId !== 'string' ||
      typeof (cite as Record<string, unknown>).chunkId !== 'string' ||
      typeof (cite as Record<string, unknown>).title !== 'string'
    ) {
      return null;
    }
  }

  const usage = record.usage as Record<string, unknown> | undefined;
  if (
    typeof usage !== 'object' ||
    usage === null ||
    typeof usage.inputTokens !== 'number' ||
    typeof usage.outputTokens !== 'number' ||
    typeof usage.totalTokens !== 'number' ||
    typeof usage.latencyMs !== 'number'
  ) {
    return null;
  }

  return record as unknown as CachedExactAiPayload;
}

function toAiRespondResponse(
  cached: CachedExactAiPayload,
  requestId: string,
): AiRespondResponse {
  return {
    contractVersion: '1.0',
    requestId,
    mode: cached.mode,
    model: cached.model,
    promptVersion: cached.promptVersion,
    grounded: true,
    status: 'completed',
    answer: cached.answer,
    citations: cached.citations,
    toolProposals: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      latencyMs: 0,
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function executeWithExactCache(options: {
  requestId: string;
  businessId: string;
  locationId: string | null;
  assistantId: string;
  assistantVersionId: string;
  aiRuntimeFingerprint: string | null;
  channel: ConversationChannel;
  assistant: AiRespondRequest['assistant'];
  userMessage: string;
  priorMessagesCount: number;
  consentGranted?: boolean;
  getKnowledgeEpoch: () => Promise<number>;
  verifyCachedCitations?: (citations: AiCitation[]) => Promise<boolean>;
  /** Receives the semantic cache context (null when the turn is not cache-eligible). */
  executeAi: (cacheContext: AiCacheContext | null) => Promise<AiRespondResponse>;
  cache?: ScopedRedisCache;
  enabled?: boolean;
  ttlSeconds?: number;
  singleflightWaitMs?: number;
  singleflightLockTtlSeconds?: number;
}): Promise<{ response: AiRespondResponse; cacheHit: boolean; knowledgeEpoch: number | null }> {
  const cacheEnabled =
    options.enabled ?? (isRedisEnabled() && env.redisExactCacheEnabled);

  if (
    !cacheEnabled ||
    options.aiRuntimeFingerprint === null ||
    !isExactCacheEligibleInput({
      userMessage: options.userMessage,
      priorMessagesCount: options.priorMessagesCount,
      ...(options.consentGranted !== undefined ? { consentGranted: options.consentGranted } : {}),
    })
  ) {
    return { response: await options.executeAi(null), cacheHit: false, knowledgeEpoch: null };
  }

  const cache = options.cache ?? scopedRedisCache;
  const ttlSeconds = options.ttlSeconds ?? env.redisExactCacheTtlSeconds;
  const waitMs = options.singleflightWaitMs ?? env.redisSingleflightWaitMs;
  const lockTtlSeconds = options.singleflightLockTtlSeconds ?? env.redisSingleflightLockTtlSeconds;

  const preEpoch = await options.getKnowledgeEpoch();
  const versionTag = `e${preEpoch}`;
  const keyHash = buildExactCacheKeyHash({
    businessId: options.businessId,
    locationId: options.locationId,
    assistantId: options.assistantId,
    assistantVersionId: options.assistantVersionId,
    knowledgeEpoch: preEpoch,
    aiRuntimeFingerprint: options.aiRuntimeFingerprint,
    channel: options.channel,
    assistant: options.assistant,
    userMessage: options.userMessage,
  });

  const cacheScope = {
    businessId: options.businessId,
    namespace: 'exact_ai',
    version: versionTag,
    key: keyHash,
  };
  const lockScope = {
    businessId: options.businessId,
    namespace: 'exact_ai_lock',
    version: versionTag,
    key: keyHash,
  };

  const expected = {
    businessId: options.businessId,
    locationId: options.locationId,
    assistantVersionId: options.assistantVersionId,
    knowledgeEpoch: preEpoch,
  };

  const verifyAndServe = async (hit: CachedExactAiPayload | null) => {
    if (!hit) {
      return null;
    }
    if (options.verifyCachedCitations) {
      try {
        const valid = await options.verifyCachedCitations(hit.citations);
        if (!valid) {
          return null;
        }
      } catch {
        return null;
      }
    }
    return {
      response: toAiRespondResponse(hit, options.requestId),
      cacheHit: true,
      knowledgeEpoch: preEpoch,
    };
  };

  const cachedHit = await cache.getJson(cacheScope, (raw) =>
    validateCachedExactPayload(raw, expected),
  );
  const verifiedHit = await verifyAndServe(cachedHit);
  if (verifiedHit) {
    return verifiedHit;
  }

  const lock = await cache.acquireLock(lockScope, lockTtlSeconds);
  if (!lock.acquired && waitMs > 0) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await sleep(Math.min(100, Math.max(10, deadline - Date.now())));
      const waitedHit = await cache.getJson(cacheScope, (raw) =>
        validateCachedExactPayload(raw, expected),
      );
      const verifiedWaitedHit = await verifyAndServe(waitedHit);
      if (verifiedWaitedHit) {
        return verifiedWaitedHit;
      }
    }
  }

  try {
    // Semantic hits come back with response.cache set and are never stored in the exact cache.
    const aiResponse = await options.executeAi({ knowledgeEpoch: preEpoch, semanticCacheAllowed: true });
    if (isExactCacheEligibleResponse(aiResponse)) {
      const postEpoch = await options.getKnowledgeEpoch();
      if (postEpoch === preEpoch) {
        const payload: CachedExactAiPayload = {
          businessId: options.businessId,
          locationId: options.locationId,
          assistantVersionId: options.assistantVersionId,
          knowledgeEpoch: preEpoch,
          mode: aiResponse.mode,
          model: aiResponse.model,
          promptVersion: aiResponse.promptVersion,
          grounded: true,
          status: 'completed',
          answer: aiResponse.answer,
          citations: aiResponse.citations,
          usage: aiResponse.usage,
        };
        await cache.setJson(cacheScope, payload, ttlSeconds);
      }
    }
    return { response: aiResponse, cacheHit: false, knowledgeEpoch: preEpoch };
  } finally {
    if (lock.acquired) {
      await cache.releaseLock(lockScope, lock.ownerToken);
    }
  }
}

