import { createOnusTheme, darkTheme, lightTheme } from './defaults.js';
import type { OnusTheme, OnusThemeMode, OnusThemeOverride } from './types.js';

function isFullTheme(value: OnusThemeMode | OnusTheme | OnusThemeOverride): value is OnusTheme {
  return (
    typeof value === 'object' &&
    value !== null &&
    'colors' in value &&
    'typography' in value &&
    'radii' in value &&
    'spacing' in value &&
    typeof (value as OnusTheme).colors?.primary === 'string' &&
    typeof (value as OnusTheme).typography?.fontSizeMd === 'number'
  );
}

export function resolveTheme(theme?: OnusThemeMode | OnusTheme | OnusThemeOverride): OnusTheme {
  if (!theme) return lightTheme;
  if (typeof theme === 'string') return theme === 'dark' ? darkTheme : lightTheme;
  if (isFullTheme(theme)) return theme;
  return createOnusTheme(theme.mode ?? 'light', theme);
}
