import type { BusinessRole, TenantStatus } from '../../types/express.js';

export type PlatformUserAdminStatus = 'active' | 'revoked' | 'none';

export interface PlatformAdminRecord {
  id: string;
  userId: string;
  status: 'active' | 'revoked';
  createdAt: string;
  updatedAt: string;
}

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

export type PlatformAiProvider = 'gemini' | 'mock' | 'unrecorded';

export interface PlatformAiCostUnavailable {
  costAvailable: false;
  estimatedCostUsd: null;
  currency: null;
  pricingSource: null;
  reason: string;
}

export interface PlatformAiUsageOverview {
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

