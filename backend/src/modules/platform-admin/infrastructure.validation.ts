import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';
import type { InfrastructureServiceName } from './infrastructure.types.js';

const SERVICE_NAMES: readonly InfrastructureServiceName[] = [
  'backend',
  'postgres',
  'redis',
  'ai_backend',
  'gemini',
  'qdrant',
  'widget_hosting',
  'super_admin',
];

const refreshQuerySchema = z.object({
  refresh: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((value) => value === 'true' || value === '1'),
});

const serviceNameSchema = z.enum(SERVICE_NAMES as [InfrastructureServiceName, ...InfrastructureServiceName[]]);

export function validateInfrastructureRefreshQuery(query: unknown): { refresh: boolean } {
  const parsed = refreshQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new HttpError(400, 'INVALID_QUERY', 'Invalid infrastructure query parameters.');
  }
  return parsed.data;
}

export function validateServiceNameParam(serviceName: unknown): InfrastructureServiceName {
  const parsed = serviceNameSchema.safeParse(serviceName);
  if (!parsed.success) {
    throw new HttpError(400, 'INVALID_SERVICE_NAME', 'Unknown or invalid infrastructure service name.');
  }
  return parsed.data;
}

