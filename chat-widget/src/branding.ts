import rawBranding from '../../packages/branding/branding.json' with { type: 'json' };

/** Shared OnusSync branding (single source: packages/branding/branding.json). */
export interface WidgetBranding {
  productName: string;
  attributionText: string;
}

const MAX_FIELD_LENGTH = 200;

function field(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_FIELD_LENGTH) {
    throw new Error(`Invalid branding field ${name} in packages/branding/branding.json`);
  }
  return value.trim();
}

export const branding: WidgetBranding = Object.freeze({
  productName: field((rawBranding as Record<string, unknown>).productName, 'productName'),
  attributionText: field((rawBranding as Record<string, unknown>).attributionText, 'attributionText'),
});
