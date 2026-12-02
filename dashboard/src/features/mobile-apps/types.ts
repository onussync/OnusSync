// Mirrors the staff mobile-app contract in backend/src/modules/mobile-apps.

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

export interface MobileAppConfig {
  allowAnonymousUsers: boolean;
  requireDeviceIntegrity: boolean;
  ui?: MobileAppUiConfig;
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

export interface MobileAppUiFormValues {
  mode: MobileAppUiMode;
  theme: MobileAppUiTheme;
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string;
  headerTitle: string;
  welcomeMessage: string;
  language: MobileAppUiLanguage;
  showHandoff: boolean;
  suggestedQuestionsText: string;
  composerPlaceholder: string;
  composerBorderRadius: string;
}

export interface MobileAppFormValues {
  name: string;
  androidPackageName: string;
  assistantId: string;
  config: {
    allowAnonymousUsers: boolean;
    requireDeviceIntegrity: boolean;
    ui: MobileAppUiFormValues;
  };
}

export interface MobileAppFormErrors {
  name?: string;
  androidPackageName?: string;
  assistantId?: string;
  primaryColor?: string;
  secondaryColor?: string;
  logoUrl?: string;
  headerTitle?: string;
  welcomeMessage?: string;
  suggestedQuestions?: string;
  composerPlaceholder?: string;
  composerBorderRadius?: string;
}
