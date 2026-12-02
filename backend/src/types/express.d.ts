import type { VisitorContext } from '../modules/widget/widget.types.js';

export type BusinessRole = 'owner' | 'operator';
export type TenantStatus = 'active' | 'suspended';

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthenticatedSession {
  id: string;
  csrfTokenHash: string;
  expiresAt: Date;
}

export interface AuthContext {
  user: AuthenticatedUser;
  session: AuthenticatedSession;
}

export interface TenantContext {
  membershipId: string;
  businessId: string;
  businessName: string;
  role: BusinessRole;
  status: TenantStatus;
}

/** Verified identity of a mobile device session, set by requireMobileSession (Mobile 06). */
export interface MobileSessionContext {
  /** Stable across refresh rotation; the identifier a client may use to revoke the session. */
  sessionId: string;
  businessId: string;
  mobileAppId: string;
  mobileDeviceId: string;
  mobileEndUserId: string;
}

/** Verified identity of a browser Web SDK session, set by requireWebSession. */
export interface WebSessionContext {
  /** Stable across refresh rotation; identifies the session family. */
  sessionId: string;
  businessId: string;
  webAppId: string;
  webEndUserId: string;
  origin: string;
}

export interface PlatformAdminContext {
  id: string;
  userId: string;
  status: 'active';
}

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      auth?: AuthContext;
      tenant?: TenantContext;
      platformAdmin?: PlatformAdminContext;
      visitor?: VisitorContext;
      mobileSession?: MobileSessionContext;
      webSession?: WebSessionContext;
    }
  }
}

export {};

