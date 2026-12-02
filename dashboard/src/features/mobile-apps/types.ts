// Mirrors the staff mobile-app contract in backend/src/modules/mobile-apps.

export const MOBILE_APP_STATUSES = ['active', 'disabled'] as const;
export type MobileAppStatus = (typeof MOBILE_APP_STATUSES)[number];

export interface MobileAppConfig {
  allowAnonymousUsers: boolean;
  requireDeviceIntegrity: boolean;
}

export interface MobileApp {
  id: string;
  businessId: string;
  assistantId: string;
  publicAppId: string;
  name: string;
  androidPackageName: string;
  status: MobileAppStatus;
  config: MobileAppConfig;
  activeDeviceCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Body of `POST /businesses/:businessId/mobile-apps`. The business comes from the URL. */
export interface CreateMobileAppPayload {
  name: string;
  androidPackageName: string;
  assistantId: string;
  config: MobileAppConfig;
}

/** Body of `PATCH /businesses/:businessId/mobile-apps/:id`. Package name is not editable. */
export interface UpdateMobileAppPayload {
  name?: string;
  assistantId?: string;
  config?: Partial<MobileAppConfig>;
}

export interface MobileAppFormValues {
  name: string;
  androidPackageName: string;
  assistantId: string;
  config: MobileAppConfig;
}

export interface MobileAppFormErrors {
  name?: string;
  androidPackageName?: string;
  assistantId?: string;
}
