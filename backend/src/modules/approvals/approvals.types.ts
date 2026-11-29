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

export interface ApprovalRequestRecord {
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
  expiresAt: Date;
  requestedByUserId: string | null;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  threadId: string | null;
  workflowRunId: string | null;
  interruptId: string | null;
  resumeStatus: ApprovalResumeStatus;
  resumedMessageId: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApprovalAuditEvent {
  id: string;
  businessId: string;
  approvalId: string;
  eventType:
    | 'created'
    | 'approved'
    | 'rejected'
    | 'expired'
    | 'cancelled'
    | 'resume_succeeded'
    | 'resume_failed';
  actorUserId: string | null;
  previousStatus: string | null;
  newStatus: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface ListApprovalsQuery {
  status?: ApprovalStatus | undefined;
  locationId?: string | undefined;
  limit: number;
  offset: number;
}

export interface DecideApprovalInput {
  reason?: string | undefined;
  idempotencyKey?: string | null | undefined;
}

