import type {
  BillingInterval,
  BillingInvoiceRecord,
  BillingInvoiceStatus,
  BillingPaymentRecord,
  BillingPaymentStatus,
  BusinessRole,
  InfrastructureServiceHealth,
  InfrastructureServiceName,
  PlatformAiProvider,
  PlatformAiUsageModelsResponse,
  PlatformAiUsageOverviewResponse,
  PlatformAiUsageProvidersResponse,
  PlatformAiUsageTenantDetailResponse,
  PlatformAiUsageTenantSortBy,
  PlatformAiUsageTenantsResponse,
  PlatformAiUsageTrendsResponse,
  PlatformAssistantDetail,
  PlatformAssistantPublicAccessResponse,
  PlatformAssistantPublicAccessStatus,
  PlatformAssistantPublishState,
  PlatformAssistantsResponse,
  PlatformAuditLogsResponse,
  PlatformAuthSessionResponse,
  PlatformAccountDetails,
  PlatformAccountInvitation,
  PlatformBillingInvoicesResponse,
  PlatformBillingOverviewResponse,
  PlatformBillingPaymentsResponse,
  PlatformInfrastructureHistoryResponse,
  PlatformInfrastructureMetricsResponse,
  PlatformInfrastructureOverviewResponse,
  PlatformInfrastructureServicesResponse,
  PlatformBillingPlansResponse,
  PlatformBillingSubscriptionsResponse,
  PlatformKnowledgeBaseDetailResponse,
  PlatformKnowledgeBaseHealthStatus,
  PlatformKnowledgeBasesResponse,
  PlatformKnowledgeCacheInvalidateResponse,
  PlatformKnowledgeDocumentStatus,
  PlatformKnowledgeDocumentVisibility,
  PlatformKnowledgeRetryResponse,
  PlatformOverview,
  PlatformTenantDetail,
  PlatformTenantMember,
  PlatformTenantsResponse,
  PlatformTenantTransitionResponse,
  PlatformUserAdminStatus,
  PlatformUserDetail,
  PlatformUserMutationResponse,
  PlatformSettingCategoryId,
  PlatformSettingHistoryEntry,
  PlatformSettingsCategory,
  PlatformSettingsResponse,
  PlatformUsersResponse,
  PlatformWidgetDetail,
  PlatformWidgetHealthStatus,
  PlatformWidgetsResponse,
  PlatformWidgetStatus,
  PlatformWidgetTransitionResponse,
  SubscriptionPlanRecord,
  SubscriptionStatus,
  TenantStatus,
  TenantSubscriptionRecord,
  PlatformTrialHistoryResponse,
  PlatformTrialsResponse,
  TrialRecord,
  TrialSettings,
  TrialStatus,
} from '../types/platform.ts';
import { apiRequest } from './api-client.ts';

export function createPlatformBusinessAccount(input: { businessName: string; ownerName: string; ownerEmail: string }) {
  return apiRequest<{
    business: { id: string; name: string; createdAt: string };
    owner: { id: string; email: string; displayName: string };
    invitation: PlatformAccountInvitation;
    deliveryConfigured: boolean;
  }>('/platform/accounts', { method: 'POST', body: input });
}

export function fetchPlatformAccountDetails(businessId: string, options?: { signal?: AbortSignal }) {
  return apiRequest<PlatformAccountDetails>(`/platform/accounts/${encodeURIComponent(businessId)}`, { signal: options?.signal });
}

