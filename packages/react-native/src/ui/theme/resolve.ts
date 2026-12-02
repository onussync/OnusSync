import { createOnusTheme, darkTheme, lightTheme } from './defaults';
import type { OnusTheme, OnusThemeMode, OnusThemeOverride } from './types';

export function resolveTheme(theme?: OnusThemeMode | OnusTheme | OnusThemeOverride): OnusTheme {
  if (!theme || theme === 'light') return lightTheme;
  if (theme === 'dark') return darkTheme;
  return createOnusTheme(theme.mode ?? 'light', theme);
}
