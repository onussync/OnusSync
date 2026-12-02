import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  DEFAULT_MOBILE_APP_CONFIG,
  DEFAULT_MOBILE_APP_UI_CONFIG,
  MOBILE_APP_STATUSES,
  MOBILE_UI_LANGUAGES,
  MOBILE_UI_MODES,
  MOBILE_UI_THEMES,
  type CreateMobileAppInput,
  type MobileAppConfig,
  type MobileAppStatus,
  type MobileAppUiComposerConfig,
  type MobileAppUiConfig,
  type MobileAppUiLanguage,
  type MobileAppUiMode,
  type MobileAppUiTheme,
  type ResolvedMobileAppUiConfig,
  type UpdateMobileAppInput,
} from './mobile-apps.types.js';

// Limits mirror the CHECK constraints on mobile_apps in migration 0038.
export const MAX_MOBILE_APP_NAME_LENGTH = 120;
export const MAX_ANDROID_PACKAGE_NAME_LENGTH = 255;
// Android application ID: at least two dot-separated segments, each starting with a letter and
// containing only ASCII letters, digits, and underscores. Case-sensitive, so it is not lowercased.
const ANDROID_PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

const CREATE_FIELDS = new Set(['name', 'androidPackageName', 'assistantId', 'config']);
const UPDATE_FIELDS = new Set(['name', 'assistantId', 'config']);
const STATUS_FIELDS = new Set(['status']);
const CONFIG_FIELDS = new Set(['allowAnonymousUsers', 'requireDeviceIntegrity', 'ui']);
const UI_CONFIG_FIELDS = new Set([
  'mode',
  'theme',
  'primaryColor',
  'secondaryColor',
  'logoUrl',
  'headerTitle',
  'welcomeMessage',
  'language',
  'showHandoff',
  'suggestedQuestions',
  'composer',
]);
const COMPOSER_FIELDS = new Set(['placeholder', 'borderRadius']);
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

const validationError = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message);

function assertPlainObject(value: unknown, label = 'Request body'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw validationError(`${label} must be a JSON object.`);
  }

  return value as Record<string, unknown>;
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  const unknown = Object.keys(record).filter((key) => !allowed.has(key));

  if (unknown.length > 0) {
    throw validationError(`${label} contains unsupported fields: ${unknown.join(', ')}.`);
  }
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') {
    throw validationError('name must be a string.');
  }

  const name = value.trim();

  if (name.length < 1 || name.length > MAX_MOBILE_APP_NAME_LENGTH) {
    throw validationError(`name must be between 1 and ${MAX_MOBILE_APP_NAME_LENGTH} characters.`);
  }

  return name;
}

/** True for a syntactically valid Android application ID (e.g. com.example.shop). */
export function isValidAndroidPackageName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 3 &&
    value.length <= MAX_ANDROID_PACKAGE_NAME_LENGTH &&
    ANDROID_PACKAGE_NAME_PATTERN.test(value)
  );
}

function validateAndroidPackageName(value: unknown): string {
  if (!isValidAndroidPackageName(value)) {
    throw validationError(
      'androidPackageName must be an Android application ID such as com.example.app: two or more ' +
        'dot-separated segments, each starting with a letter and using only letters, digits, or underscores.',
    );
  }

  return value;
}

function validateHexColor(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_COLOR_PATTERN.test(value.trim())) {
    throw validationError(`${field} must be a 6-digit hex color such as #1A56DB.`);
  }
  return value.trim().toUpperCase();
}

function validateLogoUrl(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > 500) {
    throw validationError('config.ui.logoUrl must be a URL of at most 500 characters or null.');
  }
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw validationError('config.ui.logoUrl must be a valid http or https URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw validationError('config.ui.logoUrl must use https or http.');
  }
  return trimmed;
}

