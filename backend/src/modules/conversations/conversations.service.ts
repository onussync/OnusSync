import { createHash, randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import type { AiCacheContext, AiCitation, AiTurnConsent } from '../../integrations/ai/ai-contract.js';
import {
  deleteAiConversationCheckpoints,
  getAiRuntimeFingerprint,
  requestAiResponse,
} from '../../integrations/ai/ai-client.js';
import { isRedisEnabled } from '../../integrations/redis/redis.js';
import type { AuthContext, TenantContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import {
  notifyConversationClosed, notifyHandoffReply, notifyHandoffStatus,
} from '../mobile-push/mobile-push.service.js';
import { findAssistantVersionForTenant } from '../assistants/assistants.repository.js';
import {
  recordAiTokenUsage,
  releaseAiRequest,
  reserveAiRequest,
  type AiUsageReservation,
} from '../entitlements/entitlements.repository.js';
import type { ApprovedToolId, KnowledgeScope } from '../assistants/assistants.types.js';
import { validateRetrievalCandidates } from '../retrieval/retrieval.repository.js';
import { getBusinessKnowledgeEpoch } from '../vector-cleanup/vector-cleanup.repository.js';
import { executeWithExactCache } from './exact-cache.js';
import { buildVisitorActionOutcome } from './visitor-action-outcome.js';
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
  processPendingCheckpointCleanupJobs,
  purgeConversationForTenant,
  purgeExpiredConversationsBatch,
  purgeExpiredVisitorSessions,
  releaseConversationTurnLease,
  renewConversationTurnLease,
  returnConversationToAi,
  softDeleteConversationForTenant,
  updateConversationStatusForTenant,
  verifyConversationTurnLease,
} from './conversations.repository.js';
import type {
  Conversation,
  ConversationChannel,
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
  StoredConversationChannel,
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
  const updated = await updateConversationStatusForTenant({
    businessId: tenant.businessId,
    conversationId,
    status,
    actorUserId: auth.user.id,
    actorRole: tenant.role,
  });
  if (updated.status === 'closed') {
    void notifyConversationClosed(tenant.businessId, conversationId, updated.messageCount);
  }

  return updated;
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

  return runConversationTurn({
    businessId: tenant.businessId,
    conversation,
    actor: { type: 'staff', userId: auth.user.id },
    input,
    ...(requestId !== undefined ? { requestId } : {}),
  });
}

/**
 * Who is submitting a turn. Staff turns (playground) use the assistant's full published policy.
 * Visitor turns are restricted to public knowledge and the visitor tool allowlist; the caller
 * must already have verified that the visitor session owns the conversation.
 */
export type ConversationTurnActor =
  | { type: 'staff'; userId: string }
  | { type: 'visitor'; sessionId: string }
  | { type: 'mobile'; endUserId: string }
  | { type: 'web'; endUserId: string };

/** Visitors and mobile end users are untrusted customers: public knowledge, restricted tools. */
export function isCustomerActor(actor: ConversationTurnActor): boolean {
  return actor.type !== 'staff';
}

/**
 * The AI service contract only knows the `playground` and `visitor` channels and the `staff` and
 * `visitor` actors. Mobile conversations are presented as `visitor` conversations, so the AI
 * service (and its contract validation) applies exactly the visitor restrictions. No second AI
 * path exists: the stored channel stays `mobile` for ownership, listing and analytics.
 */
export function toAiChannel(channel: StoredConversationChannel): ConversationChannel {
  return channel === 'mobile' || channel === 'web' ? 'visitor' : channel;
}

export function toAiActor(actor: ConversationTurnActor): { actorType: 'staff' | 'visitor'; actorId: string } {
  switch (actor.type) {
    case 'staff':
      return { actorType: 'staff', actorId: actor.userId };
    case 'visitor':
      return { actorType: 'visitor', actorId: actor.sessionId };
    case 'mobile':
    case 'web':
      return { actorType: 'visitor', actorId: actor.endUserId };
  }
}

/**
 * Conservative server-side token reservation for a single call. It includes the configured
 * maximum output, actual bounded prompt text, a default RAG context allowance and template/tool
 * overhead. The provider's reported usage replaces this estimate when the reservation settles.
 */
export function estimateAiTokenReservation(input: {
  systemInstructions: string;
  displayName: string;
  fallbackMessage: string;
  messages: Array<{ content: string }>;
  userMessage: string;
  maxOutputTokens: number;
}): number {
  const promptText = [input.systemInstructions, input.displayName, input.fallbackMessage,
    ...input.messages.map((message) => message.content), input.userMessage];
  const estimatedInputTokens = promptText.reduce(
    (sum, value) => sum + Math.ceil(Buffer.byteLength(value, 'utf8') / 3),
    0,
  );
  const retrievalContextEstimate = Math.ceil(6000 / 3);
  const promptOverheadEstimate = 1024;
  return estimatedInputTokens + retrievalContextEstimate + promptOverheadEstimate + input.maxOutputTokens;
}

/**
 * Tools a visitor turn may use (Step 12.01b), intersected with the assistant's own allowlist:
 * read-only availability, plus lead capture and booking requests, which the executor runs only
 * with the visitor's explicit consent (bookings still need staff approval). Human handoff is a
 * deliberate visitor action through its own endpoint, never a model decision on a visitor turn.
 */
export const VISITOR_ALLOWED_TOOLS: readonly ApprovedToolId[] = [
  'lookup_availability',
  'request_lead_capture',
  'request_appointment_booking',
];

/**
 * Knowledge scopes and tools an actor may use with an assistant version. Visitors never get
 * staff-only knowledge or tools outside VISITOR_ALLOWED_TOOLS, whatever the assistant says.
 */
export function resolveTurnPolicy(
  actor: ConversationTurnActor,
  version: { allowedTools: ApprovedToolId[]; allowedKnowledgeScopes: KnowledgeScope[] },
): { allowedTools: ApprovedToolId[]; allowedKnowledgeScopes: KnowledgeScope[] } {
  if (actor.type === 'staff') {
    return {
      allowedTools: version.allowedTools,
      allowedKnowledgeScopes: version.allowedKnowledgeScopes,
    };
  }

  return {
    allowedTools: version.allowedTools.filter((tool) => VISITOR_ALLOWED_TOOLS.includes(tool)),
    allowedKnowledgeScopes: version.allowedKnowledgeScopes.filter((scope) => scope === 'public'),
  };
}

/**
 * Consent the model may be told about: the same conditions the tool executor enforces (granted,
 * non-empty consent text; no scope list means every scope). Anything less is no consent. This
 * is context for the model only; the executor still checks consent before any business write.
 */
function consentIdempotencyFingerprint(consent: CreateTurnInput['consent']): string {
  const normalized = consent
    ? {
        granted: consent.granted === true,
        consentText: consent.consentText?.trim() ?? null,
        scope: consent.scope ? [...new Set(consent.scope)].sort() : null,
      }
    : null;
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');
}

export function verifiedConsentForAi(consent: CreateTurnInput['consent']): AiTurnConsent | null {
  if (!consent || consent.granted !== true || !consent.consentText?.trim()) {
    return null;
  }
  const grantedScopes = consent.scope && consent.scope.length > 0
    ? [...new Set(consent.scope)]
    : (['lead_capture', 'appointment_booking'] as const).slice();
  return { grantedScopes };
}

export async function runConversationTurn(params: {
  businessId: string;
  conversation: Conversation;
  actor: ConversationTurnActor;
  input: CreateTurnInput;
  requestId?: string;
}): Promise<ConversationTurnResult> {
  const { conversation, actor, input, requestId } = params;
  const tenant = { businessId: params.businessId };
  const authorUserId = actor.type === 'staff' ? actor.userId : null;

  if (conversation.status !== 'active') {
    throw new HttpError(
      409,
      'CONVERSATION_NOT_ACTIVE',
      'AI replies are disabled unless the conversation status is active.',
    );
  }

  const consentFingerprint = consentIdempotencyFingerprint(input.consent);

  if (input.idempotencyKey !== null) {
    const existingTurn = await findTurnByIdempotencyKey(
      tenant.businessId,
      conversation.id,
      input.idempotencyKey,
      input.content,
      consentFingerprint,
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

  const policy = resolveTurnPolicy(actor, assistantVersion);
  const verifiedConsent = verifiedConsentForAi(input.consent);
  if (isCustomerActor(actor) && policy.allowedKnowledgeScopes.length === 0) {
    throw new HttpError(
      409,
      'PUBLIC_KNOWLEDGE_UNAVAILABLE',
      'This assistant is not configured to answer visitors.',
    );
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

  // Mobile 02: tenant suspension, subscription status, and plan AI limits are enforced here,
  // server-side, for every channel. Reserved after the lease so a rejected concurrent turn on
  // the same conversation never consumes quota.
  let usageReservation: AiUsageReservation | null = null;
  let usageSettled = false;

  try {
    const contextMessages = await findRecentTurnContextMessages(
      tenant.businessId,
      conversation.id,
      assistantVersion.modelSettings.maxContextMessages,
    );
    usageReservation = await reserveAiRequest(tenant.businessId, {
      channel: conversation.channel,
      tokenBudget: estimateAiTokenReservation({
        systemInstructions: assistantVersion.systemInstructions,
        displayName: assistantVersion.displayName,
        fallbackMessage: assistantVersion.fallbackMessage,
        messages: contextMessages,
        userMessage: input.content,
        maxOutputTokens: assistantVersion.modelSettings.maxOutputTokens,
      }),
      ...(input.idempotencyKey ? { inFlightKey: `${conversation.id}:${input.idempotencyKey}` } : {}),
    });

    const assistantConfig = {
      displayName: assistantVersion.displayName,
      systemInstructions: assistantVersion.systemInstructions,
      fallbackMessage: assistantVersion.fallbackMessage,
      language: assistantVersion.language,
      tone: assistantVersion.tone,
      modelSettings: assistantVersion.modelSettings,
      allowedTools: policy.allowedTools,
      allowedKnowledgeScopes: policy.allowedKnowledgeScopes,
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
        allowedVisibilities: policy.allowedKnowledgeScopes,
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
      channel: toAiChannel(conversation.channel),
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
              channel: toAiChannel(conversation.channel),
              ...toAiActor(actor),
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
            ...(verifiedConsent !== null ? { consent: verifiedConsent } : {}),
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

    // The AI service answered: the request stays counted. Cache hits consumed no model tokens.
    usageSettled = true;
    if (usageReservation !== null) {
      const servedFromCache = cachedTurnResult.cacheHit || aiResponse.cache?.layer === 'semantic';
      await recordAiTokenUsage(
        usageReservation,
        servedFromCache
          ? { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheHit: true }
          : {
              inputTokens: aiResponse.usage.inputTokens,
              outputTokens: aiResponse.usage.outputTokens,
              totalTokens: aiResponse.usage.totalTokens,
            },
      );
    }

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

    // Proposals outside the actor's policy are rejected by the executor (TOOL_NOT_ALLOWED).
    // Visitor turns run with no staff identity.
    const toolExecutions = await executeToolProposals({
      businessId: tenant.businessId,
      locationId: conversation.locationId,
      conversationId: conversation.id,
      userId: actor.type === 'staff' ? actor.userId : null,
      actorType: isCustomerActor(actor) ? 'visitor' : 'staff',
      allowedTools: policy.allowedTools,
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
    // Visitor turns that proposed a lead or booking: the backend result, not the model's wording,
    // decides what the visitor reads (the model wrote its reply before execution).
    const actionOutcome =
      isCustomerActor(actor) ? await buildVisitorActionOutcome(tenant.businessId, toolExecutions) : null;
    if (actionOutcome !== null) {
      assistantAnswer = actionOutcome;
    } else if (failedProposals.length > 0 && isCustomerActor(actor)) {
      // Visitors get structured action results; the stored text carries no internal codes.
      assistantAnswer = `${aiResponse.answer}\n\n[Note: The requested action could not be completed and was not saved.]`;
    } else if (failedProposals.length > 0) {
      const codes = failedProposals.map((item) => item.code ?? item.status).join(', ');
      assistantAnswer = `${aiResponse.answer}\n\n[Note: Proposed action could not be completed (${codes}) and was not saved.]`;
    }

    const assistantMetadata: MessageMetadata = {
      mode: aiResponse.mode,
      model: aiResponse.model,
      promptVersion: aiResponse.promptVersion,
      grounded: actionOutcome === null && aiResponse.grounded,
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
      // An action-outcome reply is not based on the cited documents, so it carries no citations.
      citationsJson: actionOutcome === null && aiResponse.citations.length > 0 ? JSON.stringify(aiResponse.citations) : null,
      ...(actionOutcome !== null ? { answerSource: 'action_outcome' } : {}),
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
      channel: conversation.channel,
      authorUserId,
      userContent: input.content,
      userConsentHash: consentFingerprint,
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
  } catch (error) {
    // Failed before the AI service answered (AI unavailable, timeout): refund the request.
    if (usageReservation !== null && !usageSettled) {
      await releaseAiRequest(usageReservation).catch(() => undefined);
    }
    throw error;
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
  const accepted = await acceptConversationHandoff({
    businessId: tenant.businessId,
    conversationId,
    operatorUserId: auth.user.id,
  });
  // Mobile 11: tell the customer's devices (generic push, fire-and-forget; never blocks or fails this call).
  void notifyHandoffStatus(tenant.businessId, conversationId, 'accepted');

  return accepted;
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

  const posted = await appendConversationMessage({
    businessId: tenant.businessId,
    conversationId,
    role: 'operator',
    authorUserId: auth.user.id,
    content: input.content,
    metadata: {},
    idempotencyKey: input.idempotencyKey,
    operatorHandoff: { actorUserId: auth.user.id, actorRole: tenant.role },
  });
  // Mobile 11: generic push for a newly stored reply only (an idempotent replay creates nothing new).
  if (posted.created) {
    void notifyHandoffReply(tenant.businessId, conversationId, posted.message.id);
  }

  return posted;
}

export async function returnTenantConversationToAi(
  tenant: TenantContext,
  auth: AuthContext,
  conversationId: string,
): Promise<Conversation> {
  const returned = await returnConversationToAi({
    businessId: tenant.businessId,
    conversationId,
    actorUserId: auth.user.id,
    actorRole: tenant.role,
  });
  void notifyHandoffStatus(tenant.businessId, conversationId, 'returned_to_ai');

  return returned;
}

export interface RetentionPurgeResult {
  purgedConversations: number;
  purgedVisitorSessions: number;
  checkpointCleanup: { processed: number; completed: number; failed: number };
}

/**
 * Executes one bounded automated retention and cross-store cleanup pass:
 * purges expired conversations, retries pending LangGraph checkpoint cleanups,
 * and prunes unreferenced expired visitor sessions.
 */
export async function runRetentionPurgeOnce(options: {
  batchSize?: number;
  requestId?: string;
  deleteCheckpointsFn?: (businessId: string, conversationId: string) => Promise<void>;
} = {}): Promise<RetentionPurgeResult> {
  const batchSize = options.batchSize ?? 50;
  const purged = await purgeExpiredConversationsBatch(batchSize);
  const deleteCheckpoints =
    options.deleteCheckpointsFn ??
    ((businessId: string, conversationId: string) =>
      deleteAiConversationCheckpoints(businessId, conversationId, options.requestId));
  const checkpointCleanup = await processPendingCheckpointCleanupJobs(deleteCheckpoints, batchSize);
  const purgedVisitorSessions = await purgeExpiredVisitorSessions(batchSize);

  return {
    purgedConversations: purged.length,
    purgedVisitorSessions,
    checkpointCleanup,
  };
}
