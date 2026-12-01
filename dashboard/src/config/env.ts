function normalizeApiBaseUrl(rawValue: string | undefined): string {
  const trimmed = (rawValue ?? '').trim();

  if (!trimmed) {
    return '';
  }

  return trimmed.replace(/\/+$/, '');
}

/**
 * Absolute HTTP(S) URL without credentials, query, or fragment, with trailing slashes removed;
 * '' when unset or invalid. Used for URLs that are published to customer websites, so relative
 * or malformed values are treated as "not configured" instead of being guessed.
 */
export function normalizeAbsoluteHttpUrl(rawValue: string | undefined): string {
  const trimmed = (rawValue ?? '').trim();

  if (!trimmed) {
    return '';
  }

  try {
    const url = new URL(trimmed);

    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
      return '';
    }

    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

const apiBaseUrl = normalizeApiBaseUrl(import.meta.env?.VITE_API_BASE_URL);

export const appEnv = {
  apiBaseUrl,
  /** Public URL of the built chat widget script shown in embed snippets. */
  widgetScriptUrl: normalizeAbsoluteHttpUrl(import.meta.env?.VITE_WIDGET_SCRIPT_URL),
  /**
   * Public API base URL that embedded widgets call. Defaults to an absolute VITE_API_BASE_URL;
   * set it explicitly when the dashboard reaches the API through a same-origin proxy.
   */
  widgetApiBaseUrl:
    normalizeAbsoluteHttpUrl(import.meta.env?.VITE_WIDGET_API_BASE_URL) || normalizeAbsoluteHttpUrl(apiBaseUrl),
} as const;
