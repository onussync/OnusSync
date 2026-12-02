import type { AnalyticsQuery, AnalyticsSummary } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Same limits as backend/src/modules/analytics/analytics.types.ts. */
export const ANALYTICS_MAX_RANGE_DAYS = 366;
export const ANALYTICS_DEFAULT_RANGE_DAYS = 30;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function toDateOnly(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** UTC midnight of a real calendar date, or null (`2026-02-30` is rejected, not rolled over). */
export function parseDateOnly(value: string): number | null {
  const match = DATE_ONLY.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const probe = new Date(ms);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return ms;
}

/** The last 30 UTC days including today. */
export function defaultAnalyticsQuery(now: Date = new Date()): AnalyticsQuery {
  return presetAnalyticsQuery(ANALYTICS_DEFAULT_RANGE_DAYS, false, now);
}

/** Last N UTC days including today. */
export function presetAnalyticsQuery(
  days: number,
  includePlayground = false,
  now: Date = new Date(),
): AnalyticsQuery {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return {
    from: toDateOnly(today - (Math.max(1, days) - 1) * DAY_MS),
    to: toDateOnly(today),
    includePlayground,
  };
}

/** Client-side check before sending; the backend validates again and stays authoritative. */
export function validateAnalyticsRange(query: Pick<AnalyticsQuery, 'from' | 'to'>): string | null {
  const from = parseDateOnly(query.from);
  const to = parseDateOnly(query.to);
  if (from === null || to === null) return 'Enter valid start and end dates.';
  if (from > to) return 'The start date must be on or before the end date.';
  const days = (to - from) / DAY_MS + 1;
  if (days > ANALYTICS_MAX_RANGE_DAYS) return `The date range must not exceed ${ANALYTICS_MAX_RANGE_DAYS} days.`;
  return null;
}

/** Converts the response's exclusive `to` instant into the inclusive last day for display. */
export function describeRange(range: AnalyticsSummary['range']): { from: string; to: string } {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  return {
    from: Number.isFinite(from) ? toDateOnly(from) : range.from,
    to: Number.isFinite(to) ? toDateOnly(to - 1) : range.to,
  };
}

/** True when the window holds no recorded activity of any kind (all counters are zero). */
export function isEmptySummary(summary: AnalyticsSummary): boolean {
  const counters = [
    summary.conversations.started,
    summary.conversations.handoffsRequested,
    summary.messages.user,
    summary.messages.assistant,
    summary.messages.operator,
    summary.ai.responses,
    summary.leads.total,
    summary.bookings.total,
    summary.failures.toolActions,
    summary.failures.webhookDeliveries,
    summary.failures.documentIngestion,
  ];
  return counters.every((value) => value === 0);
}
