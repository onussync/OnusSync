export type TenantStatus = 'active' | 'suspended';

export type PlatformSettingCategoryId =
  | 'general'
  | 'branding'
  | 'registration'
  | 'tenant-defaults'
  | 'ai-providers'
  | 'widget'
  | 'email-notifications'
  | 'security'
  | 'api-integrations'
  | 'billing';

export interface PlatformSettingItem {
  key: string;
  label: string;
  description: string;
  value: string | number | boolean;
  valueType: 'string' | 'number' | 'boolean';
  editable: boolean;
  readOnlyReason: string | null;
  isConfigured: boolean;
  updatedAt: string | null;
  updatedBy: { userId: string; displayName: string; email: string } | null;
}

export interface PlatformSettingsCategory {
  id: PlatformSettingCategoryId;
  label: string;
  description: string;
  settings: PlatformSettingItem[];
}

export interface PlatformSettingsOverview {
  totalCategories: number;
  configuredSettings: number;
  environmentManagedSettings: number;
  readOnlySettings: number;
  requiringAttention: number;
  lastUpdatedAt: string | null;
}

export interface PlatformSettingsResponse {
  categories: PlatformSettingsCategory[];
  overview: PlatformSettingsOverview;
}

export interface PlatformSettingHistoryEntry {
  id: string;
  settingKey: string;
  previousValue: string | number | boolean | null;
  newValue: string | number | boolean | null;
  changedBy: { userId: string; displayName: string; email: string };
  requestId: string | null;
  reason: string;
  createdAt: string;
}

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

export interface PlatformTenantMember {
  membershipId: string;
  userId: string;
  businessId: string;
  email: string;
  displayName: string;
  role: BusinessRole | 'staff';
  invitationType: 'business_owner' | 'staff' | null;
  membershipStatus: 'pending' | 'active' | 'inactive';
  accountStatus: 'active' | 'pending_activation';
  activeSessionCount: number;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
}

