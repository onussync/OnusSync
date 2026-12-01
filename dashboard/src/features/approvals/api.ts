import { apiRequest, ApiClientError } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types.ts';
import {
  APPROVAL_AUDIT_EVENT_TYPES,
  APPROVAL_STATUSES,
  RESUME_STATUSES,
  type ApprovalAuditEvent,
  type ApprovalRequest,
  type ApprovalStatus,
  type ApproveBookingResult,
  type RejectBookingResult,
  type RetryResumeResult,
} from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function invalid(message: string): never {
  throw new ApiClientError({
    status: 502,
    code: 'INVALID_APPROVALS_RESPONSE',
    message,
  });
}

function isApproval(v: unknown, businessId: string): v is ApprovalRequest {
  return (
    isRecord(v) &&
    v.businessId === businessId &&
    typeof v.id === 'string' &&
    v.actionType === 'confirm_booking' &&
    v.targetResourceType === 'booking_request' &&
    typeof v.targetResourceId === 'string' &&
    typeof v.actionVersion === 'number' &&
    typeof v.argumentHash === 'string' &&
    APPROVAL_STATUSES.includes(v.status as ApprovalStatus) &&
    RESUME_STATUSES.includes(v.resumeStatus as ApprovalRequest['resumeStatus']) &&
    typeof v.expiresAt === 'string' &&
    typeof v.createdAt === 'string'
  );
}

function isAuditEvent(v: unknown, businessId: string, approvalId: string): v is ApprovalAuditEvent {
  return (
    isRecord(v) &&
    v.businessId === businessId &&
    v.approvalId === approvalId &&
    typeof v.id === 'string' &&
    APPROVAL_AUDIT_EVENT_TYPES.includes(v.eventType as ApprovalAuditEvent['eventType']) &&
    typeof v.newStatus === 'string' &&
    typeof v.createdAt === 'string' &&
    isRecord(v.metadata)
  );
}

export function formatApprovalError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 403) {
      return 'You do not have permission to perform this approval action in this workspace.';
    }
    if (error.status === 404) {
      return 'This approval request or its linked booking was not found.';
    }
    if (error.code === 'APPROVAL_EXPIRED') {
      return 'This approval request has expired and can no longer be approved. Refresh to view the updated status.';
    }
    // Codes below are the ones the approvals service actually returns (backend/src/modules/approvals).
    if (error.code === 'SLOT_CAPACITY_EXCEEDED') {
      return 'Slot capacity is full or no longer available. The booking could not be confirmed.';
    }
    if (error.code === 'APPROVAL_ALREADY_DECIDED' || error.code === 'BOOKING_NOT_PENDING') {
      return 'This approval request was already decided. The latest persisted state has been reloaded.';
    }
    if (error.code === 'APPROVAL_ARGUMENT_MISMATCH') {
      return 'The booking changed after this approval was requested, so it cannot be approved as-is.';
    }
    if (error.code === 'APPROVAL_NOT_DECIDED' || error.code === 'APPROVAL_NOT_RESUMABLE') {
      return 'This approval has no suspended AI workflow to resume.';
    }
    if (error.code === 'CONVERSATION_TURN_IN_PROGRESS') {
      return 'A conversation turn is currently running. Retry workflow resume once the turn finishes.';
    }
    return error.message;
  }
  return error instanceof Error ? error.message : 'Approval request failed.';
}

export class ApprovalsApi {
  private membership: UserMembershipSummary;
  private signal: AbortSignal;

  constructor(membership: UserMembershipSummary, signal: AbortSignal) {
    this.membership = membership;
    this.signal = signal;
  }

  private get businessId(): string {
    if (!this.membership.businessId || !['owner', 'operator'].includes(this.membership.role)) {
      throw new Error('No authorized workspace.');
    }
    return this.membership.businessId;
  }

  async listApprovals(filters: {
    status?: ApprovalStatus;
    locationId?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ approvals: ApprovalRequest[]; total: number }> {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.locationId) params.set('locationId', filters.locationId);
    if (filters.limit !== undefined) params.set('limit', String(filters.limit));
    if (filters.offset !== undefined) params.set('offset', String(filters.offset));
    const qs = params.toString();

    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/approvals${qs ? `?${qs}` : ''}`,
      { signal: this.signal },
    );
    if (
      !isRecord(r) ||
      !Array.isArray(r.approvals) ||
      typeof r.total !== 'number' ||
      !r.approvals.every((item) => isApproval(item, this.businessId))
    ) {
      invalid('Invalid approvals list response.');
    }
    return { approvals: r.approvals, total: r.total };
  }

  async getApprovalDetail(
    approvalId: string,
  ): Promise<{ approval: ApprovalRequest; auditEvents: ApprovalAuditEvent[] }> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/approvals/${encodeURIComponent(approvalId)}`,
      { signal: this.signal },
    );
    if (
      !isRecord(r) ||
      !isApproval(r.approval, this.businessId) ||
      r.approval.id !== approvalId ||
      !Array.isArray(r.auditEvents) ||
      !r.auditEvents.every((ev) => isAuditEvent(ev, this.businessId, approvalId))
    ) {
      invalid('Invalid approval detail response.');
    }
    return { approval: r.approval, auditEvents: r.auditEvents };
  }

  async approveBooking(
    approvalId: string,
    reason?: string,
    idempotencyKey?: string,
  ): Promise<ApproveBookingResult> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const body = reason && reason.trim() ? { reason: reason.trim() } : {};

    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/approvals/${encodeURIComponent(approvalId)}/approve`,
      { method: 'POST', headers, body, signal: this.signal },
    );
    if (
      !isRecord(r) ||
      !isApproval(r.approval, this.businessId) ||
      typeof r.bookingId !== 'string' ||
      r.bookingStatus !== 'confirmed' ||
      typeof r.replayed !== 'boolean' ||
      typeof r.resumeSucceeded !== 'boolean'
    ) {
      invalid('Invalid approve booking response.');
    }
    return r as unknown as ApproveBookingResult;
  }

  async rejectBooking(approvalId: string, reason?: string): Promise<RejectBookingResult> {
    const body = reason && reason.trim() ? { reason: reason.trim() } : {};
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/approvals/${encodeURIComponent(approvalId)}/reject`,
      { method: 'POST', body, signal: this.signal },
    );
    if (
      !isRecord(r) ||
      !isApproval(r.approval, this.businessId) ||
      typeof r.bookingId !== 'string' ||
      r.bookingStatus !== 'denied' ||
      typeof r.resumeSucceeded !== 'boolean'
    ) {
      invalid('Invalid reject booking response.');
    }
    return r as unknown as RejectBookingResult;
  }

  async retryResume(approvalId: string): Promise<RetryResumeResult> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/approvals/${encodeURIComponent(approvalId)}/resume`,
      { method: 'POST', body: {}, signal: this.signal },
    );
    if (
      !isRecord(r) ||
      !isApproval(r.approval, this.businessId) ||
      (r.resumedMessageId !== null && typeof r.resumedMessageId !== 'string') ||
      typeof r.resumeSucceeded !== 'boolean'
    ) {
      invalid('Invalid retry resume response.');
    }
    return r as unknown as RetryResumeResult;
  }
}

