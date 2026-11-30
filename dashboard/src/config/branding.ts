import rawBranding from '../../../packages/branding/branding.json' with { type: 'json' };
import type { PublicBranding } from '../types/api';

const BRAND_FIELDS = ['productName', 'shortName', 'tagline', 'attributionText'] as const;
const MAX_BRAND_FIELD_LENGTH = 200;

/**
 * Validates branding from any source (bundled JSON or the `/branding` API).
 * Returns null instead of throwing so callers can fall back to bundled branding.
 */
export function parsePublicBranding(raw: unknown): PublicBranding | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  const parsed: Partial<Record<(typeof BRAND_FIELDS)[number], string>> = {};

  for (const field of BRAND_FIELDS) {
    const value = record[field];
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_BRAND_FIELD_LENGTH) {
      return null;
    }
    parsed[field] = trimmed;
  }

  return Object.freeze(parsed as PublicBranding);
}

function loadBundledBranding(): PublicBranding {
  const branding = parsePublicBranding(rawBranding);
  if (!branding) {
    throw new Error('Invalid centralized branding configuration in packages/branding/branding.json');
  }
  return branding;
}

export const defaultBranding: PublicBranding = loadBundledBranding();

/** Two-letter mark shown in the sidebar and sign-in header. */
export function getBrandInitials(branding: PublicBranding): string {
  return branding.shortName.slice(0, 2).toUpperCase();
}
