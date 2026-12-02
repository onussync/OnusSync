import type { TextStyle, ViewStyle } from 'react-native';

export type OnusThemeMode = 'light' | 'dark';

export interface OnusThemeColors {
  primary: string;
  onPrimary: string;
  secondary: string;
  onSecondary: string;
  background: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  userBubble: string;
  userText: string;
  assistantBubble: string;
  assistantText: string;
  operatorBubble: string;
  operatorText: string;
  systemBubble: string;
  systemText: string;
  error: string;
  onError: string;
  warning: string;
  banner: string;
  bannerText: string;
}

export interface OnusThemeTypography {
  fontFamily?: string;
  fontSizeSm: number;
  fontSizeMd: number;
  fontSizeLg: number;
  lineHeightMd: number;
  fontWeightRegular: TextStyle['fontWeight'];
  fontWeightSemibold: TextStyle['fontWeight'];
}

export interface OnusThemeRadii {
  sm: number;
  md: number;
  lg: number;
  pill: number;
}

export interface OnusThemeSpacing {
  xs: number;
  sm: number;
  md: number;
  lg: number;
}

export interface OnusThemeComponentStyles {
  header?: ViewStyle;
  headerTitle?: TextStyle;
  composer?: ViewStyle;
  composerInput?: TextStyle;
  userBubble?: ViewStyle;
  userText?: TextStyle;
  assistantBubble?: ViewStyle;
  assistantText?: TextStyle;
  operatorBubble?: ViewStyle;
  operatorText?: TextStyle;
}

export interface OnusTheme {
  mode: OnusThemeMode;
  colors: OnusThemeColors;
  typography: OnusThemeTypography;
  radii: OnusThemeRadii;
  spacing: OnusThemeSpacing;
  styles?: OnusThemeComponentStyles;
}

export interface OnusThemeOverride {
  mode?: OnusThemeMode;
  colors?: Partial<OnusThemeColors>;
  typography?: Partial<OnusThemeTypography>;
  radii?: Partial<OnusThemeRadii>;
  spacing?: Partial<OnusThemeSpacing>;
  styles?: Partial<OnusThemeComponentStyles>;
}
