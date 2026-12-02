import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import type { BusinessRole, TenantStatus } from '../../types/express.js';
import type {
  PlatformAiProvider,
  PlatformAssistantPublicAccessStatus,
  PlatformAssistantPublishState,
  PlatformKnowledgeBaseHealthStatus,
  PlatformKnowledgeDocumentStatus,
  PlatformKnowledgeDocumentVisibility,
  PlatformUserAdminStatus,
  PlatformWidgetHealthStatus,
  PlatformWidgetStatus,
} from './platform-admin.types.js';

const listTenantsQuerySchema = z.object({
  status: z.enum(['active', 'suspended']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listUsersQuerySchema = z.object({
  platformAdminStatus: z.enum(['active', 'revoked', 'none']).optional(),
  businessId: z.string().trim().optional(),
  businessRole: z.enum(['owner', 'operator', 'staff']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listAssistantsQuerySchema = z.object({
  businessId: z.string().trim().optional(),
  publishState: z.enum(['published', 'draft_only']).optional(),
  publicAccessStatus: z.enum(['active', 'disabled', 'none']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listKnowledgeBasesQuerySchema = z.object({
  status: z.enum(['active', 'suspended']).optional(),
  healthStatus: z.enum(['healthy', 'degraded', 'empty', 'suspended']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listKnowledgeBaseDocumentsQuerySchema = z.object({
  documentStatus: z.enum(['uploaded', 'processing', 'ready', 'failed']).optional(),
  visibility: z.enum(['public', 'staff_only']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const listWidgetsQuerySchema = z.object({
  businessId: z.string().trim().optional(),
  status: z.enum(['active', 'disabled']).optional(),
  healthStatus: z.enum(['healthy', 'disabled', 'misconfigured', 'suspended']).optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_AI_USAGE_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

const aiUsageBaseQuerySchema = z.object({
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  businessId: z.string().trim().optional(),
  provider: z.enum(['gemini', 'mock', 'unrecorded']).optional(),
  model: z.string().trim().max(100).optional(),
});

const aiUsageTenantsQuerySchema = aiUsageBaseQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  sortBy: z
    .enum(['totalTokens', 'totalResponses', 'toolFailures', 'businessName'])
    .default('totalTokens'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const aiUsageModelsQuerySchema = aiUsageBaseQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

function createRequiredReasonSchema(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(500, `${label} must be at most 500 characters.`)
    .refine((value) => /\S/.test(value), `${label} must not be blank.`);
}

function createOptionalReasonSchema(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} must not be empty.`)
    .max(500, `${label} must be at most 500 characters.`)
    .optional();
}

const suspendTenantBodySchema = z.object({
  reason: createRequiredReasonSchema('Suspension reason'),
});

const activateTenantBodySchema = z
  .object({
    reason: createOptionalReasonSchema('Activation reason'),
  })
  .optional()
  .default({});

const grantPlatformAdminBodySchema = z
  .object({
    reason: createOptionalReasonSchema('Reason'),
  })
  .optional()
  .default({});

const requiredReasonBodySchema = z.object({
  reason: createRequiredReasonSchema('Reason'),
});

const addUserMembershipBodySchema = z.object({
  businessId: z.string().trim(),
  role: z.enum(['owner', 'operator']),
  reason: createOptionalReasonSchema('Reason'),
});

const updateUserMembershipBodySchema = z.object({
  role: z.enum(['owner', 'operator']),
  reason: createRequiredReasonSchema('Reason'),
});

const listAuditLogsQuerySchema = z.object({
  targetId: z.string().trim().optional(),
  action: z.string().trim().min(1).max(100).optional(),
  actor: z.string().trim().max(200).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export function validateListTenantsQuery(query: unknown): {
  status?: TenantStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listTenantsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  return {
    status: parsed.data.status,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateSuspendTenantBody(body: unknown): { reason: string } {
  const parsed = suspendTenantBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return { reason: parsed.data.reason };
}

export function validateActivateTenantBody(body: unknown): { reason: string | null } {
  const parsed = activateTenantBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return { reason: parsed.data.reason ?? null };
}

function parseAuditDateBoundary(raw: string | undefined, boundary: 'from' | 'to'): Date | undefined {
  if (!raw || raw.length === 0) {
    return undefined;
  }
  if (DATE_ONLY_PATTERN.test(raw)) {
    const parsed = new Date(`${raw}T${boundary === 'from' ? '00:00:00.000' : '23:59:59.999'}Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${boundary} must be a valid ISO date or timestamp.`);
  }
  return parsed;
}

export function validateListAuditLogsQuery(query: unknown): {
  targetId?: string | undefined;
  action?: string | undefined;
  actor?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listAuditLogsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  const targetId = parsed.data.targetId && parsed.data.targetId.length > 0
    ? validateUuid(parsed.data.targetId, 'targetId')
    : undefined;
  const from = parseAuditDateBoundary(parsed.data.from, 'from');
  const to = parseAuditDateBoundary(parsed.data.to, 'to');
  if (from && to && from.getTime() > to.getTime()) {
    throw new HttpError(400, 'VALIDATION_ERROR', '"from" date must be on or before "to" date.');
  }

  return {
    targetId,
    action: parsed.data.action,
    actor: parsed.data.actor && parsed.data.actor.length > 0 ? parsed.data.actor : undefined,
    from,
    to,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateListUsersQuery(query: unknown): {
  platformAdminStatus?: PlatformUserAdminStatus | undefined;
  businessId?: string | undefined;
  businessRole?: 'owner' | 'operator' | 'staff' | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listUsersQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  const businessId = parsed.data.businessId && parsed.data.businessId.length > 0
    ? validateUuid(parsed.data.businessId, 'businessId')
    : undefined;

  return {
    platformAdminStatus: parsed.data.platformAdminStatus,
    businessId,
    businessRole: parsed.data.businessRole,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateGrantPlatformAdminBody(body: unknown): { reason: string | null } {
  const parsed = grantPlatformAdminBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return { reason: parsed.data.reason ?? null };
}

export function validateRequiredReasonBody(body: unknown): { reason: string } {
  const parsed = requiredReasonBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return { reason: parsed.data.reason };
}

export function validateAddUserMembershipBody(body: unknown): {
  businessId: string;
  role: BusinessRole;
  reason: string | null;
} {
  const parsed = addUserMembershipBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return {
    businessId: validateUuid(parsed.data.businessId, 'businessId'),
    role: parsed.data.role,
    reason: parsed.data.reason ?? null,
  };
}

export function validateUpdateUserMembershipBody(body: unknown): {
  role: BusinessRole;
  reason: string;
} {
  const parsed = updateUserMembershipBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return {
    role: parsed.data.role,
    reason: parsed.data.reason,
  };
}

export function validateListAssistantsQuery(query: unknown): {
  businessId?: string | undefined;
  publishState?: PlatformAssistantPublishState | undefined;
  publicAccessStatus?: PlatformAssistantPublicAccessStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listAssistantsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  const businessId =
    parsed.data.businessId && parsed.data.businessId.length > 0
      ? validateUuid(parsed.data.businessId, 'businessId')
      : undefined;

  return {
    businessId,
    publishState: parsed.data.publishState,
    publicAccessStatus: parsed.data.publicAccessStatus,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateOptionalReasonBody(body: unknown): { reason: string | null } {
  const parsed = grantPlatformAdminBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request body.');
  }

  return { reason: parsed.data.reason ?? null };
}

export function validateListKnowledgeBasesQuery(query: unknown): {
  status?: TenantStatus | undefined;
  healthStatus?: PlatformKnowledgeBaseHealthStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listKnowledgeBasesQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  return {
    status: parsed.data.status,
    healthStatus: parsed.data.healthStatus,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateListKnowledgeBaseDocumentsQuery(query: unknown): {
  documentStatus?: PlatformKnowledgeDocumentStatus | undefined;
  visibility?: PlatformKnowledgeDocumentVisibility | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listKnowledgeBaseDocumentsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  return {
    documentStatus: parsed.data.documentStatus,
    visibility: parsed.data.visibility,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateListWidgetsQuery(query: unknown): {
  businessId?: string | undefined;
  status?: PlatformWidgetStatus | undefined;
  healthStatus?: PlatformWidgetHealthStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
} {
  const parsed = listWidgetsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }

  const businessId =
    parsed.data.businessId && parsed.data.businessId.length > 0
      ? validateUuid(parsed.data.businessId, 'businessId')
      : undefined;

  return {
    businessId,
    status: parsed.data.status,
    healthStatus: parsed.data.healthStatus,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

function parseBoundaryDate(value: string, boundary: 'start' | 'end'): Date {
  const iso = DATE_ONLY_PATTERN.test(value)
    ? `${value}T${boundary === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`
    : value;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      `Invalid ${boundary === 'start' ? 'from' : 'to'} date parameter.`,
    );
  }
  return parsed;
}

function normalizeAiUsageScope(raw: {
  from?: string | undefined;
  to?: string | undefined;
  businessId?: string | undefined;
  provider?: PlatformAiProvider | undefined;
  model?: string | undefined;
}) {
  const to = raw.to && raw.to.length > 0 ? parseBoundaryDate(raw.to, 'end') : new Date();
  const from =
    raw.from && raw.from.length > 0
      ? parseBoundaryDate(raw.from, 'start')
      : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);

  if (from > to) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'from date must not be after to date.');
  }
  if (to.getTime() - from.getTime() > MAX_AI_USAGE_RANGE_MS) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Date range must not exceed 366 days.');
  }

  const businessId =
    raw.businessId && raw.businessId.length > 0
      ? validateUuid(raw.businessId, 'businessId')
      : undefined;

  return {
    from,
    to,
    businessId,
    provider: raw.provider,
    model: raw.model && raw.model.length > 0 ? raw.model : undefined,
  };
}

export function validateAiUsageScopeQuery(query: unknown) {
  const parsed = aiUsageBaseQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  return normalizeAiUsageScope(parsed.data);
}

export function validateAiUsageTenantsQuery(query: unknown) {
  const parsed = aiUsageTenantsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  const scope = normalizeAiUsageScope(parsed.data);
  return {
    ...scope,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    sortBy: parsed.data.sortBy,
    sortOrder: parsed.data.sortOrder,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}

export function validateAiUsageModelsQuery(query: unknown) {
  const parsed = aiUsageModelsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid query parameters.');
  }
  const scope = normalizeAiUsageScope(parsed.data);
  return {
    ...scope,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
  };
}