export function resendPlatformAccountInvitation(businessId: string, invitationId: string) {
  return apiRequest<{ invitation: PlatformAccountInvitation; deliveryConfigured: boolean }>(
    `/platform/accounts/${encodeURIComponent(businessId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
    { method: 'POST' },
  );
}

export function revokePlatformAccountInvitation(businessId: string, invitationId: string) {
  return apiRequest<{ invitationId: string; status: 'revoked' }>(
    `/platform/accounts/${encodeURIComponent(businessId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
    { method: 'POST' },
  );
}

export function fetchPlatformSettings(options?: { signal?: AbortSignal }) {
  return apiRequest<PlatformSettingsResponse>('/platform/settings', { signal: options?.signal });
}

export function fetchPlatformSettingsCategory(category: PlatformSettingCategoryId, options?: { signal?: AbortSignal }) {
  return apiRequest<{ category: PlatformSettingsCategory }>(`/platform/settings/${category}`, { signal: options?.signal });
}

export function updatePlatformSettingsCategory(
  category: PlatformSettingCategoryId,
  settings: Record<string, string | number | boolean>,
  reason: string,
) {
  return apiRequest<{ category: PlatformSettingsCategory; changes: Array<{ key: string }> }>(
    `/platform/settings/${category}`,
    { method: 'PATCH', body: { settings, reason } },
  );
}

export function resetPlatformSettingsCategory(category: PlatformSettingCategoryId, reason: string) {
  return apiRequest<{ category: PlatformSettingsCategory; changes: Array<{ key: string }> }>(
    `/platform/settings/${category}/reset`,
    { method: 'POST', body: { confirmation: 'RESET', reason } },
  );
}

export function fetchPlatformSettingsHistory(category: PlatformSettingCategoryId, options?: { signal?: AbortSignal }) {
  return apiRequest<{ category: PlatformSettingCategoryId; history: PlatformSettingHistoryEntry[] }>(
    `/platform/settings/${category}/history`,
    { signal: options?.signal },
  );
}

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

export function fetchPlatformTenantMembers(
  businessId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ businessId: string; members: PlatformTenantMember[] }>(
    `/platform/tenants/${businessId}/members`,
    {
      signal: options?.signal,
    },
  );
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
    actor?: string;
    from?: string;
    to?: string;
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
  if (params.actor && params.actor.trim()) {
    query.set('actor', params.actor.trim());
  }
  if (params.from && params.from.trim()) {
    query.set('from', params.from.trim());
  }
  if (params.to && params.to.trim()) {
    query.set('to', params.to.trim());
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

export function fetchPlatformUsers(
  params: {
    platformAdminStatus?: PlatformUserAdminStatus | '';
    businessId?: string;
    businessRole?: 'owner' | 'operator' | 'staff' | '';
    search?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.platformAdminStatus) {
    query.set('platformAdminStatus', params.platformAdminStatus);
  }
  if (params.businessId && params.businessId.trim()) {
    query.set('businessId', params.businessId.trim());
  }
  if (params.businessRole) {
    query.set('businessRole', params.businessRole);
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
  return apiRequest<PlatformUsersResponse>(`/platform/users${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

export function fetchPlatformUserDetail(
  userId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ user: PlatformUserDetail }>(`/platform/users/${userId}`, {
    signal: options?.signal,
  });
}

export function grantPlatformAdminAccess(userId: string, reason?: string) {
  return apiRequest<PlatformUserMutationResponse>(
    `/platform/users/${userId}/platform-admin/grant`,
    {
      method: 'POST',
      body: reason && reason.trim() ? { reason: reason.trim() } : {},
    },
  );
}

export function revokePlatformAdminAccess(userId: string, reason: string) {
  return apiRequest<PlatformUserMutationResponse>(
    `/platform/users/${userId}/platform-admin/revoke`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function revokePlatformUserSessions(userId: string, reason: string) {
  return apiRequest<PlatformUserMutationResponse>(
    `/platform/users/${userId}/sessions/revoke`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function addPlatformUserMembership(
  userId: string,
  input: { businessId: string; role: BusinessRole; reason?: string },
) {
  return apiRequest<PlatformUserMutationResponse>(`/platform/users/${userId}/memberships`, {
    method: 'POST',
    body: {
      businessId: input.businessId,
      role: input.role,
      ...(input.reason && input.reason.trim() ? { reason: input.reason.trim() } : {}),
    },
  });
}

export function updatePlatformUserMembershipRole(
  userId: string,
  membershipId: string,
  input: { role: BusinessRole; reason: string },
) {
  return apiRequest<PlatformUserMutationResponse>(
    `/platform/users/${userId}/memberships/${membershipId}`,
    {
      method: 'PATCH',
      body: input,
    },
  );
}

export function removePlatformUserMembership(
  userId: string,
  membershipId: string,
  reason: string,
) {
  return apiRequest<PlatformUserMutationResponse>(
    `/platform/users/${userId}/memberships/${membershipId}`,
    {
      method: 'DELETE',
      body: { reason },
    },
  );
}

export function fetchPlatformAssistants(
  params: {
    businessId?: string;
    publishState?: PlatformAssistantPublishState | '';
    publicAccessStatus?: PlatformAssistantPublicAccessStatus | '';
    search?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.businessId) {
    query.set('businessId', params.businessId);
  }
  if (params.publishState) {
    query.set('publishState', params.publishState);
  }
  if (params.publicAccessStatus) {
    query.set('publicAccessStatus', params.publicAccessStatus);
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
  return apiRequest<PlatformAssistantsResponse>(`/platform/assistants${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

export function fetchPlatformAssistantDetail(
  assistantId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ assistant: PlatformAssistantDetail }>(
    `/platform/assistants/${assistantId}`,
    { signal: options?.signal },
  );
}

export function disablePlatformAssistantPublicAccess(assistantId: string, reason: string) {
  return apiRequest<PlatformAssistantPublicAccessResponse>(
    `/platform/assistants/${assistantId}/public-access/disable`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function enablePlatformAssistantPublicAccess(assistantId: string, reason?: string) {
  return apiRequest<PlatformAssistantPublicAccessResponse>(
    `/platform/assistants/${assistantId}/public-access/enable`,
    {
      method: 'POST',
      body: reason && reason.trim() ? { reason: reason.trim() } : {},
    },
  );
}

export function fetchPlatformKnowledgeBases(
  params: {
    status?: TenantStatus | '';
    healthStatus?: PlatformKnowledgeBaseHealthStatus | '';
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
  if (params.healthStatus) {
    query.set('healthStatus', params.healthStatus);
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
  return apiRequest<PlatformKnowledgeBasesResponse>(
    `/platform/knowledge-bases${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformKnowledgeBaseDetail(
  businessId: string,
  params: {
    documentStatus?: PlatformKnowledgeDocumentStatus | '';
    visibility?: PlatformKnowledgeDocumentVisibility | '';
    search?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.documentStatus) {
    query.set('documentStatus', params.documentStatus);
  }
  if (params.visibility) {
    query.set('visibility', params.visibility);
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
  return apiRequest<PlatformKnowledgeBaseDetailResponse>(
    `/platform/knowledge-bases/${businessId}${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function retryPlatformKnowledgeDocumentVersion(
  documentId: string,
  versionId: string,
  reason: string,
) {
  return apiRequest<PlatformKnowledgeRetryResponse>(
    `/platform/knowledge-bases/documents/${documentId}/versions/${versionId}/retry`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function invalidatePlatformKnowledgeCache(businessId: string, reason: string) {
  return apiRequest<PlatformKnowledgeCacheInvalidateResponse>(
    `/platform/knowledge-bases/${businessId}/invalidate-cache`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function fetchPlatformWidgets(
  params: {
    businessId?: string;
    status?: PlatformWidgetStatus | '';
    healthStatus?: PlatformWidgetHealthStatus | '';
    search?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.businessId) {
    query.set('businessId', params.businessId);
  }
  if (params.status) {
    query.set('status', params.status);
  }
  if (params.healthStatus) {
    query.set('healthStatus', params.healthStatus);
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
  return apiRequest<PlatformWidgetsResponse>(`/platform/widgets${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

export function fetchPlatformWidgetDetail(
  installationId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ widget: PlatformWidgetDetail }>(`/platform/widgets/${installationId}`, {
    signal: options?.signal,
  });
}

export function disablePlatformWidget(installationId: string, reason: string) {
  return apiRequest<PlatformWidgetTransitionResponse>(
    `/platform/widgets/${installationId}/disable`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function enablePlatformWidget(installationId: string, reason?: string) {
  return apiRequest<PlatformWidgetTransitionResponse>(
    `/platform/widgets/${installationId}/enable`,
    {
      method: 'POST',
      body: reason && reason.trim() ? { reason: reason.trim() } : {},
    },
  );
}

interface AiUsageFilterQueryParams {
  from?: string;
  to?: string;
  businessId?: string;
  provider?: PlatformAiProvider | '';
  model?: string;
}

function buildAiUsageSearchParams(params: AiUsageFilterQueryParams): URLSearchParams {
  const query = new URLSearchParams();
  if (params.from) {
    query.set('from', params.from);
  }
  if (params.to) {
    query.set('to', params.to);
  }
  if (params.businessId) {
    query.set('businessId', params.businessId);
  }
  if (params.provider) {
    query.set('provider', params.provider);
  }
  if (params.model && params.model.trim()) {
    query.set('model', params.model.trim());
  }
  return query;
}

export function fetchPlatformAiUsageOverview(
  params: AiUsageFilterQueryParams,
  options?: { signal?: AbortSignal },
) {
  const qs = buildAiUsageSearchParams(params).toString();
  return apiRequest<PlatformAiUsageOverviewResponse>(
    `/platform/ai-usage/overview${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformAiUsageTrends(
  params: AiUsageFilterQueryParams,
  options?: { signal?: AbortSignal },
) {
  const qs = buildAiUsageSearchParams(params).toString();
  return apiRequest<PlatformAiUsageTrendsResponse>(
    `/platform/ai-usage/trends${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformAiUsageTenants(
  params: AiUsageFilterQueryParams & {
    search?: string;
    sortBy?: PlatformAiUsageTenantSortBy;
    sortOrder?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = buildAiUsageSearchParams(params);
  if (params.search && params.search.trim()) {
    query.set('search', params.search.trim());
  }
  if (params.sortBy) {
    query.set('sortBy', params.sortBy);
  }
  if (params.sortOrder) {
    query.set('sortOrder', params.sortOrder);
  }
  if (params.limit !== undefined) {
    query.set('limit', String(params.limit));
  }
  if (params.offset !== undefined) {
    query.set('offset', String(params.offset));
  }
  const qs = query.toString();
  return apiRequest<PlatformAiUsageTenantsResponse>(
    `/platform/ai-usage/tenants${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformAiUsageTenantDetail(
  businessId: string,
  params: Omit<AiUsageFilterQueryParams, 'businessId'>,
  options?: { signal?: AbortSignal },
) {
  const qs = buildAiUsageSearchParams(params).toString();
  return apiRequest<PlatformAiUsageTenantDetailResponse>(
    `/platform/ai-usage/tenants/${businessId}${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformAiUsageModels(
  params: AiUsageFilterQueryParams & { limit?: number; offset?: number },
  options?: { signal?: AbortSignal },
) {
  const query = buildAiUsageSearchParams(params);
  if (params.limit !== undefined) {
    query.set('limit', String(params.limit));
  }
  if (params.offset !== undefined) {
    query.set('offset', String(params.offset));
  }
  const qs = query.toString();
  return apiRequest<PlatformAiUsageModelsResponse>(
    `/platform/ai-usage/models${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformAiUsageProviders(
  params: AiUsageFilterQueryParams,
  options?: { signal?: AbortSignal },
) {
  const qs = buildAiUsageSearchParams(params).toString();
  return apiRequest<PlatformAiUsageProvidersResponse>(
    `/platform/ai-usage/providers${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformBillingOverview(options?: { signal?: AbortSignal }) {
  return apiRequest<PlatformBillingOverviewResponse>('/platform/billing/overview', {
    signal: options?.signal,
  });
}

export function fetchPlatformBillingPlans(
  params: { isActive?: boolean; search?: string; limit?: number; offset?: number },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.isActive !== undefined) query.set('isActive', String(params.isActive));
  if (params.search && params.search.trim()) query.set('search', params.search.trim());
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const qs = query.toString();
  return apiRequest<PlatformBillingPlansResponse>(`/platform/billing/plans${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

export function createPlatformBillingPlan(input: {
  name: string;
  description?: string | null;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  defaultBillingInterval: BillingInterval;
  aiRequestLimit?: number | null;
  aiTokenLimit?: number | null;
  widgetLimit?: number | null;
  staffLimit?: number | null;
  kbStorageLimitBytes?: number | null;
  isActive?: boolean;
  reason?: string;
}) {
  return apiRequest<{ plan: SubscriptionPlanRecord; auditLogId: string }>('/platform/billing/plans', {
    method: 'POST',
    body: input,
  });
}

export function updatePlatformBillingPlan(
  planId: string,
  input: {
    name?: string;
    description?: string | null;
    monthlyPriceCents?: number;
    yearlyPriceCents?: number;
    currency?: string;
    defaultBillingInterval?: BillingInterval;
    aiRequestLimit?: number | null;
    aiTokenLimit?: number | null;
    widgetLimit?: number | null;
    staffLimit?: number | null;
    kbStorageLimitBytes?: number | null;
    reason: string;
  },
) {
  return apiRequest<{ plan: SubscriptionPlanRecord; auditLogId: string }>(
    `/platform/billing/plans/${planId}`,
    {
      method: 'PATCH',
      body: input,
    },
  );
}

export function activatePlatformBillingPlan(planId: string, reason?: string) {
  return apiRequest<{ plan: SubscriptionPlanRecord; auditLogId: string }>(
    `/platform/billing/plans/${planId}/activate`,
    {
      method: 'POST',
      body: reason && reason.trim() ? { reason: reason.trim() } : {},
    },
  );
}

export function deactivatePlatformBillingPlan(planId: string, reason: string) {
  return apiRequest<{ plan: SubscriptionPlanRecord; auditLogId: string }>(
    `/platform/billing/plans/${planId}/deactivate`,
    {
      method: 'POST',
      body: { reason },
    },
  );
}

export function fetchPlatformBillingSubscriptions(
  params: {
    status?: SubscriptionStatus | '';
    planId?: string;
    businessId?: string;
    search?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.status) query.set('status', params.status);
  if (params.planId) query.set('planId', params.planId);
  if (params.businessId) query.set('businessId', params.businessId);
  if (params.search && params.search.trim()) query.set('search', params.search.trim());
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const qs = query.toString();
  return apiRequest<PlatformBillingSubscriptionsResponse>(
    `/platform/billing/subscriptions${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function createPlatformBillingSubscription(input: {
  businessId: string;
  planId: string;
  billingInterval: BillingInterval;
  trialDays: number;
  reason: string;
}) {
  return apiRequest<{ subscription: TenantSubscriptionRecord; auditLogId: string }>(
    '/platform/billing/subscriptions',
    { method: 'POST', body: input },
  );
}

export function changePlatformSubscriptionPlan(
  subscriptionId: string,
  input: { planId: string; billingInterval: BillingInterval; reason: string },
) {
  return apiRequest<{ subscription: TenantSubscriptionRecord; auditLogId: string }>(
    `/platform/billing/subscriptions/${subscriptionId}/change-plan`,
    { method: 'POST', body: input },
  );
}

export function extendPlatformSubscription(
  subscriptionId: string,
  input: { extendDays: number; reason: string },
) {
  return apiRequest<{ subscription: TenantSubscriptionRecord; auditLogId: string }>(
    `/platform/billing/subscriptions/${subscriptionId}/extend`,
    { method: 'POST', body: input },
  );
}

export function cancelPlatformSubscription(subscriptionId: string, reason: string) {
  return apiRequest<{ subscription: TenantSubscriptionRecord; auditLogId: string }>(
    `/platform/billing/subscriptions/${subscriptionId}/cancel`,
    { method: 'POST', body: { reason } },
  );
}

export function reactivatePlatformSubscription(subscriptionId: string, reason: string) {
  return apiRequest<{ subscription: TenantSubscriptionRecord; auditLogId: string }>(
    `/platform/billing/subscriptions/${subscriptionId}/reactivate`,
    { method: 'POST', body: { reason } },
  );
}

export function suspendPlatformSubscription(subscriptionId: string, reason: string) {
  return apiRequest<{ subscription: TenantSubscriptionRecord; auditLogId: string }>(
    `/platform/billing/subscriptions/${subscriptionId}/suspend`,
    { method: 'POST', body: { reason } },
  );
}

export function fetchPlatformBillingPayments(
  params: {
    businessId?: string;
    status?: BillingPaymentStatus | '';
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.businessId) query.set('businessId', params.businessId);
  if (params.status) query.set('status', params.status);
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const qs = query.toString();
  return apiRequest<PlatformBillingPaymentsResponse>(
    `/platform/billing/payments${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformBillingPaymentDetail(
  paymentId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ payment: BillingPaymentRecord }>(
    `/platform/billing/payments/${paymentId}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformBillingInvoices(
  params: {
    businessId?: string;
    status?: BillingInvoiceStatus | '';
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.businessId) query.set('businessId', params.businessId);
  if (params.status) query.set('status', params.status);
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const qs = query.toString();
  return apiRequest<PlatformBillingInvoicesResponse>(
    `/platform/billing/invoices${qs ? `?${qs}` : ''}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformBillingInvoiceDetail(
  invoiceId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<{ invoice: BillingInvoiceRecord }>(
    `/platform/billing/invoices/${invoiceId}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformInfrastructureOverview(
  options?: { refresh?: boolean; signal?: AbortSignal },
) {
  const qs = options?.refresh ? '?refresh=true' : '';
  return apiRequest<PlatformInfrastructureOverviewResponse>(
    `/platform/infrastructure/overview${qs}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformInfrastructureServices(
  options?: { refresh?: boolean; signal?: AbortSignal },
) {
  const qs = options?.refresh ? '?refresh=true' : '';
  return apiRequest<PlatformInfrastructureServicesResponse>(
    `/platform/infrastructure/services${qs}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformInfrastructureServiceDetail(
  serviceName: InfrastructureServiceName,
  options?: { refresh?: boolean; signal?: AbortSignal },
) {
  const qs = options?.refresh ? '?refresh=true' : '';
  return apiRequest<InfrastructureServiceHealth>(
    `/platform/infrastructure/services/${serviceName}${qs}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformInfrastructureMetrics(
  options?: { refresh?: boolean; signal?: AbortSignal },
) {
  const qs = options?.refresh ? '?refresh=true' : '';
  return apiRequest<PlatformInfrastructureMetricsResponse>(
    `/platform/infrastructure/metrics${qs}`,
    { signal: options?.signal },
  );
}

export function fetchPlatformInfrastructureHistory(
  options?: { signal?: AbortSignal },
) {
  return apiRequest<PlatformInfrastructureHistoryResponse>(
    '/platform/infrastructure/history',
    { signal: options?.signal },
  );
}

export interface PlatformMobileAppOverview {
  id: string;
  businessId: string;
  businessName: string;
  publicAppId: string;
  name: string;
  androidPackageName: string;
  status: string;
  config: {
    allowAnonymousUsers?: boolean;
    requireDeviceIntegrity?: boolean;
    ui?: {
      mode?: string;
      theme?: string;
      primaryColor?: string;
      secondaryColor?: string;
      language?: string;
      headerTitle?: string;
      showHandoff?: boolean;
    };
  };
  updatedAt: string;
}

export function fetchPlatformMobileApps(options?: { signal?: AbortSignal }) {
  return apiRequest<{ mobileApps: PlatformMobileAppOverview[] }>(
    '/platform/mobile-apps',
    { signal: options?.signal },
  );
}

export interface PlatformWebAppOverview {
  id: string;
  businessId: string;
  businessName: string;
  assistantId: string;
  assistantName: string;
  publicAppId: string;
  name: string;
  allowedOrigins: string[];
  status: string;
  config: {
    ui?: {
      mode?: string;
      theme?: string;
      primaryColor?: string;
      secondaryColor?: string;
      language?: string;
      headerTitle?: string;
      showHandoff?: boolean;
    };
  };
  updatedAt: string;
}

export function fetchPlatformWebApps(options?: { signal?: AbortSignal }) {
  return apiRequest<{ webApps: PlatformWebAppOverview[] }>(
    '/platform/web-apps',
    { signal: options?.signal },
  );
}



// --- Free trials ---

export function fetchPlatformTrialSettings(options?: { signal?: AbortSignal }) {
  return apiRequest<{ settings: TrialSettings }>('/platform/billing/trial-settings', {
    signal: options?.signal,
  });
}

export function updatePlatformTrialSettings(input: {
  autoTrialEnabled?: boolean;
  autoTrialDurationDays?: number;
  autoTrialPlanId?: string | null;
  reason: string;
}) {
  return apiRequest<{ settings: TrialSettings }>('/platform/billing/trial-settings', {
    method: 'PATCH',
    body: input,
  });
}

export function fetchPlatformTrials(
  params: { status?: TrialStatus | ''; search?: string; limit?: number; offset?: number },
  options?: { signal?: AbortSignal },
) {
  const query = new URLSearchParams();
  if (params.status) query.set('status', params.status);
  if (params.search && params.search.trim()) query.set('search', params.search.trim());
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const qs = query.toString();
  return apiRequest<PlatformTrialsResponse>(`/platform/billing/trials${qs ? `?${qs}` : ''}`, {
    signal: options?.signal,
  });
}

export function assignPlatformTrial(input: {
  businessId: string;
  planId: string;
  durationDays: number;
  billingInterval: BillingInterval;
  reason: string;
}) {
  return apiRequest<{ trial: TrialRecord; auditLogId: string }>('/platform/billing/trials', {
    method: 'POST',
    body: input,
  });
}

export function extendPlatformTrial(
  subscriptionId: string,
  input: { extendDays: number; reason: string },
) {
  return apiRequest<{ trial: TrialRecord; auditLogId: string }>(
    `/platform/billing/subscriptions/${encodeURIComponent(subscriptionId)}/trial/extend`,
    { method: 'POST', body: input },
  );
}

export function fetchPlatformTrialHistory(
  subscriptionId: string,
  options?: { signal?: AbortSignal },
) {
  return apiRequest<PlatformTrialHistoryResponse>(
    `/platform/billing/subscriptions/${encodeURIComponent(subscriptionId)}/trial-history`,
    { signal: options?.signal },
  );
}
