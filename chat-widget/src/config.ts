/** Embed configuration provided by the host page (script data attributes or `mount()` options). */
export interface WidgetConfig {
  /** Public, non-secret installation ID issued in the dashboard. */
  installationId: string;
  /** Origin (plus optional path prefix) of the OnusSync API, without a trailing slash. */
  apiBaseUrl: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class WidgetConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WidgetConfigError';
  }
}

/**
 * Validate host-provided configuration. The API base must be a plain HTTP(S) URL without
 * credentials, query, or fragment, so the token is only ever sent where the host intended.
 */
export function parseWidgetConfig(raw: { installationId?: unknown; apiBaseUrl?: unknown }): WidgetConfig {
  if (typeof raw.installationId !== 'string' || !UUID_PATTERN.test(raw.installationId.trim())) {
    throw new WidgetConfigError('installationId must be the installation UUID from the dashboard.');
  }

  if (typeof raw.apiBaseUrl !== 'string') {
    throw new WidgetConfigError('apiBaseUrl is required.');
  }

  let url: URL;

  try {
    url = new URL(raw.apiBaseUrl.trim());
  } catch {
    throw new WidgetConfigError('apiBaseUrl must be an absolute HTTP(S) URL.');
  }

  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new WidgetConfigError('apiBaseUrl must be an HTTP(S) URL without credentials, query, or fragment.');
  }

  return {
    installationId: raw.installationId.trim().toLowerCase(),
    apiBaseUrl: `${url.origin}${url.pathname}`.replace(/\/+$/, ''),
  };
}
