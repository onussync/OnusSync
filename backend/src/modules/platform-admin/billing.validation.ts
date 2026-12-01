import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import type {
  BillingInterval,
  BillingInvoiceStatus,
  BillingPaymentStatus,
  SubscriptionStatus,
} from './billing.types.js';

const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function createRequiredReasonSchema(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(500, `${label} must be at most 500 characters.`)
    .refine((value) => /\S/.test(value), `${label} must not be blank.`);
}

const entitlementsSchema = z
  .record(z.string().trim().min(1).max(64), z.union([z.boolean(), z.string().max(120), z.number().finite()]))
  .default({});

const createPlanSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Plan name is required.')
    .max(120, 'Plan name must be at most 120 characters.')
    .refine((v) => /\S/.test(v), 'Plan name must not be blank.'),
  description: z.string().trim().max(1000).nullable().optional(),
  monthlyPriceCents: z.number().int().min(0).max(100_000_000),
  yearlyPriceCents: z.number().int().min(0).max(1_000_000_000),
  currency: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => CURRENCY_PATTERN.test(v), 'Currency must be a 3-letter ISO code (e.g. USD).')
    .default('USD'),
  defaultBillingInterval: z.enum(['monthly', 'yearly']).default('monthly'),
  aiRequestLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
  aiTokenLimit: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  widgetLimit: z.number().int().min(0).max(100_000).nullable().optional(),
  staffLimit: z.number().int().min(0).max(100_000).nullable().optional(),
  kbStorageLimitBytes: z.number().int().min(0).max(10_000_000_000_000).nullable().optional(),
  featureEntitlements: entitlementsSchema.optional(),
  isActive: z.boolean().default(true),
  reason: createRequiredReasonSchema('Audit reason').optional(),
});

const updatePlanSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Plan name must not be empty.')
      .max(120, 'Plan name must be at most 120 characters.')
      .refine((v) => /\S/.test(v), 'Plan name must not be blank.')
      .optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    monthlyPriceCents: z.number().int().min(0).max(100_000_000).optional(),
    yearlyPriceCents: z.number().int().min(0).max(1_000_000_000).optional(),
    currency: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => CURRENCY_PATTERN.test(v), 'Currency must be a 3-letter ISO code (e.g. USD).')
      .optional(),
    defaultBillingInterval: z.enum(['monthly', 'yearly']).optional(),
    aiRequestLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
    aiTokenLimit: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    widgetLimit: z.number().int().min(0).max(100_000).nullable().optional(),
    staffLimit: z.number().int().min(0).max(100_000).nullable().optional(),
    kbStorageLimitBytes: z.number().int().min(0).max(10_000_000_000_000).nullable().optional(),
    featureEntitlements: entitlementsSchema.optional(),
    reason: createRequiredReasonSchema('Audit reason'),
  })
  .strict();

