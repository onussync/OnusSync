import { ApiClientError, apiRequest } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types.ts';
import {
  MOBILE_APP_STATUSES,
  type CreateMobileAppPayload,
  type MobileApp,
  type MobileAppStatus,
  type UpdateMobileAppPayload,
} from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidResponse(): never {
  throw new ApiClientError({
    status: 502,
    code: 'INVALID_MOBILE_APP_RESPONSE',
    message: 'Mobile app response could not be verified.',
  });
}

function ownerOnly(membership: UserMembershipSummary): string {
  if (!membership.businessId || membership.role !== 'owner') {
    throw new ApiClientError({
      status: 403,
      code: 'INSUFFICIENT_PERMISSIONS',
      message: 'Only business owners can change mobile apps.',
    });
  }
  return membership.businessId;
}

function appsPath(businessId: string, appId?: string): string {
  const base = `/businesses/${encodeURIComponent(businessId)}/mobile-apps`;
  return appId ? `${base}/${encodeURIComponent(appId)}` : base;
}

/** Runtime check of one serialized app; it must belong to `businessId`. */
export function parseMobileApp(value: unknown, businessId: string): MobileApp {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' || value.id.length === 0 ||
    value.businessId !== businessId ||
    typeof value.assistantId !== 'string' ||
    typeof value.publicAppId !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.androidPackageName !== 'string' ||
    !MOBILE_APP_STATUSES.includes(value.status as MobileAppStatus) ||
    !isRecord(value.config) ||
    typeof value.config.allowAnonymousUsers !== 'boolean' ||
    typeof value.config.requireDeviceIntegrity !== 'boolean' ||
    typeof value.activeDeviceCount !== 'number' || !Number.isInteger(value.activeDeviceCount) || value.activeDeviceCount < 0 ||
    typeof value.createdAt !== 'string' ||
    typeof value.updatedAt !== 'string'
  ) {
    return invalidResponse();
  }

  return {
    id: value.id,
    businessId,
    assistantId: value.assistantId,
    publicAppId: value.publicAppId,
    name: value.name,
    androidPackageName: value.androidPackageName,
    status: value.status as MobileAppStatus,
    config: {
      allowAnonymousUsers: value.config.allowAnonymousUsers,
      requireDeviceIntegrity: value.config.requireDeviceIntegrity,
    },
    activeDeviceCount: value.activeDeviceCount,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function parseSingle(response: unknown, businessId: string, appId?: string): MobileApp {
  if (!isRecord(response) || response.businessId !== businessId) return invalidResponse();
  const app = parseMobileApp(response.mobileApp, businessId);
  if (appId !== undefined && app.id !== appId) return invalidResponse();
  return app;
}

export async function listMobileApps(businessId: string, signal?: AbortSignal): Promise<MobileApp[]> {
  const response = await apiRequest<unknown>(appsPath(businessId), { signal });

  if (!isRecord(response) || response.businessId !== businessId || !Array.isArray(response.mobileApps)) {
    return invalidResponse();
  }

  return response.mobileApps.map((entry) => parseMobileApp(entry, businessId));
}

/**
 * Register an app for the membership's business. The business ID comes from the authenticated
 * membership, never from form input; the backend re-checks ownership and role.
 */
export async function createMobileApp(
  membership: UserMembershipSummary,
  payload: CreateMobileAppPayload,
): Promise<MobileApp> {
  const businessId = ownerOnly(membership);
  const response = await apiRequest<unknown>(appsPath(businessId), { method: 'POST', body: payload });
  const app = parseSingle(response, businessId);

  if (app.androidPackageName !== payload.androidPackageName || app.name !== payload.name) {
    return invalidResponse();
  }

  return app;
}

export async function updateMobileApp(
  membership: UserMembershipSummary,
  appId: string,
  payload: UpdateMobileAppPayload,
): Promise<MobileApp> {
  const businessId = ownerOnly(membership);
  const response = await apiRequest<unknown>(appsPath(businessId, appId), { method: 'PATCH', body: payload });
  return parseSingle(response, businessId, appId);
}

export async function setMobileAppStatus(
  membership: UserMembershipSummary,
  appId: string,
  status: MobileAppStatus,
): Promise<MobileApp> {
  const businessId = ownerOnly(membership);
  const response = await apiRequest<unknown>(`${appsPath(businessId, appId)}/status`, {
    method: 'PUT',
    body: { status },
  });
  const app = parseSingle(response, businessId, appId);

  if (app.status !== status) return invalidResponse();
  return app;
}
