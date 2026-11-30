// Step 10.04: tenant-scoped analytics summary (FR-14). Every value is derived from existing
// business records; nothing here is persisted.

export const ANALYTICS_METRICS_VERSION = 'analytics-v1';

/** Maximum width of one query window. Bounds the rows a single request can scan. */
export const ANALYTICS_MAX_RANGE_DAYS = 366;
export const ANALYTICS_DEFAULT_RANGE_DAYS = 30;

export type ConversationChannel = 'visitor' | 'playground';

/** Where a lead or booking came from. `staff` = entered by staff without a linked conversation. */
export type RecordOrigin = 'visitor' | 'playground' | 'staff';

export interface AnalyticsQuery {
  /** Inclusive lower bound (UTC instant). */
  from: Date;
  /** Exclusive upper bound (UTC instant). */
  to: Date;
  includePlayground: boolean;
}

export interface AnalyticsScope extends AnalyticsQuery {
  businessId: string;
  /** Conversation channels counted for this request; derived from `includePlayground`. */
  channels: ConversationChannel[];
}

export interface ConversationCounts {
  started: number;
  byChannel: Record<string, number>;
  byStatus: Record<string, number>;
  handoffsRequested: number;
}

export interface MessageCounts {
  user: number;
  assistant: number;
  operator: number;
}

export interface AiUsageCounts {
  responses: number;
  completed: number;
  abstained: number;
  grounded: number;
  exactCacheHits: number;
  semanticCacheHits: number;
  byMode: Record<string, number>;
  responsesWithUsage: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencySampleSize: number;
  latencyAvgMs: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  latencyMaxMs: number | null;
}

export interface OriginStatusCounts {
  total: number;
  byOrigin: Record<string, number>;
  byStatus: Record<string, number>;
}

export interface FailureCounts {
  toolActions: number;
  webhookDeliveries: number;
  documentIngestion: number;
}

export interface AnalyticsSnapshot {
  conversations: ConversationCounts;
  messages: MessageCounts;
  ai: AiUsageCounts;
  leads: OriginStatusCounts;
  bookings: OriginStatusCounts;
  failures: FailureCounts;
}

/** A metric the platform cannot report truthfully yet. Never replaced with a guessed number. */
export interface UnavailableMetric {
  available: false;
  value: null;
  reason: string;
}
