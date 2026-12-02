// Staff mobile app registration contract (Mobile 04). Storage is mobile_apps (migration 0038);
// audit rows go to mobile_app_audit_events (0040).

export const MOBILE_APP_STATUSES = ['active', 'disabled'] as const;
export type MobileAppStatus = (typeof MOBILE_APP_STATUSES)[number];

export const MOBILE_UI_MODES = ['prebuilt', 'customizable', 'headless'] as const;
export type MobileAppUiMode = (typeof MOBILE_UI_MODES)[number];

export const MOBILE_UI_THEMES = ['light', 'dark'] as const;
export type MobileAppUiTheme = (typeof MOBILE_UI_THEMES)[number];

export const MOBILE_UI_LANGUAGES = ['en', 'ta'] as const;
export type MobileAppUiLanguage = (typeof MOBILE_UI_LANGUAGES)[number];

export interface MobileAppUiComposerConfig {
  placeholder?: string;
  borderRadius?: number;
}

export interface MobileAppUiConfig {
  mode?: MobileAppUiMode;
  theme?: MobileAppUiTheme;
  primaryColor?: string;
  secondaryColor?: string;
  logoUrl?: string | null;
  headerTitle?: string;
  welcomeMessage?: string;
  language?: MobileAppUiLanguage;
  showHandoff?: boolean;
  suggestedQuestions?: string[];
  composer?: MobileAppUiComposerConfig;
}

export interface ResolvedMobileAppUiConfig {
  mode: MobileAppUiMode;
  theme: MobileAppUiTheme;
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string | null;
  headerTitle: string;
  welcomeMessage: string;
  language: MobileAppUiLanguage;
  showHandoff: boolean;
  suggestedQuestions: string[];
  composer: {
    placeholder: string;
    borderRadius: number;
  };
}

export const DEFAULT_MOBILE_APP_UI_CONFIG: ResolvedMobileAppUiConfig = {
  mode: 'prebuilt',
  theme: 'light',
  primaryColor: '#1A56DB',
  secondaryColor: '#0F766E',
  logoUrl: null,
  headerTitle: 'Support Chat',
  welcomeMessage: '',
  language: 'en',
  showHandoff: true,
  suggestedQuestions: [],
  composer: {
    placeholder: 'Ask a question…',
    borderRadius: 12,
  },
};

/**
 * The only keys staff may store in mobile_apps.config. The config is non-secret: it is read by
 * the server when the Android SDK starts a session, never trusted from the device.
 */
export interface MobileAppConfig {
  /** When false, SDK sessions must identify the end user with an externalUserId. */
  allowAnonymousUsers: boolean;
  /** When true, devices must pass a device integrity check before a session is issued. */
  requireDeviceIntegrity: boolean;
  /** Optional tenant-level Mobile Chat UI overrides. */
  ui?: MobileAppUiConfig;
}

export const DEFAULT_MOBILE_APP_CONFIG: MobileAppConfig = {
  allowAnonymousUsers: true,
  requireDeviceIntegrity: false,
};

export interface MobileApp {
  id: string;
  businessId: string;
  assistantId: string;
  publicAppId: string;
  name: string;
  androidPackageName: string;
  status: MobileAppStatus;
  config: MobileAppConfig;
  /** Active (non-revoked) registered devices; exact count from mobile_devices. */
  activeDeviceCount: number;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMobileAppInput {
  name: string;
  androidPackageName: string;
  assistantId: string;
  config: MobileAppConfig;
}

/** Partial update; androidPackageName is fixed at registration. */
export interface UpdateMobileAppInput {
  name?: string;
  assistantId?: string;
  config?: Partial<MobileAppConfig>;
}

export type MobileAppAuditAction =
  | 'mobile_app.created'
  | 'mobile_app.updated'
  | 'mobile_app.enabled'
  | 'mobile_app.disabled';

/** Who made a change, for the audit row. */
export interface MobileAppActor {
  userId: string;
  requestId: string | null;
}
