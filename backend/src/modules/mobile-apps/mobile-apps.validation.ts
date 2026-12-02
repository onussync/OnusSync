import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  DEFAULT_MOBILE_APP_CONFIG,
  MOBILE_APP_STATUSES,
  type CreateMobileAppInput,
  type MobileAppConfig,
  type MobileAppStatus,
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
const CONFIG_FIELDS = new Set(Object.keys(DEFAULT_MOBILE_APP_CONFIG));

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

/** Validate a partial config object: only allowlisted keys, each a boolean. */
function validateConfigPatch(value: unknown): Partial<MobileAppConfig> {
  const record = assertPlainObject(value, 'config');
  assertAllowedKeys(record, CONFIG_FIELDS, 'config');
  const patch: Partial<MobileAppConfig> = {};

  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== 'boolean') {
      throw validationError(`config.${key} must be a boolean.`);
    }

    patch[key as keyof MobileAppConfig] = entry;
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

/**
 * Read a stored config defensively: unknown keys and non-boolean values fall back to defaults,
 * so a hand-edited row can never widen what the API reports.
 */
export function normalizeStoredConfig(value: unknown): MobileAppConfig {
  const record = typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

  return {
    allowAnonymousUsers: typeof record.allowAnonymousUsers === 'boolean'
      ? record.allowAnonymousUsers
      : DEFAULT_MOBILE_APP_CONFIG.allowAnonymousUsers,
    requireDeviceIntegrity: typeof record.requireDeviceIntegrity === 'boolean'
      ? record.requireDeviceIntegrity
      : DEFAULT_MOBILE_APP_CONFIG.requireDeviceIntegrity,
  };
}
