import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  costReport,
  readPlatformChannelUsage,
  readTenantUsageSummary,
  type ChannelUsage,
  type UsageBreakdown,
} from './usage-reporting.repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 366;
const ALLOWED_PLATFORM_KEYS = new Set(['from', 'to', 'businessId']);

function withCost(usage: ChannelUsage, includeCost: boolean) {
  const { costMicros, ...rest } = usage;
  return includeCost ? { ...rest, cost: costReport(costMicros) } : rest;
}

function serializeBreakdown(breakdown: UsageBreakdown, includeCost: boolean) {
  return {
    byChannel: {
      widget: withCost(breakdown.byChannel.widget, includeCost),
      mobile: withCost(breakdown.byChannel.mobile, includeCost),
      playground: withCost(breakdown.byChannel.playground, includeCost),
    },
    total: withCost(breakdown.total, includeCost),
    inFlightRequests: breakdown.inFlightRequests,
    refundedRequests: breakdown.refundedRequests,
  };
}

/** Tenant usage for the current period. The business comes from verified membership only. */
export async function handleGetTenantUsage(req: Request, res: Response): Promise<void> {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  const summary = await readTenantUsageSummary(req.tenant.businessId);
  // Cost reflects platform model pricing, so only owners see it; operators get token and request counts.
  const includeCost = req.tenant.role === 'owner';

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    usage: { ...summary, channels: serializeBreakdown(summary.channels, includeCost) },
  });
}

function singleDate(value: unknown, name: string): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || !/^\d{4}-\d{2}-\d{2}/.test(value)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${name} must be an ISO 8601 date or date-time.`);
  }
  return new Date(value);
}

/** Platform-admin channel usage; the router already requires a verified platform admin. */
export async function handlePlatformChannelUsage(req: Request, res: Response): Promise<void> {
  const query = req.query as Record<string, unknown>;
  for (const key of Object.keys(query)) {
    if (!ALLOWED_PLATFORM_KEYS.has(key)) {
      throw new HttpError(400, 'VALIDATION_ERROR', `Unknown query parameter: ${key}.`);
    }
  }

  const to = singleDate(query.to, 'to') ?? new Date();
  const from = singleDate(query.from, 'from') ?? new Date(to.getTime() - DEFAULT_RANGE_DAYS * DAY_MS);
  if (from >= to) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'from must be earlier than to.');
  }
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
    throw new HttpError(400, 'VALIDATION_ERROR', `The range may not exceed ${MAX_RANGE_DAYS} days.`);
  }
  const businessId = query.businessId === undefined ? null : validateUuid(query.businessId, 'businessId');

  const result = await readPlatformChannelUsage({ from, to, businessId, tenantLimit: 50 });

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    range: result.range,
    businessId: result.businessId,
    channels: serializeBreakdown(result.channels, true),
    tenants: result.tenants.map((tenant) => ({
      businessId: tenant.businessId,
      businessName: tenant.businessName,
      usage: serializeBreakdown(tenant.usage, true),
    })),
  });
}
