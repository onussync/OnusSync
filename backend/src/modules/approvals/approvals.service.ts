import { randomUUID } from 'node:crypto';
import { requestAiResume } from '../../integrations/ai/ai-client.js';
import type { AuthContext, TenantContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { getBookingRequestById } from '../appointments/appointments.repository.js';
import { findAssistantVersionForTenant } from '../assistants/assistants.repository.js';
import {
  resolveTurnPolicy,
  toAiActor,
  toAiChannel,
  type ConversationTurnActor,
} from '../conversations/conversations.service.js';
import {
  acquireConversationTurnLease,
  appendConversationMessage,
  findActiveConversationForTenant,
  releaseConversationTurnLease,
} from '../conversations/conversations.repository.js';
import {
  approveBookingTransactional,
  getApprovalWithAuditForTenant,
  listApprovalsForTenant,
  recordApprovalResumeOutcome,
  rejectBookingTransactional,
} from './approvals.repository.js';
import type {
  ApprovalAuditEvent,
  ApprovalRequestRecord,
  DecideApprovalInput,
  ListApprovalsQuery,
} from './approvals.types.js';

/**
 * Visitor-facing outcome of a booking decision, used when no LangGraph workflow produces the
 * reply. It names no internal IDs and omits the staff decision reason, which is written in the
 * dashboard as an internal note.
 */
export function buildBookingOutcomeMessage(
  decision: 'approved' | 'rejected',
  bookingStatus: string,
): string {
  if (decision === 'approved' && bookingStatus === 'confirmed') {
    return 'Your appointment request has been approved and confirmed.';
  }
  if (bookingStatus === 'cancelled') {
    return 'Your appointment request was cancelled.';
  }
  if (bookingStatus === 'expired') {
    return 'Your appointment request expired before a staff member could review it.';
  }
  return 'Your appointment request was not approved. Please choose another time or contact us.';
}

/**
 * Tell the conversation about a decision on a booking that has no suspended workflow (the
 * `direct`/`langchain` orchestration modes, or a consumed LangGraph checkpoint). Idempotent via
 * the same `approval-resume:<approvalId>` key as the workflow resume, so a decision produces at
 * most one outcome message. A deleted conversation needs no message.
 */
async function appendBookingOutcomeMessage(params: {
  businessId: string;
  approval: ApprovalRequestRecord;
  actorUserId: string;
  bookingStatus: string;
}): Promise<{ approval: ApprovalRequestRecord; resumedMessageId: string | null; resumeSucceeded: boolean }> {
  const { approval, businessId, actorUserId, bookingStatus } = params;
  if (!approval.conversationId) {
    return { approval, resumedMessageId: approval.resumedMessageId, resumeSucceeded: true };
  }
  if (approval.resumeStatus === 'completed' && approval.resumedMessageId) {
    return { approval, resumedMessageId: approval.resumedMessageId, resumeSucceeded: true };
  }

  const conversation = await findActiveConversationForTenant(businessId, approval.conversationId);
  if (!conversation) {
    return { approval, resumedMessageId: null, resumeSucceeded: true };
  }

  try {
    const { message } = await appendConversationMessage({
      businessId,
      conversationId: conversation.id,
      role: 'assistant',
      authorUserId: null,
      content: buildBookingOutcomeMessage(approval.status === 'approved' ? 'approved' : 'rejected', bookingStatus),
      metadata: {
        mode: 'deterministic',
        approvalId: approval.id,
        bookingId: approval.targetResourceId,
        bookingStatus,
      },
      idempotencyKey: `approval-resume:${approval.id}`,
    });
    const updated = await recordApprovalResumeOutcome({
      businessId,
      approvalId: approval.id,
      actorUserId,
      resumeStatus: 'completed',
      resumedMessageId: message.id,
    });
    return { approval: updated, resumedMessageId: message.id, resumeSucceeded: true };
  } catch (error) {
    // The decision is already committed; record the failure so staff can retry the notice.
    const updated = await recordApprovalResumeOutcome({
      businessId,
      approvalId: approval.id,
      actorUserId,
      resumeStatus: 'failed',
      errorCode: error instanceof HttpError ? error.code : 'OUTCOME_MESSAGE_FAILED',
    });
    return { approval: updated, resumedMessageId: null, resumeSucceeded: false };
  }
}

async function attemptWorkflowResume(params: {
  businessId: string;
  approval: ApprovalRequestRecord;
  actorUserId: string;
  bookingStatus: 'confirmed' | 'denied' | 'cancelled' | 'expired';
  requestId?: string | undefined;
}): Promise<{ approval: ApprovalRequestRecord; resumedMessageId: string | null; resumeSucceeded: boolean }> {
  const { approval, businessId, actorUserId, bookingStatus } = params;
  if (!approval.conversationId) {
    return { approval, resumedMessageId: approval.resumedMessageId, resumeSucceeded: true };
  }
  if (!approval.threadId || !approval.workflowRunId || !approval.interruptId) {
    // No suspended workflow to resume: send the visitor a deterministic outcome message instead.
    return appendBookingOutcomeMessage({ businessId, approval, actorUserId, bookingStatus });
  }

  if (approval.resumeStatus === 'completed' && approval.resumedMessageId) {
    return { approval, resumedMessageId: approval.resumedMessageId, resumeSucceeded: true };
  }

  const leaseId = params.requestId ?? `resume-${randomUUID()}`;
  const leaseAcquired = await acquireConversationTurnLease({
    businessId,
    conversationId: approval.conversationId,
    requestId: leaseId,
    ttlMs: 15_000,
  });
  if (!leaseAcquired) {
    const updated = await recordApprovalResumeOutcome({
      businessId,
      approvalId: approval.id,
      actorUserId,
      resumeStatus: 'failed',
      errorCode: 'CONVERSATION_TURN_IN_PROGRESS',
    });
    return { approval: updated, resumedMessageId: null, resumeSucceeded: false };
  }

  try {
    const conversation = await findActiveConversationForTenant(businessId, approval.conversationId);
    if (!conversation) {
      const updated = await recordApprovalResumeOutcome({
        businessId,
        approvalId: approval.id,
        actorUserId,
        resumeStatus: 'failed',
        errorCode: 'CONVERSATION_NOT_FOUND',
      });
      return { approval: updated, resumedMessageId: null, resumeSucceeded: false };
    }

    const assistantVersion = await findAssistantVersionForTenant(
      businessId,
      conversation.assistantId,
      conversation.assistantVersionId,
    );
    if (!assistantVersion) {
      const updated = await recordApprovalResumeOutcome({
        businessId,
        approvalId: approval.id,
        actorUserId,
        resumeStatus: 'failed',
        errorCode: 'ASSISTANT_VERSION_NOT_FOUND',
      });
      return { approval: updated, resumedMessageId: null, resumeSucceeded: false };
    }

    const decision: 'approved' | 'rejected' =
      approval.status === 'approved' ? 'approved' : 'rejected';

    // The workflow resumes in the conversation's own context. For a visitor conversation that is
    // the owning visitor session with the visitor policy (public knowledge, visitor tools); the
    // staff decider is recorded in the approval audit, not in the AI delegation.
    // Mobile conversations resume as their owning mobile end user with the same customer policy;
    // they must never fall through to the staff policy.
    const resumeActor: ConversationTurnActor =
      conversation.channel === 'visitor' && conversation.visitorSessionId !== null
        ? { type: 'visitor', sessionId: conversation.visitorSessionId }
        : conversation.channel === 'mobile' && conversation.mobileEndUserId !== null
          ? { type: 'mobile', endUserId: conversation.mobileEndUserId }
          : { type: 'staff', userId: actorUserId };
    const resumePolicy = resolveTurnPolicy(resumeActor, assistantVersion);

    let answerText: string;
    let aiMode = 'gemini';
    let aiModel = 'resume';
    let aiPromptVersion = 'langgraph-v1';
    let aiGrounded = decision === 'approved' && bookingStatus === 'confirmed';

    try {
      const aiRes = await requestAiResume({
        ...(params.requestId ? { requestId: params.requestId } : {}),
        scope: {
          businessId,
          locationId: conversation.locationId,
          assistantId: conversation.assistantId,
          assistantVersionId: conversation.assistantVersionId,
          conversationId: conversation.id,
          channel: toAiChannel(conversation.channel),
          ...toAiActor(resumeActor),
        },
        assistant: {
          displayName: assistantVersion.displayName,
          systemInstructions: assistantVersion.systemInstructions,
          fallbackMessage: assistantVersion.fallbackMessage,
          language: assistantVersion.language,
          tone: assistantVersion.tone,
          modelSettings: assistantVersion.modelSettings,
          allowedTools: resumePolicy.allowedTools,
          allowedKnowledgeScopes: resumePolicy.allowedKnowledgeScopes,
          knowledgeLocationScope: assistantVersion.knowledgeLocationScope,
          knowledgeLocationIds: assistantVersion.knowledgeLocationIds,
        },
        threadId: approval.threadId,
        workflowRunId: approval.workflowRunId,
        interruptId: approval.interruptId,
        actionVersion: approval.actionVersion,
        decision,
        approvalId: approval.id,
        bookingId: approval.targetResourceId,
        bookingStatus,
        reason: approval.decisionReason,
      });
      answerText = aiRes.answer;
      aiMode = aiRes.mode;
      aiModel = aiRes.model;
      aiPromptVersion = aiRes.promptVersion;
      aiGrounded = aiRes.grounded;
    } catch (error) {
      // If AI service is unavailable or failed, keep authoritative DB outcome and mark resume failed for retry.
      const errCode = error instanceof HttpError ? error.code : 'AI_RESUME_FAILED';
      const updated = await recordApprovalResumeOutcome({
        businessId,
        approvalId: approval.id,
        actorUserId,
        resumeStatus: 'failed',
        errorCode: errCode,
      });
      return { approval: updated, resumedMessageId: null, resumeSucceeded: false };
    }

    // Persist resumed message idempotently (safe against crash between AI resume and DB message write).
    const { message } = await appendConversationMessage({
      businessId,
      conversationId: conversation.id,
      role: 'assistant',
      authorUserId: null,
      content: answerText,
      metadata: {
        mode: aiMode,
        model: aiModel,
        promptVersion: aiPromptVersion,
        grounded: aiGrounded,
        approvalId: approval.id,
        bookingId: approval.targetResourceId,
        bookingStatus,
      },
      idempotencyKey: `approval-resume:${approval.id}`,
    });

    const updated = await recordApprovalResumeOutcome({
      businessId,
      approvalId: approval.id,
      actorUserId,
      resumeStatus: 'completed',
      resumedMessageId: message.id,
    });
    return { approval: updated, resumedMessageId: message.id, resumeSucceeded: true };
  } catch (error) {
    const errCode = error instanceof HttpError ? error.code : 'RESUME_PERSIST_FAILED';
    const updated = await recordApprovalResumeOutcome({
      businessId,
      approvalId: approval.id,
      actorUserId,
      resumeStatus: 'failed',
      errorCode: errCode,
    }).catch(() => approval);
    return { approval: updated, resumedMessageId: null, resumeSucceeded: false };
  } finally {
    await releaseConversationTurnLease(businessId, approval.conversationId, leaseId).catch(
      () => undefined,
    );
  }
}

export async function listTenantApprovals(
  tenant: TenantContext,
  query: ListApprovalsQuery,
): Promise<{ approvals: ApprovalRequestRecord[]; total: number }> {
  return listApprovalsForTenant(tenant.businessId, query);
}

export async function getTenantApprovalDetail(
  tenant: TenantContext,
  approvalId: string,
): Promise<{ approval: ApprovalRequestRecord; auditEvents: ApprovalAuditEvent[] }> {
  return getApprovalWithAuditForTenant(tenant.businessId, approvalId);
}

export async function approveTenantBooking(
  tenant: TenantContext,
  auth: AuthContext,
  approvalId: string,
  input: DecideApprovalInput,
  requestId?: string,
): Promise<{
  approval: ApprovalRequestRecord;
  bookingId: string;
  bookingStatus: 'confirmed';
  replayed: boolean;
  resumeSucceeded: boolean;
}> {
  const result = await approveBookingTransactional({
    businessId: tenant.businessId,
    approvalId,
    actorUserId: auth.user.id,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
  });

  if (result.replayed && result.approval.resumeStatus === 'completed') {
    return { ...result, resumeSucceeded: true };
  }

  const resumed = await attemptWorkflowResume({
    businessId: tenant.businessId,
    approval: result.approval,
    actorUserId: auth.user.id,
    bookingStatus: 'confirmed',
    requestId,
  });

  return {
    approval: resumed.approval,
    bookingId: result.bookingId,
    bookingStatus: 'confirmed',
    replayed: result.replayed,
    resumeSucceeded: resumed.resumeSucceeded,
  };
}

export async function rejectTenantBooking(
  tenant: TenantContext,
  auth: AuthContext,
  approvalId: string,
  input: DecideApprovalInput,
  requestId?: string,
): Promise<{
  approval: ApprovalRequestRecord;
  bookingId: string;
  bookingStatus: 'denied';
  resumeSucceeded: boolean;
}> {
  const result = await rejectBookingTransactional({
    businessId: tenant.businessId,
    approvalId,
    actorUserId: auth.user.id,
    reason: input.reason,
  });

  const resumed = await attemptWorkflowResume({
    businessId: tenant.businessId,
    approval: result.approval,
    actorUserId: auth.user.id,
    bookingStatus: 'denied',
    requestId,
  });

  return {
    approval: resumed.approval,
    bookingId: result.bookingId,
    bookingStatus: 'denied',
    resumeSucceeded: resumed.resumeSucceeded,
  };
}

export async function retryTenantApprovalResume(
  tenant: TenantContext,
  auth: AuthContext,
  approvalId: string,
  requestId?: string,
): Promise<{
  approval: ApprovalRequestRecord;
  resumedMessageId: string | null;
  resumeSucceeded: boolean;
}> {
  const { approval } = await getApprovalWithAuditForTenant(tenant.businessId, approvalId);
  if (approval.status !== 'approved' && approval.status !== 'rejected') {
    throw new HttpError(
      409,
      'APPROVAL_NOT_DECIDED',
      `Approval request in status "${approval.status}" cannot be resumed.`,
    );
  }
  if (!approval.conversationId) {
    throw new HttpError(
      409,
      'APPROVAL_NOT_RESUMABLE',
      'Approval request is not linked to a conversation.',
    );
  }

  const booking = await getBookingRequestById(tenant.businessId, approval.targetResourceId);
  const bookingStatus =
    booking.status === 'confirmed' ||
    booking.status === 'denied' ||
    booking.status === 'cancelled' ||
    booking.status === 'expired'
      ? booking.status
      : approval.status === 'approved'
        ? 'confirmed'
        : 'denied';

  if (approval.resumeStatus === 'completed' && approval.resumedMessageId) {
    return {
      approval,
      resumedMessageId: approval.resumedMessageId,
      resumeSucceeded: true,
    };
  }

  // Fallback recovery if graph checkpoint was already consumed/deleted after commit.
  const resumed = await attemptWorkflowResume({
    businessId: tenant.businessId,
    approval,
    actorUserId: auth.user.id,
    bookingStatus,
    requestId,
  });

  if (!resumed.resumeSucceeded && !resumed.resumedMessageId) {
    // Allow deterministic message persistence if AI checkpoint is no longer present.
    const msgContent = buildBookingOutcomeMessage(
      approval.status === 'approved' ? 'approved' : 'rejected',
      bookingStatus,
    );
    const { message } = await appendConversationMessage({
      businessId: tenant.businessId,
      conversationId: approval.conversationId,
      role: 'assistant',
      authorUserId: null,
      content: msgContent,
      metadata: {
        mode: 'deterministic-recovery',
        approvalId: approval.id,
        bookingId: booking.id,
        bookingStatus,
      },
      idempotencyKey: `approval-resume:${approval.id}`,
    });
    const updated = await recordApprovalResumeOutcome({
      businessId: tenant.businessId,
      approvalId: approval.id,
      actorUserId: auth.user.id,
      resumeStatus: 'completed',
      resumedMessageId: message.id,
    });
    return { approval: updated, resumedMessageId: message.id, resumeSucceeded: true };
  }

  return resumed;
}

