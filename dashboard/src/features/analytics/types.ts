// Mirrors GET /api/v1/businesses/:businessId/analytics/summary (backend Step 10.04,
// metricsVersion "analytics-v1"). Aggregate counts only; no content or contact details.

/** A metric the backend cannot report truthfully. The dashboard never substitutes an estimate. */
export interface UnavailableMetric {
  available: false;
  value: null;
  reason: string;
}

export interface AvailableMetric {
  available: true;
  value: number;
}

export type OptionalMetric = UnavailableMetric | AvailableMetric;

export type CountMap = Record<string, number>;

export interface OriginStatusCounts {
  total: number;
  byOrigin: CountMap;
  byStatus: CountMap;
}

export interface AnalyticsSummary {
  metricsVersion: string;
  businessId: string;
  generatedAt: string;
  /** Half-open UTC window: from <= t < to. */
  range: { from: string; to: string; timezone: string };
  filters: { includePlayground: boolean; channels: string[] };
  conversations: { started: number; byChannel: CountMap; byStatus: CountMap; handoffsRequested: number };
  messages: { user: number; assistant: number; operator: number };
  ai: {
    responses: number;
    byStatus: { completed: number; abstained: number };
    grounded: number;
    cacheHits: { exact: number; semantic: number };
    byMode: CountMap;
    tokens: { input: number; output: number; total: number; responsesWithUsage: number };
    /** Live (non-cached, non-mock) responses only; null when the sample is empty. */
    latencyMs: { sampleSize: number; avg: number | null; p50: number | null; p95: number | null; max: number | null };
    estimatedCostUsd: OptionalMetric;
  };
  leads: OriginStatusCounts;
  bookings: OriginStatusCounts;
  failures: { toolActions: number; webhookDeliveries: number; documentIngestion: number; aiRequests: OptionalMetric };
}

export interface AnalyticsQuery {
  /** Inclusive start date, YYYY-MM-DD (UTC). */
  from: string;
  /** Inclusive end date, YYYY-MM-DD (UTC); the backend covers that whole UTC day. */
  to: string;
  includePlayground: boolean;
}
