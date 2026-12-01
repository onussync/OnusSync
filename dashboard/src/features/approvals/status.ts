import type { ApprovalRequest, ApprovalStatus } from './types.ts';

export interface ApprovalStatusView {
  /** The status to present. A `pending` request past `expiresAt` is shown as `expired`. */
  status: ApprovalStatus;
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  /** Approve/reject buttons are offered only for pending, unexpired requests. */
  decidable: boolean;
}

export function isPastExpiry(expiresAt: string, now: number = Date.now()): boolean {
  const ms = Date.parse(expiresAt);
  return Number.isFinite(ms) && ms <= now;
}

/**
 * The backend expires approvals on read and on decision, so a list fetched shortly before the
 * deadline can still say `pending`. The client shows it as expired and offers no decision;
 * the server remains the authority (a late decision returns `409 APPROVAL_EXPIRED`).
 */
export function describeApprovalStatus(
  approval: Pick<ApprovalRequest, 'status' | 'expiresAt'>,
  now: number = Date.now(),
): ApprovalStatusView {
  switch (approval.status) {
    case 'pending':
      return isPastExpiry(approval.expiresAt, now)
        ? { status: 'expired', label: 'Expired', tone: 'danger', decidable: false }
        : { status: 'pending', label: 'Pending decision', tone: 'warning', decidable: true };
    case 'approved':
      return { status: 'approved', label: 'Approved · booking confirmed', tone: 'success', decidable: false };
    case 'rejected':
      return { status: 'rejected', label: 'Rejected · booking denied', tone: 'danger', decidable: false };
    case 'expired':
      return { status: 'expired', label: 'Expired', tone: 'danger', decidable: false };
    case 'cancelled':
      return { status: 'cancelled', label: 'Cancelled', tone: 'neutral', decidable: false };
  }
}
