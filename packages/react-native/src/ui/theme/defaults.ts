import type { OnusTheme, OnusThemeMode, OnusThemeOverride } from './types';

const sharedTypography = {
  fontSizeSm: 12,
  fontSizeMd: 15,
  fontSizeLg: 17,
  lineHeightMd: 21,
  fontWeightRegular: '400' as const,
  fontWeightSemibold: '600' as const,
};

const sharedRadii = {
  sm: 6,
  md: 12,
  lg: 18,
  pill: 999,
};

const sharedSpacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
};

export const lightTheme: OnusTheme = {
  mode: 'light',
  colors: {
    primary: '#1A56DB',
    onPrimary: '#FFFFFF',
    secondary: '#0F766E',
    onSecondary: '#FFFFFF',
    background: '#F8FAFC',
    surface: '#FFFFFF',
    surfaceElevated: '#F1F5F9',
    border: '#E2E8F0',
    textPrimary: '#0F172A',
    textSecondary: '#475569',
    userBubble: '#1A56DB',
    userText: '#FFFFFF',
    assistantBubble: '#E2E8F0',
    assistantText: '#0F172A',
    operatorBubble: '#CCFBF1',
    operatorText: '#115E59',
    systemBubble: '#F1F5F9',
    systemText: '#475569',
    error: '#B91C1C',
    onError: '#FFFFFF',
    warning: '#B45309',
    banner: '#FEF3C7',
    bannerText: '#92400E',
  },
  typography: sharedTypography,
  radii: sharedRadii,
  spacing: sharedSpacing,
};

export const darkTheme: OnusTheme = {
  mode: 'dark',
  colors: {
    primary: '#3B82F6',
    onPrimary: '#FFFFFF',
    secondary: '#14B8A6',
    onSecondary: '#042F2E',
    background: '#0F172A',
    surface: '#1E293B',
    surfaceElevated: '#334155',
    border: '#334155',
    textPrimary: '#F8FAFC',
    textSecondary: '#94A3B8',
    userBubble: '#2563EB',
    userText: '#FFFFFF',
    assistantBubble: '#1E293B',
    assistantText: '#F8FAFC',
    operatorBubble: '#134E4A',
    operatorText: '#CCFBF1',
    systemBubble: '#1E293B',
    systemText: '#94A3B8',
    error: '#EF4444',
    onError: '#FFFFFF',
    warning: '#F59E0B',
    banner: '#451A03',
    bannerText: '#FDE68A',
  },
  typography: sharedTypography,
  radii: sharedRadii,
  spacing: sharedSpacing,
};

/** Build a custom theme from `'light'`, `'dark'`, or an existing `OnusTheme`. */
export function createOnusTheme(
  base: OnusThemeMode | OnusTheme = 'light',
  override: OnusThemeOverride = {},
): OnusTheme {
  const resolvedBase = typeof base === 'string' ? (base === 'dark' ? darkTheme : lightTheme) : base;

  return {
    mode: override.mode ?? resolvedBase.mode,
    colors: { ...resolvedBase.colors, ...override.colors },
    typography: { ...resolvedBase.typography, ...override.typography },
    radii: { ...resolvedBase.radii, ...override.radii },
    spacing: { ...resolvedBase.spacing, ...override.spacing },
    ...(resolvedBase.styles || override.styles
      ? { styles: { ...resolvedBase.styles, ...override.styles } }
      : {}),
  };
}
