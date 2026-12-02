import { enStrings } from './en.js';
import { taStrings } from './ta.js';
import type { OnusLocale, OnusStrings } from './types.js';

export function resolveStrings(locale: OnusLocale = 'en', overrides?: Partial<OnusStrings>): OnusStrings {
  const base = locale === 'ta' ? taStrings : enStrings;
  return overrides ? { ...base, ...overrides } : base;
}
