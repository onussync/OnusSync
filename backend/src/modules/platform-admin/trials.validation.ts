import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import type { BillingInterval } from './billing.types.js';
import { isValidTrialDuration, isValidTrialExtension, TRIAL_MAX_DAYS, TRIAL_MAX_EXTENSION_DAYS, type TrialStatus } from './trials.domain.js';

const reasonSchema = z
  .string()
  .trim()
  .min(1, 'Audit reason is required.')
  .max(500, 'Audit reason must be at most 500 characters.');

const durationSchema = z
  .number()
  .refine(isValidTrialDuration, `Trial duration must be a whole number of days from 1 to ${TRIAL_MAX_DAYS}.`);

function parse<T>(schema: z.ZodType<T>, body: unknown, fallback: string): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? fallback);
  }
  return parsed.data;
}

const updateSettingsSchema = z
  .object({
    autoTrialEnabled: z.boolean().optional(),
    autoTrialDurationDays: durationSchema.optional(),
    autoTrialPlanId: z.string().trim().min(1).nullable().optional(),
    reason: reasonSchema,
  })
  .strict();

export function validateUpdateTrialSettingsBody(body: unknown): {
  autoTrialEnabled?: boolean | undefined;
  autoTrialDurationDays?: number | undefined;
  autoTrialPlanId?: string | null | undefined;
  reason: string;
} {
  const data = parse(updateSettingsSchema, body, 'Invalid trial settings payload.');
  if (
    data.autoTrialEnabled === undefined &&
    data.autoTrialDurationDays === undefined &&
    data.autoTrialPlanId === undefined
  ) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'At least one trial setting is required.');
  }
  return {
    autoTrialEnabled: data.autoTrialEnabled,
    autoTrialDurationDays: data.autoTrialDurationDays,
    autoTrialPlanId:
      data.autoTrialPlanId === undefined || data.autoTrialPlanId === null
        ? data.autoTrialPlanId
        : validateUuid(data.autoTrialPlanId, 'autoTrialPlanId'),
    reason: data.reason,
  };
}

const assignSchema = z
  .object({
    businessId: z.string().trim(),
    planId: z.string().trim(),
    durationDays: durationSchema,
    billingInterval: z.enum(['monthly', 'yearly']).default('monthly'),
    reason: reasonSchema,
  })
  .strict();

export function validateAssignTrialBody(body: unknown): {
  businessId: string;
  planId: string;
  durationDays: number;
  billingInterval: BillingInterval;
  reason: string;
} {
  const data = parse(assignSchema, body, 'Invalid trial assignment payload.');
  return {
    businessId: validateUuid(data.businessId, 'businessId'),
    planId: validateUuid(data.planId, 'planId'),
    durationDays: data.durationDays,
    billingInterval: data.billingInterval,
    reason: data.reason,
  };
}

const extendSchema = z
  .object({
    extendDays: z
      .number()
      .refine(isValidTrialExtension, `A trial extension must be a whole number of days from 1 to ${TRIAL_MAX_EXTENSION_DAYS}.`),
    reason: reasonSchema,
  })
  .strict();

export function validateExtendTrialBody(body: unknown): { extendDays: number; reason: string } {
  return parse(extendSchema, body, 'Invalid trial extension payload.');
}

const listSchema = z.object({
  status: z.enum(['active', 'expired', 'converted', 'ended', 'no_subscription']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export function validateListTrialsQuery(query: unknown): {
  status?: TrialStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const data = parse(listSchema, query, 'Invalid query parameters.');
  return { status: data.status, search: data.search ? data.search : undefined, limit: data.limit, offset: data.offset };
}
