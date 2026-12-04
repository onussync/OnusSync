import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';
import { isValidTrialDuration } from './trials.domain.js';
import {
  getEditablePlatformSetting,
  isPlatformSettingCategory,
  type PlatformSettingCategory,
  type SettingValue,
} from './settings.service.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reasonSchema = z.string().trim().min(1).max(500).refine((value) => /\S/.test(value), 'A change reason is required.');

export function validateSettingsCategory(value: unknown): PlatformSettingCategory {
  if (typeof value !== 'string' || !isPlatformSettingCategory(value)) {
    throw new HttpError(400, 'INVALID_SETTINGS_CATEGORY', 'Unsupported platform settings category.');
  }
  return value;
}

function validateValue(category: PlatformSettingCategory, key: string, value: unknown): SettingValue {
  const definition = getEditablePlatformSetting(category, key);
  if (!definition) throw new HttpError(400, 'UNSUPPORTED_SETTING', `Setting '${key}' is not editable in this category.`);

  if (typeof value !== definition.valueType) {
    throw new HttpError(400, 'INVALID_SETTING_VALUE', `'${key}' must be a ${definition.valueType}.`);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (key === 'platformDisplayName' && (trimmed.length < 2 || trimmed.length > 80)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Platform display name must be 2–80 characters.');
    }
    if (key === 'supportEmail' && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) || trimmed.length > 254)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Support email must be a valid email address.');
    }
    if (key === 'supportWebsiteUrl' && trimmed) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('scheme');
      } catch {
        throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Support website URL must use http or https.');
      }
    }
    if (key === 'maintenanceMessage' && (trimmed.length < 1 || trimmed.length > 500)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Maintenance announcement must be 1–500 characters.');
    }
    if (key === 'mobileUiDefaultMode' && !['prebuilt', 'customizable', 'headless'].includes(trimmed)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Mobile UI default mode must be prebuilt, customizable, or headless.');
    }
    if (key === 'mobileUiDefaultTheme' && !['light', 'dark'].includes(trimmed)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Mobile UI default theme must be light or dark.');
    }
    if ((key === 'mobileUiDefaultPrimaryColor' || key === 'mobileUiDefaultSecondaryColor') && !/^#[0-9A-Fa-f]{6}$/.test(trimmed)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Color must be a 6-digit hex code such as #1A56DB.');
    }
    if (key === 'mobileUiDefaultLanguage' && !['en', 'ta'].includes(trimmed)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Mobile UI default language must be en or ta.');
    }
    if (key === 'mobileUiDefaultHeaderTitle' && (trimmed.length < 1 || trimmed.length > 80)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Mobile UI default header title must be 1–80 characters.');
    }
    if (key === 'autoTrialPlanId' && trimmed !== '' && !UUID_PATTERN.test(trimmed)) {
      throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Automatic trial plan must be a plan id or empty.');
    }
    return trimmed;
  }

  if (key === 'autoTrialDurationDays' && !isValidTrialDuration(value)) {
    throw new HttpError(400, 'INVALID_SETTING_VALUE', 'Automatic trial duration must be a whole number of days from 1 to 90.');
  }

  return value as SettingValue;
}

export function validateUpdateSettingsBody(category: PlatformSettingCategory, body: unknown): {
  settings: Record<string, SettingValue>;
  reason: string;
} {
  const parsed = z.object({
    settings: z.record(z.string().min(1).max(100), z.unknown()).refine((value) => Object.keys(value).length > 0, 'At least one setting is required.'),
    reason: reasonSchema,
  }).strict().safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid settings update.');
  }
  const settings: Record<string, SettingValue> = {};
  for (const [key, value] of Object.entries(parsed.data.settings)) settings[key] = validateValue(category, key, value);
  return { settings, reason: parsed.data.reason };
}

export function validateResetSettingsBody(body: unknown): { reason: string } {
  const parsed = z.object({ confirmation: z.literal('RESET'), reason: reasonSchema }).strict().safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Type RESET in confirmation and provide a reason to restore category defaults.');
  }
  return { reason: parsed.data.reason };
}

export function validateSettingsHistoryLimit(value: unknown): number {
  const parsed = z.coerce.number().int().min(1).max(100).default(50).safeParse(value);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', 'History limit must be between 1 and 100.');
  return parsed.data;
}
