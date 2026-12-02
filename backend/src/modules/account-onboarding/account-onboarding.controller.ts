import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  acceptInvitation,
  createBusinessAndOwner,
  getPlatformAccountDetails,
  getStaffAccounts,
  inviteStaff,
  resendInvitation,
  revokeInvitation,
  updateStaffMembership,
} from './account-onboarding.service.js';
import {
  validateAcceptInvitationInput,
  validateCreateBusinessInput,
  validateInviteStaffInput,
} from './account-onboarding.validation.js';

function requireAuthenticatedUser(req: Request) {
  if (!req.auth) throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  return req.auth.user;
}

function requireBusinessOwner(req: Request) {
  requireAuthenticatedUser(req);
  if (!req.tenant || req.tenant.role !== 'owner') {
    throw new HttpError(403, 'INSUFFICIENT_PERMISSIONS', 'Business owner access is required.');
  }
  return req.tenant;
}

export async function createBusinessOwnerInvitationHandler(req: Request, res: Response): Promise<void> {
  const input = validateCreateBusinessInput(req.body);
  const result = await createBusinessAndOwner({
    businessName: input.businessName, ownerName: input.ownerName, ownerEmail: input.ownerEmail,
    platformAdminId: req.platformAdmin!.id, actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ ...result, deliveryConfigured: result.invitation.deliveryStatus === 'sent' });
}

export async function getPlatformBusinessAccountsHandler(req: Request, res: Response): Promise<void> {
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const account = await getPlatformAccountDetails(businessId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(account);
}

export async function getStaffAccountsHandler(req: Request, res: Response): Promise<void> {
  const owner = requireBusinessOwner(req);
  const result = await getStaffAccounts(owner.businessId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function inviteStaffHandler(req: Request, res: Response): Promise<void> {
  const owner = requireBusinessOwner(req);
  const input = validateInviteStaffInput(req.body);
  const result = await inviteStaff({
    businessId: owner.businessId, email: input.email, displayName: input.displayName,
    actorUserId: req.auth!.user.id, requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ ...result, deliveryConfigured: result.invitation.deliveryStatus === 'sent' });
}

export async function acceptInvitationHandler(req: Request, res: Response): Promise<void> {
  const input = validateAcceptInvitationInput(req.body);
  const account = await acceptInvitation({ ...input, requestId: req.requestId ?? null });
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ status: 'active', account });
}

export async function resendInvitationHandler(req: Request, res: Response): Promise<void> {
  const invitationId = validateUuid(req.params.invitationId, 'invitationId');
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const user = requireAuthenticatedUser(req);
  const result = await resendInvitation({ businessId, invitationId, actorUserId: user.id, requestId: req.requestId ?? null });
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ ...result, deliveryConfigured: result.invitation.deliveryStatus === 'sent' });
}

export async function revokeInvitationHandler(req: Request, res: Response): Promise<void> {
  const invitationId = validateUuid(req.params.invitationId, 'invitationId');
  const businessId = validateUuid(req.params.businessId, 'businessId');
  const user = requireAuthenticatedUser(req);
  const result = await revokeInvitation({ businessId, invitationId, actorUserId: user.id, requestId: req.requestId ?? null });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function activateStaffHandler(req: Request, res: Response): Promise<void> {
  const owner = requireBusinessOwner(req);
  const membershipId = validateUuid(req.params.membershipId, 'membershipId');
  const result = await updateStaffMembership({
    businessId: owner.businessId, membershipId, active: true,
    actorUserId: req.auth!.user.id, requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function deactivateStaffHandler(req: Request, res: Response): Promise<void> {
  const owner = requireBusinessOwner(req);
  const membershipId = validateUuid(req.params.membershipId, 'membershipId');
  const result = await updateStaffMembership({
    businessId: owner.businessId, membershipId, active: false,
    actorUserId: req.auth!.user.id, requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}
