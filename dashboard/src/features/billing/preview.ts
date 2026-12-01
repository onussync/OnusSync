import type { BusinessRole } from '../auth/types.ts';
import type { BillingInterval, BillingPlan, BillingPreview } from './types.ts';

/** Preview-only content for the customer UI; never represents a live subscription or payment. */
export const BILLING_PREVIEW: BillingPreview = {
  subscription: {
    id: 'preview-subscription',
    businessId: 'preview-business',
    planId: 'growth',
    planName: 'Growth',
    status: 'active',
    billingInterval: 'monthly',
    unitPriceCents: 7900,
    currency: 'USD',
    managementMode: 'manual',
    currentPeriodStart: '2026-11-01T00:00:00.000Z',
    currentPeriodEnd: '2026-12-01T00:00:00.000Z',
    renewalAt: '2026-12-01T00:00:00.000Z',
    cancelledAt: null,
  },
  plans: [
    { id: 'starter', name: 'Starter', description: 'For teams starting with AI-assisted customer engagement.', monthlyPriceCents: 2900, yearlyPriceCents: 29000, currency: 'USD', aiRequestLimit: 1000, widgetLimit: 1, staffLimit: 3, isActive: true },
    { id: 'growth', name: 'Growth', description: 'More capacity for growing teams across web and mobile.', monthlyPriceCents: 7900, yearlyPriceCents: 79000, currency: 'USD', aiRequestLimit: 5000, widgetLimit: 5, staffLimit: 10, isActive: true },
    { id: 'scale', name: 'Scale', description: 'Higher shared usage limits for established teams.', monthlyPriceCents: 19900, yearlyPriceCents: 199000, currency: 'USD', aiRequestLimit: 20000, widgetLimit: 20, staffLimit: 40, isActive: true },
  ],
  payments: [
    { id: 'preview-payment-1', amountCents: 7900, currency: 'USD', status: 'succeeded', provider: 'Manual', paidAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'preview-payment-2', amountCents: 7900, currency: 'USD', status: 'succeeded', provider: 'Manual', paidAt: '2026-10-01T00:00:00.000Z', createdAt: '2026-10-01T00:00:00.000Z' },
  ],
  invoices: [
    { id: 'preview-invoice-1', invoiceNumber: 'PREVIEW-2026-11', amountCents: 7900, currency: 'USD', status: 'paid', issuedAt: '2026-11-01T00:00:00.000Z', dueAt: null, paidAt: '2026-11-01T00:00:00.000Z', downloadAvailable: false },
    { id: 'preview-invoice-2', invoiceNumber: 'PREVIEW-2026-10', amountCents: 7900, currency: 'USD', status: 'paid', issuedAt: '2026-10-01T00:00:00.000Z', dueAt: null, paidAt: '2026-10-01T00:00:00.000Z', downloadAvailable: false },
  ],
  sharedUsage: { aiRequestsUsed: 3284, aiRequestsLimit: 5000, sources: ['Website widget', 'Android app'] },
};

export function canManageBilling(role: BusinessRole | null | undefined): boolean {
  return role === 'owner';
}

export function formatBillingPrice(cents: number, currency: string, interval: BillingInterval): string {
  return `${formatBillingAmount(cents, currency)} / ${interval === 'yearly' ? 'year' : 'month'}`;
}

export function formatBillingAmount(cents: number, currency: string): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function formatBillingDate(value: string | null): string {
  if (!value) return 'Not scheduled';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

export function planPrice(plan: BillingPlan, interval: BillingInterval): number {
  return interval === 'yearly' ? plan.yearlyPriceCents : plan.monthlyPriceCents;
}
