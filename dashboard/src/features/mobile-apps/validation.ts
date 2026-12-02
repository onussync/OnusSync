import type {
  CreateMobileAppPayload,
  MobileApp,
  MobileAppFormErrors,
  MobileAppFormValues,
  MobileAppUiConfig,
  MobileAppUiFormValues,
  UpdateMobileAppPayload,
} from './types.ts';

// Limits mirror backend/src/modules/mobile-apps/mobile-apps.validation.ts and migration 0038.
// The backend stays authoritative; these checks only give owners clear messages early.
export const MAX_MOBILE_APP_NAME_LENGTH = 120;
export const MAX_ANDROID_PACKAGE_NAME_LENGTH = 255;
export const ANDROID_PACKAGE_EXAMPLE = 'com.example.shop';
const ANDROID_PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export function defaultUiFormValues(): MobileAppUiFormValues {
  return {
    mode: 'prebuilt',
    theme: 'light',
    primaryColor: '#1A56DB',
    secondaryColor: '#0F766E',
    logoUrl: '',
    headerTitle: 'Support Chat',
    welcomeMessage: '',
    language: 'en',
    showHandoff: true,
    suggestedQuestionsText: '',
    composerPlaceholder: 'Ask a question…',
    composerBorderRadius: '12',
  };
}

export function emptyMobileAppForm(): MobileAppFormValues {
  return {
    name: '',
    androidPackageName: '',
    assistantId: '',
    config: {
      allowAnonymousUsers: true,
      requireDeviceIntegrity: false,
      ui: defaultUiFormValues(),
    },
  };
}

export function formFromMobileApp(app: MobileApp): MobileAppFormValues {
  const defaults = defaultUiFormValues();
  const ui = app.config.ui;
  return {
    name: app.name,
    androidPackageName: app.androidPackageName,
    assistantId: app.assistantId,
    config: {
      allowAnonymousUsers: app.config.allowAnonymousUsers,
      requireDeviceIntegrity: app.config.requireDeviceIntegrity,
      ui: {
        mode: ui?.mode ?? defaults.mode,
        theme: ui?.theme ?? defaults.theme,
        primaryColor: ui?.primaryColor ?? defaults.primaryColor,
        secondaryColor: ui?.secondaryColor ?? defaults.secondaryColor,
        logoUrl: ui?.logoUrl ?? '',
        headerTitle: ui?.headerTitle ?? defaults.headerTitle,
        welcomeMessage: ui?.welcomeMessage ?? '',
        language: ui?.language ?? defaults.language,
        showHandoff: ui?.showHandoff ?? defaults.showHandoff,
        suggestedQuestionsText: (ui?.suggestedQuestions ?? []).join('\n'),
        composerPlaceholder: ui?.composer?.placeholder ?? defaults.composerPlaceholder,
        composerBorderRadius: String(ui?.composer?.borderRadius ?? defaults.composerBorderRadius),
      },
    },
  };
}

/** Returns an error message, or null when the package name is a valid Android application ID. */
export function checkAndroidPackageName(raw: string): string | null {
  const value = raw.trim();

  if (value.length === 0) return 'Enter the Android package name.';
  if (value.length > MAX_ANDROID_PACKAGE_NAME_LENGTH) {
    return `Package names can be at most ${MAX_ANDROID_PACKAGE_NAME_LENGTH} characters.`;
  }
  if (!value.includes('.')) return `Use at least two parts separated by dots, for example ${ANDROID_PACKAGE_EXAMPLE}.`;
  if (!ANDROID_PACKAGE_NAME_PATTERN.test(value)) {
    return 'Each part must start with a letter and use only letters, digits, or underscores.';
  }
  return null;
}

function checkName(raw: string): string | null {
  const name = raw.trim();
  if (name.length === 0) return 'Enter an app name.';
  if (name.length > MAX_MOBILE_APP_NAME_LENGTH) return `App name can be at most ${MAX_MOBILE_APP_NAME_LENGTH} characters.`;
  return null;
}

function collect(errors: MobileAppFormErrors): MobileAppFormErrors {
  return Object.fromEntries(Object.entries(errors).filter(([, value]) => Boolean(value))) as MobileAppFormErrors;
}

