import rawBranding from '../../../packages/branding/branding.json' with { type: 'json' };

export interface PublicBranding {
  productName: string;
  shortName: string;
  tagline: string;
  attributionText: string;
}

export const defaultBranding: PublicBranding = Object.freeze({
  productName: String(rawBranding.productName),
  shortName: String(rawBranding.shortName),
  tagline: String(rawBranding.tagline),
  attributionText: String(rawBranding.attributionText),
});

export function getBrandInitials(branding: PublicBranding): string {
  return branding.shortName.slice(0, 2).toUpperCase();
}

