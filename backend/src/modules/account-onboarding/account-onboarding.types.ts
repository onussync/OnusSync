export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';
export type InvitationDeliveryStatus = 'pending' | 'sent' | 'failed';

export interface AccountInvitation {
  id: string;
  businessId: string;
  userId: string;
  email: string;
  displayName: string;
  role: 'owner' | 'operator';
  invitationType: 'business_owner' | 'staff';
  status: InvitationStatus;
  deliveryStatus: InvitationDeliveryStatus;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface InvitationDelivery {
  email: string;
  displayName: string;
  businessName: string;
  inviteUrl: string;
}
