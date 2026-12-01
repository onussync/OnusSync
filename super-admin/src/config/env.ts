function normalizeBaseUrl(rawValue: unknown): string {
  if (typeof rawValue !== 'string') {
    return '';
  }

  const trimmed = rawValue.trim();
  if (!trimmed) {
    return '';
  }

  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('VITE_API_BASE_URL must use http or https.');
  }

  return parsed.origin;
}

const metaEnv =
  typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env
    : ({} as Record<string, unknown>);

export const appEnv = {
  apiBaseUrl: normalizeBaseUrl(metaEnv.VITE_API_BASE_URL),
} as const;

