export type TenantStatus = 'active' | 'suspended';

export interface PlatformUser {
  id: string;
  email: string;
  displayName: string;
}

export interface PlatformAdminRecord {
  id: string;
  userId: string;
  status: 'active' | 'revoked';
  createdAt: string;
  updatedAt: string;
}

export interface PlatformAuthSessionResponse {
  user: PlatformUser;
  platformAdmin: PlatformAdminRecord;
  session: {
    expiresAt: string;
    csrfToken: string | null;
  };
}

export interface PlatformOverview {
  status: 'ok' | 'degraded';
  timestamp: string;
  uptimeSeconds: number;
  dependencies: {
    database: {
      status: 'ready' | 'unavailable';
      latencyMs: number | null;
    };
    redis: {
      status: string;
    };
  };
  usage: {
    tenants: {
      total: number;
      active: number;
      suspended: number;
    };
    users: {
      total: number;
      platformAdminsActive: number;
    };
    resources: {
      locations: number;
      assistants: number;
      documents: number;
      conversations: number;
      leads: number;
      bookings: number;
    };
  };
}

export interface PlatformTenantSummary {
  id: string;
  name: string;
  status: TenantStatus;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string;
  updatedAt: string;
  memberCount: number;
  locationCount: number;
  assistantCount: number;
  documentCount: number;
  conversationCount: number;
}

export interface PlatformTenantDetail extends PlatformTenantSummary {
  leadCount: number;
  bookingCount: number;
}

export interface PaginationMeta {
  total: number;
  limit: number;
  offset: number;
}

export interface PlatformTenantsResponse {
  tenants: PlatformTenantSummary[];
  pagination: PaginationMeta;
}

export interface PlatformTenantTransitionResponse {
  tenant: PlatformTenantDetail;
  auditLogId: string;
}

export interface PlatformAuditLogEntry {
  id: string;
  platformAdminId: string;
  actorUserId: string;
  actorEmail: string;
  actorDisplayName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
}

export interface PlatformAuditLogsResponse {
  auditLogs: PlatformAuditLogEntry[];
  pagination: PaginationMeta;
}

