import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { readAnalyticsSnapshot } from './analytics.repository.js';
import {
  ANALYTICS_METRICS_VERSION,
  type AnalyticsScope,
  type AnalyticsSnapshot,
  type UnavailableMetric,
} from './analytics.types.js';
import { validateAnalyticsQuery } from './analytics.validation.js';

// Reported as unavailable rather than estimated: OnusSync has no verified per-model price
// source, and a failed AI turn (timeout/5xx) is returned to the caller without writing a row.
const AI_COST_UNAVAILABLE: UnavailableMetric = {
  available: false,
  value: null,
  reason: 'No verified model pricing source is configured; token totals are reported instead.',
};

const AI_REQUEST_FAILURES_UNAVAILABLE: UnavailableMetric = {
  available: false,
  value: null,
  reason: 'Failed AI requests are not persisted; only completed and abstained responses are recorded.',
};

function serializeSummary(scope: AnalyticsScope, snapshot: AnalyticsSnapshot, generatedAt: Date) {
  const { ai } = snapshot;
  return {
    metricsVersion: ANALYTICS_METRICS_VERSION,
    businessId: scope.businessId,
    generatedAt: generatedAt.toISOString(),
    range: { from: scope.from.toISOString(), to: scope.to.toISOString(), timezone: 'UTC' },
    filters: { includePlayground: scope.includePlayground, channels: scope.channels },
    conversations: snapshot.conversations,
    messages: snapshot.messages,
    ai: {
      responses: ai.responses,
      byStatus: { completed: ai.completed, abstained: ai.abstained },
      grounded: ai.grounded,
      cacheHits: { exact: ai.exactCacheHits, semantic: ai.semanticCacheHits },
      byMode: ai.byMode,
      tokens: {
        input: ai.inputTokens,
        output: ai.outputTokens,
        total: ai.totalTokens,
        responsesWithUsage: ai.responsesWithUsage,
      },
      latencyMs: {
        sampleSize: ai.latencySampleSize,
        avg: ai.latencyAvgMs,
        p50: ai.latencyP50Ms,
        p95: ai.latencyP95Ms,
        max: ai.latencyMaxMs,
      },
      estimatedCostUsd: AI_COST_UNAVAILABLE,
    },
    leads: snapshot.leads,
    bookings: snapshot.bookings,
    failures: {
      toolActions: snapshot.failures.toolActions,
      webhookDeliveries: snapshot.failures.webhookDeliveries,
      documentIngestion: snapshot.failures.documentIngestion,
      aiRequests: AI_REQUEST_FAILURES_UNAVAILABLE,
    },
  };
}

export async function handleGetAnalyticsSummary(req: Request, res: Response): Promise<void> {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  const query = validateAnalyticsQuery(req.query as Record<string, unknown>);
  const scope: AnalyticsScope = {
    ...query,
    // The business comes from verified membership, never from the query string.
    businessId: req.tenant.businessId,
    channels: query.includePlayground ? ['visitor', 'playground'] : ['visitor'],
  };

  const snapshot = await readAnalyticsSnapshot(scope);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ analytics: serializeSummary(scope, snapshot, new Date()) });
}
