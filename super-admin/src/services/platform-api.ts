import type {
  PlatformAuditLogsResponse,
  PlatformAuthSessionResponse,
  PlatformOverview,
  PlatformTenantDetail,
  PlatformTenantsResponse,
  PlatformTenantTransitionResponse,
  TenantStatus,
} from '../types/platform.ts';
import { apiRequest } from './api-client.ts';

export function loginPlatformAdmin(input: { email: string; password: string }) {
  return apiRequest<PlatformAuthSessionResponse>('/platform/auth/login', {
    method: 'POST',
    body: input,
    skipUnauthorizedHandler: true,
  });
}

export function fetchPlatformMe(options?: { signal?: AbortSignal }) {
  return apiRequest<PlatformAuthSessionResponse>('/platform/auth/me', {
    signal: options?.signal,
    skipUnauthorizedHandler: true,
  });
}

export function logoutPlatformAdmin() {
  return apiRequest<{ status: string }>('/platform/auth/logout', {
    method: 'POST',
  });
}

export function fetchPlatformOverview(options?: { signal?: AbortSignal }) {
  return apiRequest<PlatformOverview>('/platform/overview', {
    signal: options?.signal,
  });
}

export function fetchPlatformTenants(
  params: {
    status?: TenantStatus | '';
    search?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.status) {
    query.set('status', params.status);
  }
  if (params.search && params.search.trim()) {
    query.set('search', params.search.trim());
  }
  if (params.limit !== undefined) {
    query.set('limit', String(params.limit));
  }
  if (params.offset !== undefined) {
    query.set('offset', String(params.offset));
  }
  const qs = query.toString();
  return apiRequest<PlatformTenantsResponse>(`/platform/tenants${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

export function fetchPlatformTenantDetail(
  businessId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ tenant: PlatformTenantDetail }>(`/platform/tenants/${businessId}`, {
    signal: options?.signal,
  });
}

export function suspendPlatformTenant(businessId: string, reason: string) {
  return apiRequest<PlatformTenantTransitionResponse>(
    `/platform/tenants/${businessId}/suspend`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function activatePlatformTenant(businessId: string, reason?: string) {
  return apiRequest<PlatformTenantTransitionResponse>(
    `/platform/tenants/${businessId}/activate`,
    {
      method: 'POST',
      body: reason && reason.trim() ? { reason: reason.trim() } : {},
    },
  );
}

export function fetchPlatformAuditLogs(
  params: {
    targetId?: string;
    action?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.targetId && params.targetId.trim()) {
    query.set('targetId', params.targetId.trim());
  }
  if (params.action && params.action.trim()) {
    query.set('action', params.action.trim());
  }
  if (params.limit !== undefined) {
    query.set('limit', String(params.limit));
  }
  if (params.offset !== undefined) {
    query.set('offset', String(params.offset));
  }
  const qs = query.toString();
  return apiRequest<PlatformAuditLogsResponse>(`/platform/audit-logs${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