function validateComposerPatch(value: unknown): MobileAppUiComposerConfig {
  const record = assertPlainObject(value, 'config.ui.composer');
  assertAllowedKeys(record, COMPOSER_FIELDS, 'config.ui.composer');
  const composer: MobileAppUiComposerConfig = {};

  if (record.placeholder !== undefined) {
    if (typeof record.placeholder !== 'string' || record.placeholder.trim().length > 120) {
      throw validationError('config.ui.composer.placeholder must be a string of at most 120 characters.');
    }
    composer.placeholder = record.placeholder.trim();
  }

  if (record.borderRadius !== undefined) {
    if (typeof record.borderRadius !== 'number' || !Number.isInteger(record.borderRadius) || record.borderRadius < 0 || record.borderRadius > 32) {
      throw validationError('config.ui.composer.borderRadius must be an integer between 0 and 32.');
    }
    composer.borderRadius = record.borderRadius;
  }

  return composer;
}

function validateUiConfigPatch(value: unknown): MobileAppUiConfig {
  const record = assertPlainObject(value, 'config.ui');
  assertAllowedKeys(record, UI_CONFIG_FIELDS, 'config.ui');
  const ui: MobileAppUiConfig = {};

  if (record.mode !== undefined) {
    if (typeof record.mode !== 'string' || !MOBILE_UI_MODES.includes(record.mode as MobileAppUiMode)) {
      throw validationError(`config.ui.mode must be one of: ${MOBILE_UI_MODES.join(', ')}.`);
    }
    ui.mode = record.mode as MobileAppUiMode;
  }

  if (record.theme !== undefined) {
    if (typeof record.theme !== 'string' || !MOBILE_UI_THEMES.includes(record.theme as MobileAppUiTheme)) {
      throw validationError(`config.ui.theme must be one of: ${MOBILE_UI_THEMES.join(', ')}.`);
    }
    ui.theme = record.theme as MobileAppUiTheme;
  }

  if (record.primaryColor !== undefined) ui.primaryColor = validateHexColor(record.primaryColor, 'config.ui.primaryColor');
  if (record.secondaryColor !== undefined) ui.secondaryColor = validateHexColor(record.secondaryColor, 'config.ui.secondaryColor');
  if (record.logoUrl !== undefined) ui.logoUrl = validateLogoUrl(record.logoUrl);

  if (record.headerTitle !== undefined) {
    if (typeof record.headerTitle !== 'string' || record.headerTitle.trim().length < 1 || record.headerTitle.trim().length > 80) {
      throw validationError('config.ui.headerTitle must be between 1 and 80 characters.');
    }
    ui.headerTitle = record.headerTitle.trim();
  }

  if (record.welcomeMessage !== undefined) {
    if (typeof record.welcomeMessage !== 'string' || record.welcomeMessage.trim().length > 500) {
      throw validationError('config.ui.welcomeMessage must be at most 500 characters.');
    }
    ui.welcomeMessage = record.welcomeMessage.trim();
  }

  if (record.language !== undefined) {
    if (typeof record.language !== 'string' || !MOBILE_UI_LANGUAGES.includes(record.language as MobileAppUiLanguage)) {
      throw validationError(`config.ui.language must be one of: ${MOBILE_UI_LANGUAGES.join(', ')}.`);
    }
    ui.language = record.language as MobileAppUiLanguage;
  }

  if (record.showHandoff !== undefined) {
    if (typeof record.showHandoff !== 'boolean') {
      throw validationError('config.ui.showHandoff must be a boolean.');
    }
    ui.showHandoff = record.showHandoff;
  }

  if (record.suggestedQuestions !== undefined) {
    if (!Array.isArray(record.suggestedQuestions) || record.suggestedQuestions.length > 6) {
      throw validationError('config.ui.suggestedQuestions must be an array of at most 6 items.');
    }
    ui.suggestedQuestions = record.suggestedQuestions.map((item, idx) => {
      if (typeof item !== 'string' || item.trim().length < 1 || item.trim().length > 120) {
        throw validationError(`config.ui.suggestedQuestions[${idx}] must be between 1 and 120 characters.`);
      }
      return item.trim();
    });
  }

  if (record.composer !== undefined) {
    ui.composer = validateComposerPatch(record.composer);
  }

  return ui;
}