const listPlansQuerySchema = z.object({
  isActive: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listSubscriptionsQuerySchema = z.object({
  status: z
    .enum(['trialing', 'active', 'past_due', 'cancelled', 'expired', 'suspended'])
    .optional(),
  planId: z.string().trim().optional(),
  businessId: z.string().trim().optional(),
  search: z.string().trim().max(120).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const createSubscriptionSchema = z.object({
  businessId: z.string().trim(),
  planId: z.string().trim(),
  billingInterval: z.enum(['monthly', 'yearly']).default('monthly'),
  trialDays: z.number().int().min(0).max(90).default(0),
  reason: createRequiredReasonSchema('Audit reason'),
});

const changePlanSchema = z.object({
  planId: z.string().trim(),
  billingInterval: z.enum(['monthly', 'yearly']),
  reason: createRequiredReasonSchema('Audit reason'),
});

const extendSubscriptionSchema = z.object({
  extendDays: z.number().int().min(1).max(365),
  reason: createRequiredReasonSchema('Audit reason'),
});

const listPaymentsQuerySchema = z.object({
  businessId: z.string().trim().optional(),
  status: z.enum(['pending', 'succeeded', 'failed', 'refunded']).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listInvoicesQuerySchema = z.object({
  businessId: z.string().trim().optional(),
  status: z.enum(['draft', 'open', 'paid', 'void', 'uncollectible']).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

function parseOptionalDateRange(fromRaw?: string, toRaw?: string): { from?: Date; to?: Date } {
  let from: Date | undefined;
  let to: Date | undefined;

  if (fromRaw && fromRaw.length > 0) {
    const iso = DATE_ONLY_PATTERN.test(fromRaw) ? `${fromRaw}T00:00:00.000Z` : fromRaw;
    from = new Date(iso);
    if (Number.isNaN(from.getTime())) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid from date parameter.');
    }
  }

  if (toRaw && toRaw.length > 0) {
    const iso = DATE_ONLY_PATTERN.test(toRaw) ? `${toRaw}T23:59:59.999Z` : toRaw;
    to = new Date(iso);
    if (Number.isNaN(to.getTime())) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid to date parameter.');
    }
  }

  if (from && to && from > to) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'from date must not be after to date.');
  }

  return {
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

export function validateCreatePlanBody(body: unknown) {
  const parsed = createPlanSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid plan payload.');
  }
  const d = parsed.data;
  return {
    name: d.name,
    description: d.description && d.description.length > 0 ? d.description : null,
    monthlyPriceCents: d.monthlyPriceCents,
    yearlyPriceCents: d.yearlyPriceCents,
    currency: d.currency,
    defaultBillingInterval: d.defaultBillingInterval,
    aiRequestLimit: d.aiRequestLimit ?? null,
    aiTokenLimit: d.aiTokenLimit ?? null,
    widgetLimit: d.widgetLimit ?? null,
    staffLimit: d.staffLimit ?? null,
    kbStorageLimitBytes: d.kbStorageLimitBytes ?? null,
    featureEntitlements: d.featureEntitlements ?? {},
    isActive: d.isActive,
    reason: d.reason ?? null,
  };
}

export function validateUpdatePlanBody(body: unknown) {
  const parsed = updatePlanSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid plan update payload.');
  }
  return parsed.data;
}

export function validateListPlansQuery(query: unknown): {
  isActive?: boolean | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listPlansQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  return {
    isActive:
      parsed.data.isActive === undefined ? undefined : parsed.data.isActive === 'true',
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateListSubscriptionsQuery(query: unknown): {
  status?: SubscriptionStatus | undefined;
  planId?: string | undefined;
  businessId?: string | undefined;
  search?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listSubscriptionsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  const range = parseOptionalDateRange(parsed.data.from, parsed.data.to);
  return {
    status: parsed.data.status,
    planId:
      parsed.data.planId && parsed.data.planId.length > 0
        ? validateUuid(parsed.data.planId, 'planId')
        : undefined,
    businessId:
      parsed.data.businessId && parsed.data.businessId.length > 0
        ? validateUuid(parsed.data.businessId, 'businessId')
        : undefined,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    from: range.from,
    to: range.to,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateCreateSubscriptionBody(body: unknown): {
  businessId: string;
  planId: string;
  billingInterval: BillingInterval;
  trialDays: number;
  reason: string;
} {
  const parsed = createSubscriptionSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid subscription payload.');
  }
  return {
    businessId: validateUuid(parsed.data.businessId, 'businessId'),
    planId: validateUuid(parsed.data.planId, 'planId'),
    billingInterval: parsed.data.billingInterval,
    trialDays: parsed.data.trialDays,
    reason: parsed.data.reason,
  };
}

export function validateChangePlanBody(body: unknown): {
  planId: string;
  billingInterval: BillingInterval;
  reason: string;
} {
  const parsed = changePlanSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid change-plan payload.');
  }
  return {
    planId: validateUuid(parsed.data.planId, 'planId'),
    billingInterval: parsed.data.billingInterval,
    reason: parsed.data.reason,
  };
}

export function validateExtendSubscriptionBody(body: unknown): {
  extendDays: number;
  reason: string;
} {
  const parsed = extendSubscriptionSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid extend payload.');
  }
  return parsed.data;
}

export function validateListPaymentsQuery(query: unknown): {
  businessId?: string | undefined;
  status?: BillingPaymentStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listPaymentsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  const range = parseOptionalDateRange(parsed.data.from, parsed.data.to);
  return {
    businessId:
      parsed.data.businessId && parsed.data.businessId.length > 0
        ? validateUuid(parsed.data.businessId, 'businessId')
        : undefined,
    status: parsed.data.status,
    from: range.from,
    to: range.to,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateListInvoicesQuery(query: unknown): {
  businessId?: string | undefined;
  status?: BillingInvoiceStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listInvoicesQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  const range = parseOptionalDateRange(parsed.data.from, parsed.data.to);
  return {
    businessId:
      parsed.data.businessId && parsed.data.businessId.length > 0
        ? validateUuid(parsed.data.businessId, 'businessId')
        : undefined,
    status: parsed.data.status,
    from: range.from,
    to: range.to,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

