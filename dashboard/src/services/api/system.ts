import type {
  AiHealthStatus,
  ApiHealthStatus,
  DatabaseReadinessStatus,
  PublicBranding,
} from '../../types/api';
import { parsePublicBranding } from '../../config/branding.ts';
import { ApiClientError, apiRequest } from './client.ts';

/** Fetches server branding; a malformed body is rejected so callers keep bundled branding. */
export async function getBranding(signal?: AbortSignal): Promise<PublicBranding> {
  const branding = parsePublicBranding(await apiRequest<unknown>('/branding', { signal }));
  if (!branding) {
    throw new ApiClientError({
      status: 502,
      code: 'INVALID_BRANDING_RESPONSE',
      message: 'The server returned invalid branding data.',
    });
  }
  return branding;
}

export function getApiHealth(signal?: AbortSignal): Promise<ApiHealthStatus> {
  return apiRequest<ApiHealthStatus>('/health', { signal });
}

export function getReadinessHealth(signal?: AbortSignal): Promise<DatabaseReadinessStatus> {
  return apiRequest<DatabaseReadinessStatus>('/health/ready', { signal });
}

export function getAiHealth(signal?: AbortSignal): Promise<AiHealthStatus> {
  return apiRequest<AiHealthStatus>('/ai/health', { signal });
}

