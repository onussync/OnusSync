import { HttpError } from '../../utils/http-error.js';
import {
  changeSubscriptionPlanWithAudit,
  createSubscriptionPlanWithAudit,
  createTenantSubscriptionWithAudit,
  extendSubscriptionWithAudit,
  findBillingInvoiceById,
  findBillingPaymentById,
  findSubscriptionPlanById,
  findTenantSubscriptionById,
  listBillingInvoices,
  listBillingPayments,
  listSubscriptionPlans,
  listTenantSubscriptions,
  queryBillingOverview,
  transitionPlanActiveStatusWithAudit,
  transitionSubscriptionStatusWithAudit,
  updateSubscriptionPlanWithAudit,
} from './billing.repository.js';
import type {
  BillingInterval,
  BillingInvoiceStatus,
  BillingPaymentStatus,
  SubscriptionStatus,
} from './billing.types.js';
import { assignPlatformTrial } from './trials.service.js';

export async function getPlatformBillingOverview() {
  return queryBillingOverview();
}

export async function getPlatformBillingPlans(params: {
  isActive?: boolean | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}) {
  const { plans, total } = await listSubscriptionPlans(params);
  return {
    plans,
    pagination: { total, limit: params.limit, offset: params.offset },
  };
}

export async function getPlatformBillingPlanDetail(planId: string) {
  const plan = await findSubscriptionPlanById(planId);
  if (!plan) {
    throw new HttpError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
  }
  return plan;
}

export async function createPlatformBillingPlan(
  params: Parameters<typeof createSubscriptionPlanWithAudit>[0],
) {
  return createSubscriptionPlanWithAudit(params);
}

export async function updatePlatformBillingPlan(
  params: Parameters<typeof updateSubscriptionPlanWithAudit>[0],
) {
  return updateSubscriptionPlanWithAudit(params);
}

export async function activatePlatformBillingPlan(params: {
  planId: string;
  reason: string | null;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionPlanActiveStatusWithAudit({
    ...params,
    targetActive: true,
  });
}

export async function deactivatePlatformBillingPlan(params: {
  planId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionPlanActiveStatusWithAudit({
    ...params,
    targetActive: false,
  });
}

export async function getPlatformBillingSubscriptions(params: {
  status?: SubscriptionStatus | undefined;
  planId?: string | undefined;
  businessId?: string | undefined;
  search?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}) {
  const { subscriptions, total } = await listTenantSubscriptions(params);
  return {
    gatewayConfigured: false as const,
    subscriptions,
    pagination: { total, limit: params.limit, offset: params.offset },
  };
}

export async function getPlatformBillingSubscriptionDetail(subscriptionId: string) {
  const subscription = await findTenantSubscriptionById(subscriptionId);
  if (!subscription) {
    throw new HttpError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
  }
  return subscription;
}

export async function createPlatformBillingSubscription(params: {
  businessId: string;
  planId: string;
  billingInterval: BillingInterval;
  trialDays: number;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  // A subscription that starts with trial days is a free trial: it goes through the trial rules
  // (one claim per business, history, audit) instead of being inserted directly.
  if (params.trialDays > 0) {
    const { subscription, auditLogId } = await assignPlatformTrial({
      businessId: params.businessId,
      planId: params.planId,
      durationDays: params.trialDays,
      billingInterval: params.billingInterval,
      reason: params.reason,
      platformAdminId: params.platformAdminId,
      actorUserId: params.actorUserId,
      requestId: params.requestId,
    });
    return { subscription, auditLogId };
  }
  return createTenantSubscriptionWithAudit(params);
}

export async function changePlatformSubscriptionPlan(params: {
  subscriptionId: string;
  planId: string;
  billingInterval: BillingInterval;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return changeSubscriptionPlanWithAudit(params);
}

export async function extendPlatformSubscription(params: {
  subscriptionId: string;
  extendDays: number;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return extendSubscriptionWithAudit(params);
}

export async function cancelPlatformSubscription(params: {
  subscriptionId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionSubscriptionStatusWithAudit({
    ...params,
    targetStatus: 'cancelled',
  });
}

export async function reactivatePlatformSubscription(params: {
  subscriptionId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionSubscriptionStatusWithAudit({
    ...params,
    targetStatus: 'active',
  });
}

export async function suspendPlatformSubscription(params: {
  subscriptionId: string;
  reason: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  return transitionSubscriptionStatusWithAudit({
    ...params,
    targetStatus: 'suspended',
  });
}

export async function getPlatformBillingPayments(params: {
  businessId?: string | undefined;
  status?: BillingPaymentStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}) {
  const { payments, total } = await listBillingPayments(params);
  return {
    gatewayConfigured: false as const,
    gatewayStatusReason:
      'No payment gateway is integrated; only recorded payment ledger entries are shown.',
    payments,
    pagination: { total, limit: params.limit, offset: params.offset },
  };
}

export async function getPlatformBillingPaymentDetail(paymentId: string) {
  const payment = await findBillingPaymentById(paymentId);
  if (!payment) {
    throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }
  return payment;
}

export async function getPlatformBillingInvoices(params: {
  businessId?: string | undefined;
  status?: BillingInvoiceStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  offset: number;
}) {
  const { invoices, total } = await listBillingInvoices(params);
  return {
    gatewayConfigured: false as const,
    invoiceGenerationStatus: 'pending_gateway' as const,
    invoices,
    pagination: { total, limit: params.limit, offset: params.offset },
  };
}

export async function getPlatformBillingInvoiceDetail(invoiceId: string) {
  const invoice = await findBillingInvoiceById(invoiceId);
  if (!invoice) {
    throw new HttpError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
  }
  return invoice;
}