function validateUiForm(ui: MobileAppUiFormValues): { errors: MobileAppFormErrors; parsed: MobileAppUiConfig | null } {
  const radius = Number(ui.composerBorderRadius.trim());
  const questions = ui.suggestedQuestionsText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  let logoError: string | undefined;
  const trimmedLogo = ui.logoUrl.trim();
  if (trimmedLogo) {
    if (trimmedLogo.length > 500) {
      logoError = 'Logo URL must be at most 500 characters.';
    } else {
      try {
        const url = new URL(trimmedLogo);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') {
          logoError = 'Logo URL must use https or http.';
        }
      } catch {
        logoError = 'Enter a valid http or https URL.';
      }
    }
  }

  const errors = collect({
    primaryColor: HEX_COLOR_PATTERN.test(ui.primaryColor.trim()) ? undefined : 'Use a 6-digit hex color (e.g. #1A56DB).',
    secondaryColor: HEX_COLOR_PATTERN.test(ui.secondaryColor.trim()) ? undefined : 'Use a 6-digit hex color (e.g. #0F766E).',
    logoUrl: logoError,
    headerTitle: ui.headerTitle.trim().length >= 1 && ui.headerTitle.trim().length <= 80 ? undefined : 'Header title must be 1–80 characters.',
    welcomeMessage: ui.welcomeMessage.trim().length <= 500 ? undefined : 'Welcome message must be at most 500 characters.',
    suggestedQuestions:
      questions.length > 6
        ? 'Enter at most 6 suggested questions.'
        : questions.some((q) => q.length > 120)
          ? 'Each suggested question must be at most 120 characters.'
          : undefined,
    composerPlaceholder: ui.composerPlaceholder.trim().length <= 120 ? undefined : 'Placeholder must be at most 120 characters.',
    composerBorderRadius:
      Number.isInteger(radius) && radius >= 0 && radius <= 32 ? undefined : 'Border radius must be an integer between 0 and 32.',
  });

  if (Object.keys(errors).length > 0) return { errors, parsed: null };

  return {
    errors: {},
    parsed: {
      mode: ui.mode,
      theme: ui.theme,
      primaryColor: ui.primaryColor.trim().toUpperCase(),
      secondaryColor: ui.secondaryColor.trim().toUpperCase(),
      logoUrl: trimmedLogo ? trimmedLogo : null,
      headerTitle: ui.headerTitle.trim(),
      welcomeMessage: ui.welcomeMessage.trim(),
      language: ui.language,
      showHandoff: ui.showHandoff,
      suggestedQuestions: questions,
      composer: {
        placeholder: ui.composerPlaceholder.trim(),
        borderRadius: radius,
      },
    },
  };
}

export function validateCreateMobileAppForm(
  values: MobileAppFormValues,
  assistantIds: ReadonlySet<string>,
): { errors: MobileAppFormErrors; payload: CreateMobileAppPayload | null } {
  const uiValidation = validateUiForm(values.config.ui);
  const errors = collect({
    name: checkName(values.name) ?? undefined,
    androidPackageName: checkAndroidPackageName(values.androidPackageName) ?? undefined,
    assistantId: !values.assistantId
      ? 'Select an assistant.'
      : assistantIds.has(values.assistantId) ? undefined : 'Select an assistant from this business.',
    ...uiValidation.errors,
  });

  return {
    errors,
    payload: Object.keys(errors).length > 0 || !uiValidation.parsed
      ? null
      : {
          name: values.name.trim(),
          androidPackageName: values.androidPackageName.trim(),
          assistantId: values.assistantId,
          config: {
            allowAnonymousUsers: values.config.allowAnonymousUsers,
            requireDeviceIntegrity: values.config.requireDeviceIntegrity,
            ui: uiValidation.parsed,
          },
        },
  };
}

/** Builds a minimal PATCH body: only fields that differ from the saved app. */
export function validateEditMobileAppForm(
  app: MobileApp,
  values: MobileAppFormValues,
  assistantIds: ReadonlySet<string>,
): { errors: MobileAppFormErrors; payload: UpdateMobileAppPayload | null } {
  const uiValidation = validateUiForm(values.config.ui);
  const errors = collect({
    name: checkName(values.name) ?? undefined,
    assistantId: values.assistantId && (values.assistantId === app.assistantId || assistantIds.has(values.assistantId))
      ? undefined
      : 'Select an assistant from this business.',
    ...uiValidation.errors,
  });

  if (Object.keys(errors).length > 0 || !uiValidation.parsed) return { errors, payload: null };

  const payload: UpdateMobileAppPayload = {};
  const name = values.name.trim();
  if (name !== app.name) payload.name = name;
  if (values.assistantId !== app.assistantId) payload.assistantId = values.assistantId;

  const config: Partial<MobileApp['config']> = {};
  if (values.config.allowAnonymousUsers !== app.config.allowAnonymousUsers) {
    config.allowAnonymousUsers = values.config.allowAnonymousUsers;
  }
  if (values.config.requireDeviceIntegrity !== app.config.requireDeviceIntegrity) {
    config.requireDeviceIntegrity = values.config.requireDeviceIntegrity;
  }
  if (JSON.stringify(uiValidation.parsed) !== JSON.stringify(app.config.ui ?? null)) {
    config.ui = uiValidation.parsed;
  }
  if (Object.keys(config).length > 0) payload.config = config;

  return { errors, payload };
}

export function hasChanges(payload: UpdateMobileAppPayload | null): boolean {
  return payload !== null && Object.keys(payload).length > 0;
}
