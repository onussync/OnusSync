import { ApiClientError, apiRequest } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types';
import { canViewStaff } from './permissions.ts';
import type { StaffDirectoryResponse, StaffInvitationResponse, StaffMember } from './types.ts';

function isStaffMember(value: unknown): value is StaffMember {
  if (typeof value !== 'object' || value === null) return false;
  const member = value as Record<string, unknown>;
  const invitation = member.invitation;
  const invitationValid = invitation === null || (
    typeof invitation === 'object' && invitation !== null &&
    typeof (invitation as Record<string, unknown>).id === 'string' &&
    typeof (invitation as Record<string, unknown>).email === 'string' &&
    ['pending', 'accepted', 'revoked', 'expired'].includes(String((invitation as Record<string, unknown>).status)) &&
    ['pending', 'sent', 'failed'].includes(String((invitation as Record<string, unknown>).deliveryStatus)) &&
    ((invitation as Record<string, unknown>).expiresAt === null ||
      (typeof (invitation as Record<string, unknown>).expiresAt === 'string' && Number.isFinite(Date.parse((invitation as Record<string, unknown>).expiresAt as string))))
  );
  return (
    typeof member.membershipId === 'string' && member.membershipId.length > 0 &&
    typeof member.userId === 'string' && member.userId.length > 0 &&
    typeof member.displayName === 'string' &&
    typeof member.email === 'string' &&
    (member.role === 'owner' || member.role === 'operator') &&
    typeof member.createdAt === 'string' && Number.isFinite(Date.parse(member.createdAt))
    && (member.status === 'pending' || member.status === 'active' || member.status === 'inactive')
    && (member.activatedAt === null || (typeof member.activatedAt === 'string' && Number.isFinite(Date.parse(member.activatedAt))))
    && invitationValid
  );
}

export async function listBusinessMembers(
  membership: UserMembershipSummary,
  signal: AbortSignal,
): Promise<StaffDirectoryResponse> {
  signal.throwIfAborted();
  if (!membership.businessId || !canViewStaff(membership.role)) {
    throw new ApiClientError({
      status: 403,
      code: 'INSUFFICIENT_PERMISSIONS',
      message: 'Only business owners can view the staff directory.',
    });
  }

  const response = await apiRequest<unknown>(
    `/businesses/${encodeURIComponent(membership.businessId)}/staff`,
    { signal },
  );
  // Also guard transports which resolve after cancellation.
  signal.throwIfAborted();
  if (
    typeof response !== 'object' || response === null ||
    !('businessId' in response) || response.businessId !== membership.businessId ||
    !('staff' in response) || !Array.isArray(response.staff) ||
    !response.staff.every(isStaffMember)
  ) {
    throw new ApiClientError({
      status: 502,
      code: 'INVALID_STAFF_RESPONSE',
      message: 'The staff directory response could not be verified. Please try again.',
    });
  }
  return { businessId: membership.businessId, members: response.staff };
}

export async function inviteBusinessStaff(membership: UserMembershipSummary, input: { displayName: string; email: string; role: 'operator' }) {
  return apiRequest<StaffInvitationResponse>(`/businesses/${encodeURIComponent(membership.businessId)}/staff/invitations`, {
    method: 'POST', body: input,
  });
}

export async function resendBusinessStaffInvitation(membership: UserMembershipSummary, invitationId: string) {
  return apiRequest<StaffInvitationResponse>(`/businesses/${encodeURIComponent(membership.businessId)}/staff/invitations/${encodeURIComponent(invitationId)}/resend`, { method: 'POST' });
}

export async function revokeBusinessStaffInvitation(membership: UserMembershipSummary, invitationId: string) {
  return apiRequest<{ invitationId: string; status: 'revoked' }>(`/businesses/${encodeURIComponent(membership.businessId)}/staff/invitations/${encodeURIComponent(invitationId)}/revoke`, { method: 'POST' });
}

export async function setBusinessStaffActive(membership: UserMembershipSummary, membershipId: string, active: boolean) {
  return apiRequest<{ status: 'active' | 'inactive'; revokedSessions: number }>(
    `/businesses/${encodeURIComponent(membership.businessId)}/staff/${encodeURIComponent(membershipId)}/${active ? 'activate' : 'deactivate'}`,
    { method: 'POST' },
  );
}
