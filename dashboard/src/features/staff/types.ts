import type { BusinessRole } from '../auth/types';

// Mirrors handleListBusinessMembers; dates are serialized as ISO strings.
export interface StaffMember {
  membershipId: string;
  userId: string;
  displayName: string;
  email: string;
  role: BusinessRole;
  createdAt: string;
  activatedAt: string | null;
  status: 'pending' | 'active' | 'inactive';
  invitation: {
    id: string;
    email: string;
    status: 'pending' | 'accepted' | 'revoked' | 'expired';
    deliveryStatus: 'pending' | 'sent' | 'failed';
    expiresAt: string | null;
  } | null;
}

export interface StaffDirectoryResponse {
  businessId: string;
  members: StaffMember[];
}

export interface StaffInvitationResponse {
  invitation: {
    id: string;
    email: string;
    status: 'pending' | 'accepted' | 'revoked' | 'expired';
    deliveryStatus: 'pending' | 'sent' | 'failed';
    expiresAt: string;
  };
}

export type StaffDirectoryState =
  | { kind: 'loading' }
  | { kind: 'loaded'; members: StaffMember[] }
  | { kind: 'forbidden' }
  | { kind: 'unauthenticated' }
  | { kind: 'error'; message: string };