/** Validate a partial config object: only allowlisted keys. */
function validateConfigPatch(value: unknown): Partial<MobileAppConfig> {
  const record = assertPlainObject(value, 'config');
  assertAllowedKeys(record, CONFIG_FIELDS, 'config');
  const patch: Partial<MobileAppConfig> = {};

  if (record.allowAnonymousUsers !== undefined) {
    if (typeof record.allowAnonymousUsers !== 'boolean') {
      throw validationError('config.allowAnonymousUsers must be a boolean.');
    }
    patch.allowAnonymousUsers = record.allowAnonymousUsers;
  }

  if (record.requireDeviceIntegrity !== undefined) {
    if (typeof record.requireDeviceIntegrity !== 'boolean') {
      throw validationError('config.requireDeviceIntegrity must be a boolean.');
    }
    patch.requireDeviceIntegrity = record.requireDeviceIntegrity;
  }

  if (record.ui !== undefined) {
    patch.ui = validateUiConfigPatch(record.ui);
  }

  return patch;
}

export function validateCreateMobileAppInput(body: unknown): CreateMobileAppInput {
  const record = assertPlainObject(body);
  // businessId and publicAppId are deliberately not accepted: the tenant comes from the verified
  // membership and the public identifier is generated server-side.
  assertAllowedKeys(record, CREATE_FIELDS, 'Request body');

  return {
    name: validateName(record.name),
    androidPackageName: validateAndroidPackageName(record.androidPackageName),
    assistantId: validateUuid(record.assistantId, 'assistantId'),
    config: {
      ...DEFAULT_MOBILE_APP_CONFIG,
      ...(record.config === undefined ? {} : validateConfigPatch(record.config)),
    },
  };
}

export function validateUpdateMobileAppInput(body: unknown): UpdateMobileAppInput {
  const record = assertPlainObject(body);

  if ('androidPackageName' in record) {
    throw validationError('androidPackageName cannot be changed after registration. Register a new app instead.');
  }

  if ('status' in record) {
    throw validationError('Use the status endpoint to enable or disable an app.');
  }

  assertAllowedKeys(record, UPDATE_FIELDS, 'Request body');
  const input: UpdateMobileAppInput = {};

  if (record.name !== undefined) input.name = validateName(record.name);
  if (record.assistantId !== undefined) input.assistantId = validateUuid(record.assistantId, 'assistantId');
  if (record.config !== undefined) input.config = validateConfigPatch(record.config);

  if (Object.keys(input).length === 0) {
    throw validationError('Provide at least one of: name, assistantId, config.');
  }

  return input;
}

export function validateMobileAppStatusInput(body: unknown): MobileAppStatus {
  const record = assertPlainObject(body);
  assertAllowedKeys(record, STATUS_FIELDS, 'Request body');

  if (typeof record.status !== 'string' || !MOBILE_APP_STATUSES.includes(record.status as MobileAppStatus)) {
    throw validationError(`status must be one of: ${MOBILE_APP_STATUSES.join(', ')}.`);
  }

  return record.status as MobileAppStatus;
}

