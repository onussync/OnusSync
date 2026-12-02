import { env } from '../../config/env.js';
import { hashPassword } from '../../utils/password.js';
import { generateOpaqueToken, hashToken } from '../../utils/tokens.js';
import { HttpError } from '../../utils/http-error.js';
import { sendAccountInvitationEmail } from './account-onboarding.email.js';
import {
  acceptAccountInvitation,
  createBusinessWithOwnerInvitation,
  createStaffInvitation,
  findInvitationByTokenHash,
  getInvitationDeliveryContext,
  listBusinessAccountAudit,
  listBusinessAccountInvitations,
  listPlatformBusinessAccount,
  listStaffAccounts,
  resendBusinessInvitation,
  revokeBusinessInvitation,
  serializeInvitation,
  transitionStaffMembership,
  updateInvitationDelivery,
} from './account-onboarding.repository.js';

function createInvitationToken() {
  return generateOpaqueToken();
}

function inviteUrl(token: string) {
  const url = new URL(env.accountInvitationBaseUrl);
  url.hash = `token=${encodeURIComponent(token)}`;
  return url.toString();
}

async function deliverInvitation(invitationId: string, token: string): Promise<'sent' | 'failed'> {
  const context = await getInvitationDeliveryContext(invitationId);
  if (!context) return 'failed';
  if (env.nodeEnv === 'production' && (!env.accountInvitationEmailApiKey || !env.accountInvitationEmailFrom || !env.accountInvitationBaseUrl.startsWith('https://'))) {
    await updateInvitationDelivery(invitationId, 'failed');
    return 'failed';
  }
  let sent = false;
  try {
    sent = await sendAccountInvitationEmail({
      email: context.email,
      displayName: context.displayName,
      businessName: context.businessName,
      inviteUrl: inviteUrl(token),
    });
  } catch {
    sent = false;
  }
  const status = sent ? 'sent' : 'failed';
  await updateInvitationDelivery(invitationId, status);
  return status;
}

export async function createBusinessAndOwner(params: {
  businessName: string; ownerName: string; ownerEmail: string;
  platformAdminId: string; actorUserId: string; requestId: string | null;
}) {
  const token = createInvitationToken();
  const created = await createBusinessWithOwnerInvitation({
    businessName: params.businessName, ownerName: params.ownerName,
    ownerEmail: params.ownerEmail, tokenHash: hashToken(token),
    platformAdminId: params.platformAdminId, actorUserId: params.actorUserId,
    requestId: params.requestId,
  });
  const deliveryStatus = await deliverInvitation(created.invitation.id, token);
  return {
    business: { id: created.business.id, name: created.business.name, createdAt: created.business.createdAt.toISOString() },
    owner: created.owner,
    invitation: { ...serializeInvitation({ ...created.invitation, deliveryStatus }), deliveryStatus },
  };
}

export async function inviteStaff(params: {
  businessId: string; email: string; displayName: string;
  actorUserId: string; requestId: string | null;
}) {
  const token = createInvitationToken();
  const created = await createStaffInvitation({
    ...params, tokenHash: hashToken(token),
  });
  const deliveryStatus = await deliverInvitation(created.invitation.id, token);
  return {
    businessId: params.businessId,
    staff: created.user,
    invitation: { ...serializeInvitation({ ...created.invitation, deliveryStatus }), deliveryStatus },
  };
}

export async function resendInvitation(params: {
  businessId: string; invitationId: string; actorUserId: string; requestId: string | null;
}) {
  const token = createInvitationToken();
  const invitation = await resendBusinessInvitation({
    ...params, tokenHash: hashToken(token),
  });
  const deliveryStatus = await deliverInvitation(invitation.id, token);
  return { invitation: { ...serializeInvitation({ ...invitation, deliveryStatus }), deliveryStatus } };
}

export async function revokeInvitation(params: {
  businessId: string; invitationId: string; actorUserId: string; requestId: string | null;
}) {
  await revokeBusinessInvitation(params);
  return { invitationId: params.invitationId, status: 'revoked' as const };
}

export async function acceptInvitation(params: { token: string; password: string; requestId: string | null }) {
  const tokenHash = hashToken(params.token);
  const existing = await findInvitationByTokenHash(tokenHash);
  if (!existing) throw new HttpError(400, 'INVITATION_INVALID', 'This invitation link is invalid.');
  if (existing.invitation.status === 'revoked') {
    throw new HttpError(410, 'INVITATION_REVOKED', 'This invitation has been revoked. Ask the business administrator for a new invitation.');
  }
  if (existing.invitation.status === 'accepted') {
    throw new HttpError(409, 'INVITATION_ALREADY_ACCEPTED', 'This invitation has already been used. Sign in with your account.');
  }
  if (existing.invitation.status === 'expired' || existing.invitation.expiresAt.getTime() <= Date.now()) {
    throw new HttpError(410, 'INVITATION_EXPIRED', 'This invitation has expired. Ask the business administrator to resend it.');
  }
  const passwordHash = await hashPassword(params.password);
  return acceptAccountInvitation({ tokenHash, passwordHash, requestId: params.requestId });
}

export async function getPlatformAccountDetails(businessId: string) {
  const account = await listPlatformBusinessAccount(businessId);
  if (!account) throw new HttpError(404, 'BUSINESS_NOT_FOUND', 'Business not found.');
  const [invitations, accountHistory] = await Promise.all([
    listBusinessAccountInvitations(businessId),
    listBusinessAccountAudit(businessId),
  ]);
  return {
    ...account,
    invitations: invitations.map(serializeInvitation),
    accountHistory,
  };
}

export async function getStaffAccounts(businessId: string) {
  const staff = await listStaffAccounts(businessId);
  const invitations = await listBusinessAccountInvitations(businessId);
  return { businessId, staff, invitations: invitations.filter((invitation) => invitation.invitationType === 'staff').map(serializeInvitation) };
}

export async function updateStaffMembership(params: {
  businessId: string; membershipId: string; active: boolean; actorUserId: string; requestId: string | null;
}) {
  return transitionStaffMembership(params);
}

