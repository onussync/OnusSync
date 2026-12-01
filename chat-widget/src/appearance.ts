/**
 * Optional, presentation-only embed settings (`data-accent-color`, `data-quick-replies`).
 * Unlike the required config, invalid values are ignored instead of throwing: a typo in a
 * colour must never stop the chat from starting.
 */
export interface WidgetAppearance {
  /** Normalized `#rrggbb` brand colour, or null for the template default. */
  accentColor: string | null;
  /** Suggested first questions shown as chips before the visitor writes anything. */
  quickReplies: string[];
}

export const MAX_QUICK_REPLIES = 4;
export const MAX_QUICK_REPLY_LENGTH = 60;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function parseAccentColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const color = value.trim();
  if (!HEX_COLOR.test(color)) return null;
  const hex = color.slice(1).toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

/** Accepts an array or a `|`-separated string; keeps at most 4 distinct, non-empty entries. */
export function parseQuickReplies(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split('|') : [];
  const replies: string[] = [];

  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const text = entry.replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_QUICK_REPLY_LENGTH || replies.includes(text)) continue;
    replies.push(text);
    if (replies.length === MAX_QUICK_REPLIES) break;
  }

  return replies;
}

export function parseAppearance(raw: { accentColor?: unknown; quickReplies?: unknown }): WidgetAppearance {
  return { accentColor: parseAccentColor(raw.accentColor), quickReplies: parseQuickReplies(raw.quickReplies) };
}

function channel(hex: string, index: number): number {
  return Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
}

function luminance(hex: string): number {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const c = channel(hex, i) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mixWithWhite(hex: string, amount: number): string {
  return `#${[0, 1, 2]
    .map((i) => Math.round(channel(hex, i) + (255 - channel(hex, i)) * amount).toString(16).padStart(2, '0'))
    .join('')}`;
}

const DARK_TEXT = '#04101f';
const LIGHT_TEXT = '#ffffff';

/**
 * CSS custom properties for a brand colour. Text on the accent is whichever of dark or white
 * has the higher WCAG contrast ratio, so any brand colour stays readable.
 */
export function accentVariables(accentColor: string): Record<string, string> {
  const l = luminance(accentColor);
  const darkContrast = (l + 0.05) / (luminance(DARK_TEXT) + 0.05);
  const lightContrast = 1.05 / (l + 0.05);
  return {
    '--osw-accent': accentColor,
    '--osw-accent-bright': mixWithWhite(accentColor, 0.22),
    '--osw-accent-contrast': darkContrast >= lightContrast ? DARK_TEXT : LIGHT_TEXT,
  };
}
