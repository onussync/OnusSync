import { HttpError } from '../../utils/http-error.js';
import type { PushPreferences } from './mobile-push.types.js';

// Strict boundary validation. Bodies never carry a tenant, app, device, or customer ID: those come
// only from the verified mobile session.

const bad = (message: string) => new HttpError(400, 'VALIDATION_ERROR', message);

// FCM registration tokens are URL-safe strings with ':' (instanceId:APA91b...). 4096 is a generous cap.
const FCM_TOKEN_PATTERN = /^[A-Za-z0-9_:.-]{20,4096}$/;
const APP_VERSION_PATTERN = /^[A-Za-z0-9 ._+()-]{1,64}$/;
const PREFERENCE_KEYS = ['handoffReplies', 'handoffStatus', 'conversationUpdates'] as const;

function plainObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bad('Request body must be a JSON object.');
  }
  return value as Record<string, unknown>;
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    throw bad('Request body contains unsupported fields.');
  }
}

function validatePreferences(value: unknown): Partial<PushPreferences> {
  const record = plainObject(value);
  onlyKeys(record, PREFERENCE_KEYS);
  const result: Partial<PushPreferences> = {};

  for (const key of PREFERENCE_KEYS) {
    if (record[key] === undefined) continue;
    if (typeof record[key] !== 'boolean') throw bad(`preferences.${key} must be a boolean.`);
    result[key] = record[key];
  }

  return result;
}

export interface RegisterTokenInput {
  token: string;
  appVersionName: string | null;
  preferences: Partial<PushPreferences>;
}

export function validateRegisterTokenBody(body: unknown): RegisterTokenInput {
  const record = plainObject(body);
  onlyKeys(record, ['token', 'appVersionName', 'preferences']);

  if (typeof record.token !== 'string' || !FCM_TOKEN_PATTERN.test(record.token)) {
    throw bad('token is not a valid FCM registration token.');
  }

  let appVersionName: string | null = null;
  if (record.appVersionName !== undefined) {
    if (typeof record.appVersionName !== 'string' || !APP_VERSION_PATTERN.test(record.appVersionName)) {
      throw bad('appVersionName is not valid.');
    }
    appVersionName = record.appVersionName;
  }

  return {
    token: record.token,
    appVersionName,
    preferences: record.preferences === undefined ? {} : validatePreferences(record.preferences),
  };
}

export function validatePreferencesBody(body: unknown): Partial<PushPreferences> {
  const preferences = validatePreferences(body);
  if (Object.keys(preferences).length === 0) throw bad('At least one preference is required.');
  return preferences;
}

/** DELETE takes no body. */
export function validateEmptyBody(body: unknown): void {
  if (body === undefined) return;
  onlyKeys(plainObject(body), []);
}
