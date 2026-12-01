import { appEnv } from '../../config/env.ts';

export interface WidgetEmbedConfig {
  /** Absolute URL of the built widget script, or '' when this deployment has not configured it. */
  scriptUrl: string;
  /** Absolute OnusSync API base URL the widget should call, or '' when not configured. */
  apiBaseUrl: string;
}

export const WIDGET_SCRIPT_URL_PLACEHOLDER = 'https://<widget-host>/onussync-widget.js';
export const WIDGET_API_BASE_URL_PLACEHOLDER = 'https://<api-host>';

export function getWidgetEmbedConfig(): WidgetEmbedConfig {
  return { scriptUrl: appEnv.widgetScriptUrl, apiBaseUrl: appEnv.widgetApiBaseUrl };
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Build the `<script>` tag owners paste into their website. Unconfigured URLs are left as
 * visible placeholders (never guessed) and reported in `missing`.
 */
export function buildEmbedSnippet(
  installationId: string,
  config: WidgetEmbedConfig,
): { snippet: string; missing: ('scriptUrl' | 'apiBaseUrl')[] } {
  const missing: ('scriptUrl' | 'apiBaseUrl')[] = [];

  if (!config.scriptUrl) missing.push('scriptUrl');
  if (!config.apiBaseUrl) missing.push('apiBaseUrl');

  const scriptUrl = config.scriptUrl || WIDGET_SCRIPT_URL_PLACEHOLDER;
  const apiBaseUrl = config.apiBaseUrl || WIDGET_API_BASE_URL_PLACEHOLDER;

  const snippet = [
    '<script',
    `  src="${escapeAttribute(scriptUrl)}"`,
    `  data-installation-id="${escapeAttribute(installationId)}"`,
    `  data-api-base-url="${escapeAttribute(apiBaseUrl)}">`,
    '</script>',
  ].join('\n');

  return { snippet, missing };
}