export function normalizeStoredUiConfig(value: unknown): MobileAppUiConfig | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const ui: MobileAppUiConfig = {};

  if (typeof record.mode === 'string' && MOBILE_UI_MODES.includes(record.mode as MobileAppUiMode)) {
    ui.mode = record.mode as MobileAppUiMode;
  }
  if (typeof record.theme === 'string' && MOBILE_UI_THEMES.includes(record.theme as MobileAppUiTheme)) {
    ui.theme = record.theme as MobileAppUiTheme;
  }
  if (typeof record.primaryColor === 'string' && HEX_COLOR_PATTERN.test(record.primaryColor)) {
    ui.primaryColor = record.primaryColor.toUpperCase();
  }
  if (typeof record.secondaryColor === 'string' && HEX_COLOR_PATTERN.test(record.secondaryColor)) {
    ui.secondaryColor = record.secondaryColor.toUpperCase();
  }
  if (record.logoUrl === null) {
    ui.logoUrl = null;
  } else if (typeof record.logoUrl === 'string' && record.logoUrl.length <= 500) {
    try {
      const parsed = new URL(record.logoUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') ui.logoUrl = record.logoUrl;
    } catch {
      // ignore invalid stored logoUrl
    }
  }
  if (typeof record.headerTitle === 'string' && record.headerTitle.trim().length >= 1 && record.headerTitle.trim().length <= 80) {
    ui.headerTitle = record.headerTitle.trim();
  }
  if (typeof record.welcomeMessage === 'string' && record.welcomeMessage.trim().length <= 500) {
    ui.welcomeMessage = record.welcomeMessage.trim();
  }
  if (typeof record.language === 'string' && MOBILE_UI_LANGUAGES.includes(record.language as MobileAppUiLanguage)) {
    ui.language = record.language as MobileAppUiLanguage;
  }
  if (typeof record.showHandoff === 'boolean') {
    ui.showHandoff = record.showHandoff;
  }
  if (Array.isArray(record.suggestedQuestions)) {
    ui.suggestedQuestions = record.suggestedQuestions
      .filter((q): q is string => typeof q === 'string' && q.trim().length >= 1 && q.trim().length <= 120)
      .slice(0, 6)
      .map((q) => q.trim());
  }
  if (typeof record.composer === 'object' && record.composer !== null && !Array.isArray(record.composer)) {
    const comp = record.composer as Record<string, unknown>;
    const normalizedComposer: MobileAppUiComposerConfig = {};
    if (typeof comp.placeholder === 'string' && comp.placeholder.trim().length <= 120) {
      normalizedComposer.placeholder = comp.placeholder.trim();
    }
    if (typeof comp.borderRadius === 'number' && Number.isInteger(comp.borderRadius) && comp.borderRadius >= 0 && comp.borderRadius <= 32) {
      normalizedComposer.borderRadius = comp.borderRadius;
    }
    if (Object.keys(normalizedComposer).length > 0) ui.composer = normalizedComposer;
  }

  return Object.keys(ui).length > 0 ? ui : undefined;
}

export function resolveMobileUiConfig(
  platformDefaults: Partial<ResolvedMobileAppUiConfig> = {},
  tenantUi?: MobileAppUiConfig,
): ResolvedMobileAppUiConfig {
  const base: ResolvedMobileAppUiConfig = {
    ...DEFAULT_MOBILE_APP_UI_CONFIG,
    ...platformDefaults,
    composer: {
      ...DEFAULT_MOBILE_APP_UI_CONFIG.composer,
      ...(platformDefaults.composer ?? {}),
    },
  };

  if (!tenantUi) return base;

  return {
    mode: tenantUi.mode ?? base.mode,
    theme: tenantUi.theme ?? base.theme,
    primaryColor: tenantUi.primaryColor ?? base.primaryColor,
    secondaryColor: tenantUi.secondaryColor ?? base.secondaryColor,
    logoUrl: tenantUi.logoUrl !== undefined ? tenantUi.logoUrl : base.logoUrl,
    headerTitle: tenantUi.headerTitle ?? base.headerTitle,
    welcomeMessage: tenantUi.welcomeMessage ?? base.welcomeMessage,
    language: tenantUi.language ?? base.language,
    showHandoff: tenantUi.showHandoff ?? base.showHandoff,
    suggestedQuestions: tenantUi.suggestedQuestions ?? base.suggestedQuestions,
    composer: {
      placeholder: tenantUi.composer?.placeholder ?? base.composer.placeholder,
      borderRadius: tenantUi.composer?.borderRadius ?? base.composer.borderRadius,
    },
  };
}

/**
 * Read a stored config defensively: unknown keys and invalid values fall back to defaults,
 * so a hand-edited row can never widen what the API reports.
 */
export function normalizeStoredConfig(value: unknown): MobileAppConfig {
  const record = typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  const ui = normalizeStoredUiConfig(record.ui);

  return {
    allowAnonymousUsers: typeof record.allowAnonymousUsers === 'boolean'
      ? record.allowAnonymousUsers
      : DEFAULT_MOBILE_APP_CONFIG.allowAnonymousUsers,
    requireDeviceIntegrity: typeof record.requireDeviceIntegrity === 'boolean'
      ? record.requireDeviceIntegrity
      : DEFAULT_MOBILE_APP_CONFIG.requireDeviceIntegrity,
    ...(ui ? { ui } : {}),
  };
}
