import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';

const emailSchema = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
const displayNameSchema = z.string().trim().min(1).max(120).refine((value) => /\S/.test(value));
const passwordSchema = z.string().min(12).max(256);

const createBusinessSchema = z.object({
  businessName: z.string().trim().min(1).max(160).refine((value) => /\S/.test(value)),
  ownerName: displayNameSchema,
  ownerEmail: emailSchema,
}).strict();

const inviteStaffSchema = z.object({
  displayName: displayNameSchema,
  email: emailSchema,
  role: z.literal('operator'),
}).strict();

const acceptInvitationSchema = z.object({
  token: z.string().min(32).max(128),
  password: passwordSchema,
}).strict();

const reasonSchema = z.object({
  reason: z.string().trim().min(1).max(500).refine((value) => /\S/.test(value)),
}).strict();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', result.error.issues[0]?.message ?? 'Invalid request.');
  }
  return result.data;
}

export function validateCreateBusinessInput(value: unknown) {
  return parse(createBusinessSchema, value);
}

export function validateInviteStaffInput(value: unknown) {
  return parse(inviteStaffSchema, value);
}

export function validateAcceptInvitationInput(value: unknown) {
  return parse(acceptInvitationSchema, value);
}

export function validateAccountReason(value: unknown) {
  return parse(reasonSchema, value);
}
