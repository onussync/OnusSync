import type {
  CreateMobileAppPayload,
  MobileApp,
  MobileAppFormErrors,
  MobileAppFormValues,
  UpdateMobileAppPayload,
} from './types.ts';

// Limits mirror backend/src/modules/mobile-apps/mobile-apps.validation.ts and migration 0038.
// The backend stays authoritative; these checks only give owners clear messages early.
export const MAX_MOBILE_APP_NAME_LENGTH = 120;
export const MAX_ANDROID_PACKAGE_NAME_LENGTH = 255;
export const ANDROID_PACKAGE_EXAMPLE = 'com.example.shop';
const ANDROID_PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export function emptyMobileAppForm(): MobileAppFormValues {
  return {
    name: '',
    androidPackageName: '',
    assistantId: '',
    config: { allowAnonymousUsers: true, requireDeviceIntegrity: false },
  };
}

export function formFromMobileApp(app: MobileApp): MobileAppFormValues {
  return {
    name: app.name,
    androidPackageName: app.androidPackageName,
    assistantId: app.assistantId,
    config: { ...app.config },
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

export function validateCreateMobileAppForm(
  values: MobileAppFormValues,
  assistantIds: ReadonlySet<string>,
): { errors: MobileAppFormErrors; payload: CreateMobileAppPayload | null } {
  const errors = collect({
    name: checkName(values.name) ?? undefined,
    androidPackageName: checkAndroidPackageName(values.androidPackageName) ?? undefined,
    assistantId: !values.assistantId
      ? 'Select an assistant.'
      : assistantIds.has(values.assistantId) ? undefined : 'Select an assistant from this business.',
  });

  return {
    errors,
    payload: Object.keys(errors).length > 0
      ? null
      : {
          name: values.name.trim(),
          androidPackageName: values.androidPackageName.trim(),
          assistantId: values.assistantId,
          config: { ...values.config },
        },
  };
}

/** Builds a minimal PATCH body: only fields that differ from the saved app. */
export function validateEditMobileAppForm(
  app: MobileApp,
  values: MobileAppFormValues,
  assistantIds: ReadonlySet<string>,
): { errors: MobileAppFormErrors; payload: UpdateMobileAppPayload | null } {
  const errors = collect({
    name: checkName(values.name) ?? undefined,
    assistantId: values.assistantId && (values.assistantId === app.assistantId || assistantIds.has(values.assistantId))
      ? undefined
      : 'Select an assistant from this business.',
  });

  if (Object.keys(errors).length > 0) return { errors, payload: null };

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
  if (Object.keys(config).length > 0) payload.config = config;

  return { errors, payload };
}

export function hasChanges(payload: UpdateMobileAppPayload | null): boolean {
  return payload !== null && Object.keys(payload).length > 0;
}
