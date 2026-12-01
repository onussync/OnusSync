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

/** Optional look-and-feel attributes; they live in the embed script, not on the server. */
export interface EmbedAppearance {
  /** `#rrggbb` brand colour, or null/empty for the template default. */
  accentColor?: string | null;
  /** Suggested first questions (the widget shows at most 4 of up to 60 characters). */
  quickReplies?: string[];
}

export const MAX_QUICK_REPLIES = 4;
export const MAX_QUICK_REPLY_LENGTH = 60;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** One question per line → the cleaned list the widget will accept (mirrors chat-widget/src/appearance.ts). */
export function parseQuickRepliesInput(text: string): string[] {
  const replies: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    // `|` separates entries in data-quick-replies, so it cannot appear inside one.
    const reply = line.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
    if (!reply || reply.length > MAX_QUICK_REPLY_LENGTH || replies.includes(reply)) continue;
    replies.push(reply);
    if (replies.length === MAX_QUICK_REPLIES) break;
  }
  return replies;
}

/**
 * Build the `<script>` tag owners paste into their website. Unconfigured URLs are left as
 * visible placeholders (never guessed) and reported in `missing`.
 */
export function buildEmbedSnippet(
  installationId: string,
  config: WidgetEmbedConfig,
  appearance: EmbedAppearance = {},
): { snippet: string; missing: ('scriptUrl' | 'apiBaseUrl')[] } {
  const missing: ('scriptUrl' | 'apiBaseUrl')[] = [];

  if (!config.scriptUrl) missing.push('scriptUrl');
  if (!config.apiBaseUrl) missing.push('apiBaseUrl');

  const scriptUrl = config.scriptUrl || WIDGET_SCRIPT_URL_PLACEHOLDER;
  const apiBaseUrl = config.apiBaseUrl || WIDGET_API_BASE_URL_PLACEHOLDER;
  const attributes = [
    `  src="${escapeAttribute(scriptUrl)}"`,
    `  data-installation-id="${escapeAttribute(installationId)}"`,
    `  data-api-base-url="${escapeAttribute(apiBaseUrl)}"`,
  ];

  if (appearance.accentColor && HEX_COLOR.test(appearance.accentColor)) {
    attributes.push(`  data-accent-color="${appearance.accentColor.toLowerCase()}"`);
  }

  const quickReplies = parseQuickRepliesInput((appearance.quickReplies ?? []).join('\n'));
  if (quickReplies.length) {
    attributes.push(`  data-quick-replies="${escapeAttribute(quickReplies.join('|'))}"`);
  }

  const snippet = ['<script', ...attributes.slice(0, -1), `${attributes.at(-1)}>`, '</script>'].join('\n');
  return { snippet, missing };
}
