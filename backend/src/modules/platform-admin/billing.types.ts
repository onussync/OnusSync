import type { TenantStatus } from '../../types/express.js';

export type BillingInterval = 'monthly' | 'yearly';

export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'cancelled'
  | 'expired'
  | 'suspended';

export type BillingPaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';
export type BillingInvoiceStatus = 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';

export interface SubscriptionPlanRecord {
  id: string;
  name: string;
  description: string | null;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  defaultBillingInterval: BillingInterval;
  aiRequestLimit: number | null;
  aiTokenLimit: number | null;
  widgetLimit: number | null;
  staffLimit: number | null;
  kbStorageLimitBytes: number | null;
  featureEntitlements: Record<string, boolean | string | number>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSubscriptionRecord {
  id: string;
  businessId: string;
  businessName: string;
  businessStatus: TenantStatus;
  planId: string;
  planName: string;
  planIsActive: boolean;
  status: SubscriptionStatus;
  billingInterval: BillingInterval;
  unitPriceCents: number;
  currency: string;
  managementMode: 'manual' | 'gateway';
  startedAt: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  renewalAt: string | null;
  trialEndsAt: string | null;
  cancelledAt: string | null;
  gracePeriodEndsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BillingPaymentRecord {
  id: string;
  businessId: string;
  businessName: string;
  subscriptionId: string | null;
  amountCents: number;
  currency: string;
  status: BillingPaymentStatus;
  provider: string;
  providerTransactionRef: string | null;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface BillingInvoiceRecord {
  id: string;
  businessId: string;
  businessName: string;
  subscriptionId: string | null;
  invoiceNumber: string;
  amountCents: number;
  taxCents: number;
  currency: string;
  status: BillingInvoiceStatus;
  issuedAt: string;
  dueAt: string | null;
  paidAt: string | null;
  downloadAvailable: boolean;
  createdAt: string;
}

export interface PlatformBillingOverview {
  gatewayConfigured: false;
  gatewayStatusReason: string;
  revenueAvailable: false;
  mrrCents: null;
  arrCents: null;
  revenueUnavailableReason: string;
  plans: {
    total: number;
    active: number;
  };
  subscriptions: {
    total: number;
    subscribedTenants: number;
    trialing: number;
    active: number;
    pastDue: number;
    cancelled: number;
    expired: number;
    suspended: number;
  };
  payments: {
    total: number;
    succeeded: number;
    failed: number;
    pending: number;
    refunded: number;
  };
  invoices: {
    total: number;
    open: number;
    paid: number;
    void: number;
    uncollectible: number;
  };
}

