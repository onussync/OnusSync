import { ApiClientError, apiRequest } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types.ts';
import {
  WIDGET_INSTALLATION_STATUSES,
  WIDGET_TEMPLATES,
  type CreateWidgetInstallationPayload,
  type WidgetInstallation,
  type WidgetInstallationStatus,
  type WidgetTemplate,
} from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidResponse(): never {
  throw new ApiClientError({
    status: 502,
    code: 'INVALID_WIDGET_INSTALLATION_RESPONSE',
    message: 'Widget installation response could not be verified.',
  });
}

function installationsPath(businessId: string): string {
  return `/businesses/${encodeURIComponent(businessId)}/widget-installations`;
}

/** Runtime check of one serialized installation; it must belong to `businessId`. */
export function parseWidgetInstallation(value: unknown, businessId: string): WidgetInstallation {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' || value.id.length === 0 ||
    value.businessId !== businessId ||
    typeof value.assistantId !== 'string' ||
    typeof value.name !== 'string' ||
    !Array.isArray(value.allowedOrigins) ||
    !value.allowedOrigins.every((origin) => typeof origin === 'string') ||
    !WIDGET_TEMPLATES.includes(value.template as WidgetTemplate) ||
    !WIDGET_INSTALLATION_STATUSES.includes(value.status as WidgetInstallationStatus)
  ) {
    return invalidResponse();
  }

  return {
    id: value.id,
    businessId,
    assistantId: value.assistantId,
    name: value.name,
    allowedOrigins: value.allowedOrigins as string[],
    template: value.template as WidgetTemplate,
    status: value.status as WidgetInstallationStatus,
  };
}

export async function listWidgetInstallations(businessId: string, signal?: AbortSignal): Promise<WidgetInstallation[]> {
  const response = await apiRequest<unknown>(installationsPath(businessId), { signal });

  if (!isRecord(response) || response.businessId !== businessId || !Array.isArray(response.installations)) {
    return invalidResponse();
  }

  return response.installations.map((entry) => parseWidgetInstallation(entry, businessId));
}

/**
 * Create an installation for the membership's business. The business ID is taken from the
 * authenticated tenant membership, never from form input; the backend re-checks ownership.
 */
export async function createWidgetInstallation(
  membership: UserMembershipSummary,
  payload: CreateWidgetInstallationPayload,
): Promise<WidgetInstallation> {
  if (!membership.businessId || membership.role !== 'owner') {
    throw new ApiClientError({
      status: 403,
      code: 'INSUFFICIENT_PERMISSIONS',
      message: 'Only business owners can create widget installations.',
    });
  }

  const response = await apiRequest<unknown>(installationsPath(membership.businessId), {
    method: 'POST',
    body: payload,
  });

  if (!isRecord(response) || response.businessId !== membership.businessId) {
    return invalidResponse();
  }

  const installation = parseWidgetInstallation(response.installation, membership.businessId);

  if (installation.assistantId !== payload.assistantId || installation.name !== payload.name) {
    return invalidResponse();
  }

  return installation;
}
