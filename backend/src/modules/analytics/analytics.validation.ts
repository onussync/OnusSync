import { HttpError } from '../../utils/http-error.js';
import {
  ANALYTICS_DEFAULT_RANGE_DAYS,
  ANALYTICS_MAX_RANGE_DAYS,
  type AnalyticsQuery,
} from './analytics.types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ALLOWED_QUERY_KEYS = new Set(['from', 'to', 'includePlayground']);

// Date-only (`2026-11-01`) or an ISO 8601 date-time with an explicit `Z` or `±hh:mm` offset.
// Offset-less date-times are rejected because their meaning depends on the server timezone.
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function invalid(message: string): HttpError {
  return new HttpError(400, 'VALIDATION_ERROR', message);
}

function singleString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw invalid(`${name} must be provided once as a string.`);
  }
  return value;
}

/** `new Date('2026-02-30')` silently rolls over to March 2, so check the calendar date explicitly. */
function isRealCalendarDate(year: number, month: number, day: number): boolean {
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
  );
}

interface ParsedBound {
  instant: Date;
  dateOnly: boolean;
}

function parseBound(raw: string, name: string): ParsedBound {
  const value = raw.trim();
  const dateOnly = DATE_ONLY.exec(value);
  const dateTime = dateOnly ? null : DATE_TIME.exec(value);
  const parts = dateOnly ?? dateTime;

  if (!parts) {
    throw invalid(`${name} must be a date (YYYY-MM-DD) or an ISO 8601 date-time with a timezone offset.`);
  }
  if (!isRealCalendarDate(Number(parts[1]), Number(parts[2]), Number(parts[3]))) {
    throw invalid(`${name} is not a valid calendar date.`);
  }

  const instant = new Date(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(instant.getTime())) {
    throw invalid(`${name} is not a valid date-time.`);
  }
  return { instant, dateOnly: dateOnly !== null };
}

function parseBoolean(raw: string | undefined, name: string): boolean {
  if (raw === undefined) return false;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw invalid(`${name} must be "true" or "false".`);
}

/**
 * Validates the analytics window. The window is half-open: `from <= t < to`.
 * A date-only `to` covers that whole UTC day (`to=2026-11-30` ends at 2026-12-01T00:00Z).
 * Defaults to the last 30 days ending now.
 */
export function validateAnalyticsQuery(
  query: Record<string, unknown>,
  now: Date = new Date(),
): AnalyticsQuery {
  for (const key of Object.keys(query)) {
    if (!ALLOWED_QUERY_KEYS.has(key)) {
      throw invalid(`Unexpected query parameter "${key}".`);
    }
  }

  const rawFrom = singleString(query.from, 'from');
  const rawTo = singleString(query.to, 'to');
  const includePlayground = parseBoolean(
    singleString(query.includePlayground, 'includePlayground'),
    'includePlayground',
  );

  let to = now;
  if (rawTo !== undefined) {
    const parsed = parseBound(rawTo, 'to');
    to = parsed.dateOnly ? new Date(parsed.instant.getTime() + DAY_MS) : parsed.instant;
  }

  const from =
    rawFrom !== undefined
      ? parseBound(rawFrom, 'from').instant
      : new Date(to.getTime() - ANALYTICS_DEFAULT_RANGE_DAYS * DAY_MS);

  if (from.getTime() >= to.getTime()) {
    throw new HttpError(400, 'INVALID_DATE_RANGE', '"from" must be earlier than "to".');
  }
  if (to.getTime() - from.getTime() > ANALYTICS_MAX_RANGE_DAYS * DAY_MS) {
    throw new HttpError(
      400,
      'INVALID_DATE_RANGE',
      `The date range must not exceed ${ANALYTICS_MAX_RANGE_DAYS} days.`,
    );
  }

  return { from, to, includePlayground };
}
