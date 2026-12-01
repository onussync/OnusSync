export type BillingInterval = 'monthly' | 'yearly';
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'cancelled' | 'expired' | 'suspended';
export type BillingPaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';
export type BillingInvoiceStatus = 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';

// Mirrors the platform billing records. Tenant-scoped read and write endpoints are not available yet.
export interface BillingPlan {
  id: string;
  name: string;
  description: string;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  aiRequestLimit: number | null;
  widgetLimit: number | null;
  staffLimit: number | null;
  isActive: boolean;
}

export interface BusinessSubscription {
  id: string;
  businessId: string;
  planId: string;
  planName: string;
  status: SubscriptionStatus;
  billingInterval: BillingInterval;
  unitPriceCents: number;
  currency: string;
  managementMode: 'manual' | 'gateway';
  currentPeriodStart: string;
  currentPeriodEnd: string;
  renewalAt: string | null;
  cancelledAt: string | null;
}

export interface BillingPayment {
  id: string;
  amountCents: number;
  currency: string;
  status: BillingPaymentStatus;
  provider: string;
  paidAt: string | null;
  createdAt: string;
}

export interface BillingInvoice {
  id: string;
  invoiceNumber: string;
  amountCents: number;
  currency: string;
  status: BillingInvoiceStatus;
  issuedAt: string;
  dueAt: string | null;
  paidAt: string | null;
  downloadAvailable: boolean;
}

export interface BillingPreview {
  subscription: BusinessSubscription;
  plans: BillingPlan[];
  payments: BillingPayment[];
  invoices: BillingInvoice[];
  sharedUsage: {
    aiRequestsUsed: number;
    aiRequestsLimit: number;
    sources: readonly ['Website widget', 'Android app'];
  };
}
