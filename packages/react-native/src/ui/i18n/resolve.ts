import { enStrings } from './en';
import { taStrings } from './ta';
import type { OnusLocale, OnusStrings } from './types';

export function resolveStrings(locale: OnusLocale = 'en', overrides?: Partial<OnusStrings>): OnusStrings {
  const base = locale === 'ta' ? taStrings : enStrings;
  return overrides ? { ...base, ...overrides } : base;
}
