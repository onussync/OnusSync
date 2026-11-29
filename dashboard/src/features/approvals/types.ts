export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
] as const;

export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const RESUME_STATUSES = ['not_needed', 'pending', 'completed', 'failed'] as const;
export type ApprovalResumeStatus = (typeof RESUME_STATUSES)[number];

export const APPROVAL_AUDIT_EVENT_TYPES = [
  'created',
  'approved',
  'rejected',
  'expired',
  'cancelled',
  'resume_succeeded',
  'resume_failed',
] as const;

export type ApprovalAuditEventType = (typeof APPROVAL_AUDIT_EVENT_TYPES)[number];

export interface ApprovalRequest {
  id: string;
  businessId: string;
  locationId: string | null;
  conversationId: string | null;
  actionType: 'confirm_booking';
  targetResourceType: 'booking_request';
  targetResourceId: string;
  actionVersion: number;
  argumentHash: string;
  status: ApprovalStatus;
  expiresAt: string;
  requestedByUserId: string | null;
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  threadId: string | null;
  workflowRunId: string | null;
  interruptId: string | null;
  resumeStatus: ApprovalResumeStatus;
  resumedMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalAuditEvent {
  id: string;
  businessId: string;
  approvalId: string;
  eventType: ApprovalAuditEventType;
  actorUserId: string | null;
  previousStatus: string | null;
  newStatus: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ApproveBookingResult {
  approval: ApprovalRequest;
  bookingId: string;
  bookingStatus: 'confirmed';
  replayed: boolean;
  resumeSucceeded: boolean;
}

export interface RejectBookingResult {
  approval: ApprovalRequest;
  bookingId: string;
  bookingStatus: 'denied';
  resumeSucceeded: boolean;
}

export interface RetryResumeResult {
  approval: ApprovalRequest;
  resumedMessageId: string | null;
  resumeSucceeded: boolean;
}

