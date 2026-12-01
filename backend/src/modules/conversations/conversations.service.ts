import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import type { AiCacheContext, AiCitation } from '../../integrations/ai/ai-contract.js';
import {
  deleteAiConversationCheckpoints,
  getAiRuntimeFingerprint,
  requestAiResponse,
} from '../../integrations/ai/ai-client.js';
import { isRedisEnabled } from '../../integrations/redis/redis.js';
import type { AuthContext, TenantContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { findAssistantVersionForTenant } from '../assistants/assistants.repository.js';
import { validateRetrievalCandidates } from '../retrieval/retrieval.repository.js';
import { getBusinessKnowledgeEpoch } from '../vector-cleanup/vector-cleanup.repository.js';
import { executeWithExactCache } from './exact-cache.js';
import {
  executeToolProposals,
  type ToolProposalExecutionResult,
} from './tool-proposal-executor.js';
import {
  acceptConversationHandoff,
  acquireConversationTurnLease,
  appendConversationMessage,
  cancelPendingApprovalsForConversation,
  createPlaygroundConversation,
  enqueueCheckpointCleanupJob,
  findActiveConversationForTenant,
  findRecentTurnContextMessages,
  findTurnByIdempotencyKey,
  getConversationOwnershipForOperatorMessage,
  listConversationsForTenant,
  listMessagesForConversation,
  markCheckpointCleanupCompleted,
  markCheckpointCleanupFailed,
  persistConversationTurn,
  purgeConversationForTenant,
  releaseConversationTurnLease,
  renewConversationTurnLease,
  returnConversationToAi,
  softDeleteConversationForTenant,
  updateConversationStatusForTenant,
  verifyConversationTurnLease,
} from './conversations.repository.js';
import type {
  Conversation,
  ConversationMessage,
  ConversationStatus,
  ConversationTurnResult,
  CreateConversationInput,
  CreateMessageInput,
  CreateTurnInput,
  ListConversationsFilter,
  ListMessagesQuery,
  MessageMetadata,
  PaginationMeta,
} from './conversations.types.js';

function aiSummaryFromMetadata(metadata: MessageMetadata): ConversationTurnResult['ai'] {
  const intField = (key: string): number => {
    const val = metadata[key];
    return typeof val === 'number' && Number.isInteger(val) && val >= 0 ? val : 0;
  };
  const strField = (key: string, fallback: string): string => {
    const val = metadata[key];
    return typeof val === 'string' && val ? val : fallback;
  };

  return {
    mode: strField('mode', 'mock'),
    model: strField('model', 'mock'),
    promptVersion: strField('promptVersion', 'respond-v1'),
    grounded: metadata.grounded === true,
    status: strField('aiStatus', 'completed'),
    requestId: strField('requestId', ''),
    usage: {
      inputTokens: intField('inputTokens'),
      outputTokens: intField('outputTokens'),
      totalTokens: intField('totalTokens'),
      latencyMs: intField('latencyMs'),
    },
  };
}

export async function createStaffConversation(
  tenant: TenantContext,
  auth: AuthContext,
  input: CreateConversationInput,
): Promise<{ conversation: Conversation; created: boolean }> {
  return createPlaygroundConversation(tenant.businessId, auth.user.id, input);
}

export async function getTenantConversations(
  tenant: TenantContext,
  filter: ListConversationsFilter,
): Promise<{ conversations: Conversation[]; pagination: PaginationMeta }> {
  return listConversationsForTenant(tenant.businessId, filter);
}

export async function getTenantConversationById(
  tenant: TenantContext,
  conversationId: string,
): Promise<Conversation> {
  const conversation = await findActiveConversationForTenant(tenant.businessId, conversationId);

  if (!conversation) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  return conversation;
}

// Allowed transitions: see status-transitions.ts. Closing cancels pending approvals and ends
// open handoffs inside the same transaction as the status change (previously the approvals
// were cancelled in a second, separate statement after the update had committed).
export async function updateTenantConversationStatus(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
  status: ConversationStatus,
): Promise<Conversation> {
  return updateConversationStatusForTenant({
    businessId: tenant.businessId,
    conversationId,
    status,
    actorUserId: auth.user.id,
    actorRole: tenant.role,
  });
}

export async function getTenantConversationMessages(
  tenant: TenantContext,
  conversationId: string,
  query: ListMessagesQuery,
): Promise<{ messages: ConversationMessage[]; pagination: PaginationMeta }> {
  const result = await listMessagesForConversation(tenant.businessId, conversationId, query);

  if (!result) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  return result;
}

export async function postStaffConversationMessage(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
  input: CreateMessageInput,
): Promise<{ message: ConversationMessage; created: boolean }> {
  return appendConversationMessage({
    businessId: tenant.businessId,
    conversationId,
    role: input.role,
    authorUserId: auth.user.id,
    content: input.content,
    metadata: input.metadata,
    idempotencyKey: input.idempotencyKey,
  });
}

export async function executeStaffConversationTurn(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
  input: CreateTurnInput,
  requestId?: string,
): Promise<ConversationTurnResult> {
  const conversation = await findActiveConversationForTenant(tenant.businessId, conversationId);

  if (!conversation) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  if (conversation.channel !== 'playground') {
    throw new HttpError(
      403,
      'FORBIDDEN_CONVERSATION_CHANNEL',
      'Staff turn endpoint supports playground conversations only.',
    );
  }

  if (conversation.status !== 'active') {
    throw new HttpError(
      409,
      'CONVERSATION_NOT_ACTIVE',
      'AI replies are disabled unless the conversation status is active.',
    );
  }

  if (input.idempotencyKey !== null) {
    const existingTurn = await findTurnByIdempotencyKey(
      tenant.businessId,
      conversation.id,
      input.idempotencyKey,
      input.content,
    );

    if (existingTurn) {
      let replayedExecutions: ToolProposalExecutionResult[] = [];
      if (typeof existingTurn.assistantMessage.metadata.toolExecutionsJson === 'string') {
        try {
          replayedExecutions = JSON.parse(
            existingTurn.assistantMessage.metadata.toolExecutionsJson,
          ) as ToolProposalExecutionResult[];
        } catch {
          replayedExecutions = [];
        }
      }
      return {
        conversationId: conversation.id,
        assistantVersionId: conversation.assistantVersionId,
        userMessage: existingTurn.userMessage,
        assistantMessage: existingTurn.assistantMessage,
        ai: aiSummaryFromMetadata(existingTurn.assistantMessage.metadata),
        toolExecutions: replayedExecutions,
        created: false,
      };
    }
  }

  const assistantVersion = await findAssistantVersionForTenant(
    tenant.businessId,
    conversation.assistantId,
    conversation.assistantVersionId,
  );

  if (!assistantVersion) {
    throw new HttpError(404, 'ASSISTANT_VERSION_NOT_FOUND', 'Bound assistant version not found.');
  }

  const effectiveRequestId = requestId ?? randomUUID();
  const leaseAcquired = await acquireConversationTurnLease({
    businessId: tenant.businessId,
    conversationId: conversation.id,
    requestId: effectiveRequestId,
    ttlMs: env.aiServiceTimeoutMs + 5000,
  });

  if (!leaseAcquired) {
    throw new HttpError(
      409,
      'CONVERSATION_TURN_IN_PROGRESS',
      'Another turn is currently in progress for this conversation.',
    );
  }

  try {
    const contextMessages = await findRecentTurnContextMessages(
      tenant.businessId,
      conversation.id,
      assistantVersion.modelSettings.maxContextMessages,
    );

    const assistantConfig = {
      displayName: assistantVersion.displayName,
      systemInstructions: assistantVersion.systemInstructions,
      fallbackMessage: assistantVersion.fallbackMessage,
      language: assistantVersion.language,
      tone: assistantVersion.tone,
      modelSettings: assistantVersion.modelSettings,
      allowedTools: assistantVersion.allowedTools,
      allowedKnowledgeScopes: assistantVersion.allowedKnowledgeScopes,
      knowledgeLocationScope: assistantVersion.knowledgeLocationScope,
      knowledgeLocationIds: assistantVersion.knowledgeLocationIds,
    };

    const aiRuntimeFingerprint =
      isRedisEnabled() && env.redisExactCacheEnabled && contextMessages.length === 0
        ? await getAiRuntimeFingerprint(effectiveRequestId)
        : null;

    const allowedLocationIds =
      assistantVersion.knowledgeLocationScope === 'business_wide'
        ? null
        : assistantVersion.knowledgeLocationScope === 'assigned_location'
          ? conversation.locationId
            ? [conversation.locationId]
            : []
          : assistantVersion.knowledgeLocationIds;

    const verifyCachedCitations = async (citations: AiCitation[]): Promise<boolean> => {
      const validated = await validateRetrievalCandidates({
        businessId: tenant.businessId,
        allowedVisibilities: assistantVersion.allowedKnowledgeScopes,
        allowedLocationIds,
        includeBusinessWide: assistantVersion.knowledgeLocationScope === 'business_wide',
        candidates: citations.map((cite) => ({
          chunkId: cite.chunkId,
          documentId: cite.sourceId,
          documentVersionId: null,
          score: 1,
        })),
      });
      const byChunkId = new Map(validated.map((row) => [row.chunkId, row.documentId]));
      return citations.every((cite) => byChunkId.get(cite.chunkId) === cite.sourceId);
    };

    const cachedTurnResult = await executeWithExactCache({
      requestId: effectiveRequestId,
      businessId: tenant.businessId,
      locationId: conversation.locationId,
      assistantId: conversation.assistantId,
      assistantVersionId: conversation.assistantVersionId,
      aiRuntimeFingerprint,
      channel: conversation.channel,
      assistant: assistantConfig,
      userMessage: input.content,
      priorMessagesCount: contextMessages.length,
      consentGranted: input.consent?.granted === true,
      getKnowledgeEpoch: async () => (await getBusinessKnowledgeEpoch(tenant.businessId)).knowledgeEpoch,
      verifyCachedCitations,
      executeAi: async (cacheContext) => {
        const callAi = (context: AiCacheContext | null) =>
          requestAiResponse({
            requestId: effectiveRequestId,
            idempotencyKey: input.idempotencyKey,
            scope: {
              businessId: tenant.businessId,
              locationId: conversation.locationId,
              assistantId: conversation.assistantId,
              assistantVersionId: conversation.assistantVersionId,
              conversationId: conversation.id,
              channel: conversation.channel,
              actorType: 'staff',
              actorId: auth.user.id,
            },
            assistant: assistantConfig,
            conversation: {
              messages: contextMessages.map((msg) => ({
                role: msg.role,
                content: msg.content,
                sequenceNumber: msg.sequenceNumber,
              })),
              userMessage: input.content,
            },
            ...(context !== null ? { cacheContext: context } : {}),
          });
        const response = await callAi(cacheContext);
        if (response.cache?.layer !== 'semantic') {
          return response;
        }
        // Defense in depth: Node.js re-authorizes semantic-hit citations before serving them.
        const authorized = await verifyCachedCitations(response.citations).catch(() => false);
        if (authorized && cacheContext !== null) {
          return response;
        }
        return callAi(cacheContext === null ? null : { ...cacheContext, semanticCacheAllowed: false });
      },
    });
    const aiResponse = cachedTurnResult.response;

    const stillActive = await findActiveConversationForTenant(tenant.businessId, conversation.id);
    if (!stillActive || stillActive.status !== 'active') {
      await cleanupConversationCheckpointsSafely(
        tenant.businessId,
        conversation.id,
        'soft_delete',
        effectiveRequestId,
      );
      throw new HttpError(
        409,
        'CONVERSATION_NO_LONGER_ACTIVE',
        'Conversation was deleted or paused while the turn was executing.',
      );
    }

    const leaseStillValid = await renewConversationTurnLease({
      businessId: tenant.businessId,
      conversationId: conversation.id,
      requestId: effectiveRequestId,
      ttlMs: 10_000,
    });
    if (!leaseStillValid) {
      throw new HttpError(
        409,
        'CONVERSATION_TURN_LEASE_LOST',
        'Conversation turn lease expired before business operations could execute.',
      );
    }

    const toolExecutions = await executeToolProposals({
      businessId: tenant.businessId,
      locationId: conversation.locationId,
      conversationId: conversation.id,
      userId: auth.user.id,
      allowedTools: assistantVersion.allowedTools,
      turnIdempotencyKey: input.idempotencyKey,
      aiRequestId: aiResponse.requestId,
      consent: input.consent,
      pendingInterrupt: aiResponse.pendingInterrupt,
      proposals: aiResponse.toolProposals,
    });

    const failedProposals = toolExecutions.filter(
      (item) => item.status === 'rejected' || item.status === 'failed',
    );
    let assistantAnswer = aiResponse.answer;
    if (failedProposals.length > 0) {
      const codes = failedProposals.map((item) => item.code ?? item.status).join(', ');
      assistantAnswer = `${aiResponse.answer}\n\n[Note: Proposed action could not be completed (${codes}) and was not saved.]`;
    }

    const assistantMetadata: MessageMetadata = {
      mode: aiResponse.mode,
      model: aiResponse.model,
      promptVersion: aiResponse.promptVersion,
      grounded: aiResponse.grounded,
      aiStatus: aiResponse.status,
      requestId: aiResponse.requestId,
      inputTokens: aiResponse.usage.inputTokens,
      outputTokens: aiResponse.usage.outputTokens,
      totalTokens: aiResponse.usage.totalTokens,
      latencyMs: aiResponse.usage.latencyMs,
      cacheHit: cachedTurnResult.cacheHit || aiResponse.cache?.layer === 'semantic',
      cacheLayer: cachedTurnResult.cacheHit
        ? 'exact'
        : aiResponse.cache?.layer === 'semantic'
          ? 'semantic'
          : null,
      ...(aiResponse.cache?.layer === 'semantic'
        ? { semanticSimilarity: aiResponse.cache.similarity }
        : {}),
      citationsJson: aiResponse.citations.length > 0 ? JSON.stringify(aiResponse.citations) : null,
      toolExecutionsJson: toolExecutions.length > 0 ? JSON.stringify(toolExecutions) : null,
    };

    const leaseBeforePersist = await verifyConversationTurnLease({
      businessId: tenant.businessId,
      conversationId: conversation.id,
      requestId: effectiveRequestId,
    });
    if (!leaseBeforePersist) {
      throw new HttpError(
        409,
        'CONVERSATION_TURN_LEASE_LOST',
        'Conversation turn lease expired before persisting turn.',
      );
    }

    const persisted = await persistConversationTurn({
      businessId: tenant.businessId,
      conversationId: conversation.id,
      authorUserId: auth.user.id,
      userContent: input.content,
      assistantContent: assistantAnswer,
      assistantMetadata,
      idempotencyKey: input.idempotencyKey,
      allowPendingHuman: toolExecutions.some(
        (item) => item.toolName === 'request_human_handoff' && item.status === 'executed',
      ),
    });

    return {
      conversationId: conversation.id,
      assistantVersionId: conversation.assistantVersionId,
      userMessage: persisted.userMessage,
      assistantMessage: persisted.assistantMessage,
      ai: aiSummaryFromMetadata(persisted.assistantMessage.metadata),
      toolExecutions,
      created: persisted.created,
    };
  } finally {
    await releaseConversationTurnLease(
      tenant.businessId,
      conversation.id,
      effectiveRequestId,
    ).catch(() => undefined);
  }
}

async function cleanupConversationCheckpointsSafely(
  businessId: string,
  conversationId: string,
  reason: 'soft_delete' | 'purge' | 'retention',
  requestId?: string,
): Promise<void> {
  try {
    const job = await enqueueCheckpointCleanupJob({
      businessId,
      conversationId,
      reason,
    });
    try {
      await deleteAiConversationCheckpoints(businessId, conversationId, requestId);
      await markCheckpointCleanupCompleted(job.id);
    } catch (error) {
      const code = error instanceof HttpError ? error.code : 'CHECKPOINT_CLEANUP_FAILED';
      await markCheckpointCleanupFailed(job.id, code);
    }
  } catch {
    // Authoritative conversation deletion must not fail if checkpoint cleanup tracking fails.
  }
}

export async function deleteTenantConversation(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
): Promise<{ id: string; deletedAt: Date }> {
  const deleted = await softDeleteConversationForTenant(
    tenant.businessId,
    conversationId,
    auth.user.id,
  );

  if (!deleted) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  await cancelPendingApprovalsForConversation(tenant.businessId, conversationId, auth.user.id);

  await cleanupConversationCheckpointsSafely(
    tenant.businessId,
    conversationId,
    'soft_delete',
  );

  return deleted;
}

export async function purgeTenantConversation(
  tenant: TenantContext,
  conversationId: string,
): Promise<void> {
  const purged = await purgeConversationForTenant(tenant.businessId, conversationId);

  if (!purged) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  await cleanupConversationCheckpointsSafely(
    tenant.businessId,
    conversationId,
    'purge',
  );
}

export async function acceptTenantConversationHandoff(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
) {
  return acceptConversationHandoff({
    businessId: tenant.businessId,
    conversationId,
    operatorUserId: auth.user.id,
  });
}

export async function postOperatorHandoffMessage(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
  input: { content: string; idempotencyKey: string | null },
): Promise<{ message: ConversationMessage; created: boolean }> {
  const ownership = await getConversationOwnershipForOperatorMessage(
    tenant.businessId,
    conversationId,
  );
  if (!ownership) {
    throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }
  if (ownership.status !== 'pending_human' && ownership.status !== 'human_active') {
    throw new HttpError(
      409,
      'CONVERSATION_NOT_IN_HANDOFF',
      'Operator replies are allowed only when conversation is in pending_human or human_active status.',
    );
  }
  if (
    ownership.status === 'human_active' &&
    ownership.assignedOperatorUserId &&
    ownership.assignedOperatorUserId !== auth.user.id &&
    tenant.role !== 'owner'
  ) {
    throw new HttpError(
      403,
      'HANDOFF_OWNED_BY_OTHER_OPERATOR',
      'Only the assigned operator or business owner can reply to this conversation.',
    );
  }

  return appendConversationMessage({
    businessId: tenant.businessId,
    conversationId,
    role: 'operator',
    authorUserId: auth.user.id,
    content: input.content,
    metadata: {},
    idempotencyKey: input.idempotencyKey,
  });
}

export async function returnTenantConversationToAi(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
): Promise<Conversation> {
  return returnConversationToAi({
    businessId: tenant.businessId,
    conversationId,
    actorUserId: auth.user.id,
    actorRole: tenant.role,
  });
}