export interface PlatformAccountInvitation {
  id: string;
  businessId: string;
  userId: string;
  email: string;
  displayName: string;
  role: 'owner' | 'operator';
  invitationType: 'business_owner' | 'staff';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  deliveryStatus: 'pending' | 'sent' | 'failed';
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PlatformAccountDetails {
  business: { id: string; name: string; status: TenantStatus; createdAt: string; suspendedAt: string | null };
  owner: { id: string; displayName: string | null; email: string | null } | null;
  invitations: PlatformAccountInvitation[];
  accountHistory: Array<{ id: string; action: string; actorUserId: string; actorName: string; targetType: string; targetId: string | null; createdAt: string }>;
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

export type BusinessRole = 'owner' | 'operator';
export type PlatformUserAdminStatus = 'active' | 'revoked' | 'none';

export interface PlatformUserSummary {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
  platformAdminStatus: PlatformUserAdminStatus;
  membershipCount: number;
  activeSessionCount: number;
  lastSeenAt: string | null;
}

export interface PlatformUserMembership {
  id: string;
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  role: BusinessRole;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformUserDetail extends PlatformUserSummary {
  platformAdmin: PlatformAdminRecord | null;
  memberships: PlatformUserMembership[];
}

export interface PlatformUsersResponse {
  users: PlatformUserSummary[];
  pagination: PaginationMeta;
}

export interface PlatformUserMutationResponse {
  user: PlatformUserDetail;
  auditLogId: string;
  revokedSessionsCount?: number;
  membershipId?: string;
}

export type PlatformAssistantPublishState = 'published' | 'draft_only';
export type PlatformAssistantPublicAccessStatus = 'active' | 'disabled' | 'none';
export type PlatformAssistantHealthStatus = 'healthy' | 'degraded' | 'unpublished' | 'suspended';

export interface PlatformAssistantSummary {
  id: string;
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  locationId: string | null;
  locationName: string | null;
  displayName: string;
  publishState: PlatformAssistantPublishState;
  publishedVersionNumber: number | null;
  draftVersionNumber: number | null;
  totalVersions: number;
  publicAccessStatus: PlatformAssistantPublicAccessStatus;
  activeWidgetCount: number;
  disabledWidgetCount: number;
  healthStatus: PlatformAssistantHealthStatus;
  conversationCount: number;
  assistantResponseCount: number;
  toolFailureCount: number;
  lastActivityAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformAssistantConfigOverview {
  versionId: string;
  versionNumber: number;
  status: 'draft' | 'published';
  displayName: string;
  language: string;
  tone: string;
  modelSettings: {
    temperature: number | null;
    maxOutputTokens: number | null;
    maxContextMessages: number | null;
  };
  allowedTools: string[];
  allowedKnowledgeScopes: string[];
  knowledgeLocationScope: string;
  selectedKnowledgeLocationCount: number;
  publishedAt: string | null;
  updatedAt: string;
}

export interface PlatformAssistantUsageStats {
  conversationsTotal: number;
  conversationsVisitor: number;
  conversationsPlayground: number;
  handoffsRequested: number;
  aiResponsesTotal: number;
  aiCompleted: number;
  aiAbstained: number;
  aiGrounded: number;
  exactCacheHits: number;
  semanticCacheHits: number;
  geminiResponses: number;
  mockResponses: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencySampleSize: number;
  latencyAvgMs: number | null;
  latencyP95Ms: number | null;
  toolFailures: number;
}

export interface PlatformAssistantWidgetInstallation {
  id: string;
  name: string;
  status: 'active' | 'disabled';
  allowedOriginCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformAssistantDetail extends PlatformAssistantSummary {
  publishedConfig: PlatformAssistantConfigOverview | null;
  draftConfig: PlatformAssistantConfigOverview | null;
  usage: PlatformAssistantUsageStats;
  widgetInstallations: PlatformAssistantWidgetInstallation[];
}

export interface PlatformAssistantsResponse {
  assistants: PlatformAssistantSummary[];
  pagination: PaginationMeta;
}

export interface PlatformAssistantPublicAccessResponse {
  assistant: PlatformAssistantDetail;
  updatedInstallationCount: number;
  revokedVisitorSessionCount: number;
  auditLogId: string;
}

export type PlatformKnowledgeBaseHealthStatus = 'healthy' | 'degraded' | 'empty' | 'suspended';
export type PlatformKnowledgeDocumentStatus = 'uploaded' | 'processing' | 'ready' | 'failed';
export type PlatformKnowledgeDocumentVisibility = 'public' | 'staff_only';

export interface PlatformQdrantCollectionHealth {
  name: string;
  indexedVersionCount: number;
  totalChunks: number;
  embeddingModel: string | null;
  embeddingDimensions: number | null;
  lastIndexedAt: string | null;
}

export interface PlatformQdrantHealthSummary {
  aiServiceStatus: 'ready' | 'unavailable';
  collectionsCount: number;
  collections: PlatformQdrantCollectionHealth[];
  failedCleanupJobsTotal: number;
  pendingCleanupJobsTotal: number;
}

export interface PlatformKnowledgeBaseSummary {
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  healthStatus: PlatformKnowledgeBaseHealthStatus;
  totalDocuments: number;
  readyDocuments: number;
  processingDocuments: number;
  failedDocuments: number;
  totalChunks: number;
  activeBytes: number;
  totalVersionBytes: number;
  failedIngestionJobs: number;
  pendingIngestionJobs: number;
  failedCleanupJobs: number;
  pendingCleanupJobs: number;
  qdrantCollections: string[];
  knowledgeEpoch: number;
  lastIndexedAt: string | null;
  lastDocumentUpdatedAt: string | null;
}

export interface PlatformKnowledgeBaseFailure {
  id: string;
  jobKind: 'ingestion' | 'vector_cleanup';
  documentId: string;
  documentTitle: string;
  documentVersionId: string | null;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
  updatedAt: string;
}

export interface PlatformKnowledgeBaseDocument {
  id: string;
  businessId: string;
  title: string;
  visibility: PlatformKnowledgeDocumentVisibility;
  status: PlatformKnowledgeDocumentStatus;
  locationId: string | null;
  locationName: string | null;
  currentVersionNumber: number;
  activeVersionId: string | null;
  latestVersionId: string | null;
  latestVersionStatus: string | null;
  sourceFilename: string | null;
  mimeType: string | null;
  byteSize: number;
  charCount: number;
  chunkCount: number;
  qdrantCollection: string | null;
  embeddingModel: string | null;
  embeddingDimensions: number | null;
  indexedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformKnowledgeBaseDetail extends PlatformKnowledgeBaseSummary {
  publicDocuments: number;
  staffOnlyDocuments: number;
  lastInvalidatedAt: string | null;
  lastInvalidatedReason: string | null;
  recentFailures: PlatformKnowledgeBaseFailure[];
}

export interface PlatformKnowledgeBasesResponse {
  knowledgeBases: PlatformKnowledgeBaseSummary[];
  qdrantHealth: PlatformQdrantHealthSummary;
  pagination: PaginationMeta;
}

export interface PlatformKnowledgeBaseDetailResponse {
  knowledgeBase: PlatformKnowledgeBaseDetail;
  documents: PlatformKnowledgeBaseDocument[];
  pagination: PaginationMeta;
}

export interface PlatformKnowledgeRetryResponse {
  businessId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentStatus: string;
  versionStatus: string;
  auditLogId: string;
}

export interface PlatformKnowledgeCacheInvalidateResponse {
  businessId: string;
  knowledgeEpoch: number;
  lastInvalidatedAt: string | null;
  auditLogId: string;
}

export type PlatformWidgetStatus = 'active' | 'disabled';
export type PlatformWidgetHealthStatus = 'healthy' | 'disabled' | 'misconfigured' | 'suspended';

export interface PlatformWidgetSummary {
  id: string;
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  assistantId: string;
  assistantDisplayName: string;
  assistantPublished: boolean;
  assistantAllowsPublicScope: boolean;
  name: string;
  template: string;
  status: PlatformWidgetStatus;
  healthStatus: PlatformWidgetHealthStatus;
  allowedOriginsCount: number;
  activeSessionsCount: number;
  totalSessionsCount: number;
  totalConversationsCount: number;
  totalTurnsCount: number;
  lastSessionAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformWidgetOriginUsage {
  origin: string;
  totalSessions: number;
  activeSessions: number;
  totalConversations: number;
  lastSessionAt: string | null;
}

export interface PlatformWidgetDiagnostics {
  tenantActive: boolean;
  installationActive: boolean;
  assistantPublished: boolean;
  assistantAllowsPublicScope: boolean;
  hasAllowedOrigins: boolean;
  issues: string[];
}

export interface PlatformWidgetDetail extends PlatformWidgetSummary {
  allowedOrigins: string[];
  sessionStats: {
    totalSessions: number;
    activeSessions: number;
    revokedSessions: number;
    expiredSessions: number;
    sessionsLastHour: number;
    hourlySessionQuota: number;
    lastSessionAt: string | null;
  };
  usageStats: {
    totalConversations: number;
    totalTurns: number;
  };
  originBreakdown: PlatformWidgetOriginUsage[];
  diagnostics: PlatformWidgetDiagnostics;
}

export interface PlatformWidgetsResponse {
  widgets: PlatformWidgetSummary[];
  pagination: PaginationMeta;
}

export interface PlatformWidgetTransitionResponse {
  widget: PlatformWidgetDetail;
  revokedVisitorSessionCount: number;
  auditLogId: string;
}

export type PlatformAiProvider = 'gemini' | 'mock' | 'unrecorded';
export type PlatformAiUsageTenantSortBy =
  | 'totalTokens'
  | 'totalResponses'
  | 'toolFailures'
  | 'businessName';

export interface PlatformAiCostUnavailable {
  costAvailable: false;
  estimatedCostUsd: null;
  currency: null;
  pricingSource: null;
  reason: string;
}

export interface PlatformAiUsageOverviewResponse {
  range: {
    from: string;
    to: string;
    timezone: 'UTC';
  };
  filters: {
    businessId: string | null;
    provider: PlatformAiProvider | null;
    model: string | null;
  };
  metrics: {
    totalResponses: number;
    completedResponses: number;
    abstainedResponses: number;
    groundedResponses: number;
    exactCacheHits: number;
    semanticCacheHits: number;
    toolFailures: number;
    failedRequestsAvailable: false;
    failedRequestsUnavailableReason: string;
    tokens: {
      input: number;
      output: number;
      total: number;
      responsesWithUsage: number;
      responsesWithoutUsage: number;
    };
    latencyMs: {
      sampleSize: number;
      avg: number | null;
      p50: number | null;
      p95: number | null;
      max: number | null;
    };
    cost: PlatformAiCostUnavailable;
  };
}

export interface PlatformAiUsageTrendPoint {
  date: string;
  totalResponses: number;
  completedResponses: number;
  abstainedResponses: number;
  toolFailures: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  responsesWithUsage: number;
  latencyAvgMs: number | null;
  estimatedCostUsd: null;
}

export interface PlatformAiUsageTrendsResponse {
  range: { from: string; to: string; timezone: 'UTC' };
  filters: {
    businessId: string | null;
    provider: PlatformAiProvider | null;
    model: string | null;
  };
  costAvailable: false;
  costUnavailableReason: string;
  points: PlatformAiUsageTrendPoint[];
}

export interface PlatformAiUsageTenantSummary {
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  totalResponses: number;
  completedResponses: number;
  abstainedResponses: number;
  toolFailures: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  responsesWithUsage: number;
  responsesWithoutUsage: number;
  latencyAvgMs: number | null;
  estimatedCostUsd: null;
}

export interface PlatformAiUsageTenantsResponse {
  range: { from: string; to: string; timezone: 'UTC' };
  costAvailable: false;
  costUnavailableReason: string;
  tenants: PlatformAiUsageTenantSummary[];
  pagination: PaginationMeta;
}

export interface PlatformAiUsageProviderSummary {
  provider: string;
  totalResponses: number;
  completedResponses: number;
  abstainedResponses: number;
  toolFailures: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  responsesWithUsage: number;
  responsesWithoutUsage: number;
  latencyAvgMs: number | null;
  estimatedCostUsd: null;
}

export interface PlatformAiUsageModelSummary extends PlatformAiUsageProviderSummary {
  model: string;
}

export interface PlatformAiUsageTenantDetail extends PlatformAiUsageTenantSummary {
  byProvider: PlatformAiUsageProviderSummary[];
  byModel: PlatformAiUsageModelSummary[];
}

export interface PlatformAiUsageTenantDetailResponse {
  range: { from: string; to: string; timezone: 'UTC' };
  costAvailable: false;
  costUnavailableReason: string;
  tenant: PlatformAiUsageTenantDetail;
}

export interface PlatformAiUsageModelsResponse {
  range: { from: string; to: string; timezone: 'UTC' };
  costAvailable: false;
  costUnavailableReason: string;
  models: PlatformAiUsageModelSummary[];
  pagination: PaginationMeta;
}

export interface PlatformAiUsageProvidersResponse {
  range: { from: string; to: string; timezone: 'UTC' };
  costAvailable: false;
  costUnavailableReason: string;
  providers: PlatformAiUsageProviderSummary[];
}

export type BillingInterval = 'monthly' | 'yearly';
export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'cancelled'
  | 'expired'
  | 'suspended';
export type BillingPaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';
export type BillingInvoiceStatus = 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';

export interface SubscriptionPlanRecord {
  id: string;
  name: string;
  description: string | null;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  defaultBillingInterval: BillingInterval;
  aiRequestLimit: number | null;
  aiTokenLimit: number | null;
  widgetLimit: number | null;
  staffLimit: number | null;
  kbStorageLimitBytes: number | null;
  featureEntitlements: Record<string, boolean | string | number>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSubscriptionRecord {
  id: string;
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  planId: string;
  planName: string;
  planIsActive: boolean;
  status: SubscriptionStatus;
  billingInterval: BillingInterval;
  unitPriceCents: number;
  currency: string;
  managementMode: 'manual' | 'gateway';
  startedAt: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  renewalAt: string | null;
  trialEndsAt: string | null;
  cancelledAt: string | null;
  gracePeriodEndsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BillingPaymentRecord {
  id: string;
  businessId: string;
  businessName: string;
  subscriptionId: string | null;
  amountCents: number;
  currency: string;
  status: BillingPaymentStatus;
  provider: string;
  providerTransactionRef: string | null;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface BillingInvoiceRecord {
  id: string;
  businessId: string;
  businessName: string;
  subscriptionId: string | null;
  invoiceNumber: string;
  amountCents: number;
  taxCents: number;
  currency: string;
  status: BillingInvoiceStatus;
  issuedAt: string;
  dueAt: string | null;
  paidAt: string | null;
  downloadAvailable: boolean;
  createdAt: string;
}

export interface PlatformBillingOverviewResponse {
  gatewayConfigured: false;
  gatewayStatusReason: string;
  revenueAvailable: false;
  mrrCents: null;
  arrCents: null;
  revenueUnavailableReason: string;
  plans: { total: number; active: number };
  subscriptions: {
    total: number;
    subscribedTenants: number;
    trialing: number;
    active: number;
    pastDue: number;
    cancelled: number;
    expired: number;
    suspended: number;
  };
  payments: {
    total: number;
    succeeded: number;
    failed: number;
    pending: number;
    refunded: number;
  };
  invoices: {
    total: number;
    open: number;
    paid: number;
    void: number;
    uncollectible: number;
  };
}

export interface PlatformBillingPlansResponse {
  plans: SubscriptionPlanRecord[];
  pagination: PaginationMeta;
}

export interface PlatformBillingSubscriptionsResponse {
  gatewayConfigured: false;
  subscriptions: TenantSubscriptionRecord[];
  pagination: PaginationMeta;
}

export interface PlatformBillingPaymentsResponse {
  gatewayConfigured: false;
  gatewayStatusReason: string;
  payments: BillingPaymentRecord[];
  pagination: PaginationMeta;
}

export interface PlatformBillingInvoicesResponse {
  gatewayConfigured: false;
  invoiceGenerationStatus: 'pending_gateway';
  invoices: BillingInvoiceRecord[];
  pagination: PaginationMeta;
}

export type InfrastructureServiceStatus =
  | 'healthy'
  | 'degraded'
  | 'unhealthy'
  | 'unknown'
  | 'not_configured';

export type InfrastructureServiceName =
  | 'backend'
  | 'postgres'
  | 'redis'
  | 'ai_backend'
  | 'gemini'
  | 'qdrant'
  | 'widget_hosting'
  | 'super_admin';

export type InfrastructureOverallStatus = 'healthy' | 'degraded' | 'unhealthy';

export interface InfrastructureServiceCheckSummary {
  healthy: number;
  degraded: number;
  unhealthy: number;
  unknown: number;
  notConfigured: number;
}

export interface InfrastructureServiceHealth {
  name: InfrastructureServiceName;
  displayName: string;
  category: 'core' | 'ai' | 'frontend';
  status: InfrastructureServiceStatus;
  configured: boolean;
  liveCheckSupported: boolean;
  responseTimeMs: number | null;
  checkedAt: string;
  message: string;
  details: Record<string, string | number | boolean | null>;
}

export interface PlatformInfrastructureOverviewResponse {
  overallStatus: InfrastructureOverallStatus;
  checkedAt: string;
  cached: boolean;
  cacheTtlMs: number;
  summary: InfrastructureServiceCheckSummary;
  services: InfrastructureServiceHealth[];
  unavailableMetrics: string[];
}

export interface PlatformInfrastructureServicesResponse {
  checkedAt: string;
  cached: boolean;
  services: InfrastructureServiceHealth[];
}

export interface PlatformInfrastructureMetricsResponse {
  checkedAt: string;
  cached: boolean;
  process: {
    uptimeSeconds: number;
    nodeVersion: string;
    memoryRssBytes: number;
    memoryHeapUsedBytes: number;
    memoryHeapTotalBytes: number;
    cpuUserMicros: number;
    cpuSystemMicros: number;
    eventLoopDelayMs: {
      mean: number | null;
      p95: number | null;
      max: number | null;
    };
  };
  database: {
    status: InfrastructureServiceStatus;
    responseTimeMs: number | null;
    pool: {
      max: number;
      totalCount: number;
      idleCount: number;
      activeCount: number;
      waitingCount: number;
    };
  };
  cache: {
    enabled: boolean;
    status: InfrastructureServiceStatus;
    responseTimeMs: number | null;
  };
  unavailableMetrics: string[];
}

export interface PlatformInfrastructureHistoryResponse {
  available: boolean;
  reason: string;
  snapshots: Array<{
    checkedAt: string;
    overallStatus: InfrastructureOverallStatus;
  }>;
}



// --- Free trials (Phase 2 APIs under /platform/billing) ---

export type TrialStatus = 'active' | 'expired' | 'converted' | 'ended' | 'no_subscription';
export type TrialSource = 'auto' | 'admin' | 'legacy';
export type TrialSettingsWarning =
  | 'NO_PLAN_CONFIGURED'
  | 'PLAN_NOT_FOUND'
  | 'PLAN_INACTIVE'
  | 'INVALID_DURATION';

export interface TrialSettings {
  autoTrialEnabled: boolean;
  durationDays: number;
  presets: number[];
  minDays: number;
  maxDays: number;
  planId: string | null;
  plan: { id: string; name: string; currency: string; isActive: boolean } | null;
  manualAssignmentEnabled: boolean;
  warning: TrialSettingsWarning | null;
}

export interface TrialRecord {
  claimId: string;
  businessId: string;
  businessName: string;
  subscriptionId: string | null;
  planId: string | null;
  planName: string | null;
  source: TrialSource;
  status: TrialStatus;
  durationDays: number;
  startedAt: string;
  endsAt: string;
  remainingDays: number;
  totalDays: number;
}

export interface TrialEventRecord {
  id: string;
  eventType: 'assigned' | 'extended';
  actorType: 'system' | 'platform_admin';
  platformAdminId: string | null;
  daysDelta: number;
  previousEndsAt: string | null;
  newEndsAt: string;
  reason: string | null;
  createdAt: string;
}

export interface PlatformTrialsResponse {
  trials: TrialRecord[];
  pagination: PaginationMeta;
}

export interface PlatformTrialHistoryResponse {
  trial: TrialRecord;
  events: TrialEventRecord[];
}
