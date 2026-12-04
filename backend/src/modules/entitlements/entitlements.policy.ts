import { HttpError } from '../../utils/http-error.js';

/**
 * Tenant runtime entitlements (Mobile 02). Pure decision logic only: the repository loads the
 * tenant's status and current subscription, and these functions decide whether AI service may
 * run. Plans and subscriptions are owned by the platform billing module (migration 0035); this
 * module only reads them.
 */

export const SERVICEABLE_SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due'] as const;

export interface SubscriptionEntitlement {
  subscriptionId: string;
  status: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  trialEndsAt: Date | null;
  gracePeriodEndsAt: Date | null;
  aiRequestLimit: number | null;
  aiTokenLimit: number | null;
  widgetLimit: number | null;
}

export interface TenantEntitlement {
  businessStatus: string;
  /**
   * True for businesses created after migration 0049: they must hold a serviceable subscription (a
   * trial or a plan). False for tenants that predate it, which keep their legacy behaviour.
   */
  subscriptionRequired: boolean;
  /** Null when the tenant has never had a subscription. Metered only if `subscriptionRequired` is false. */
  subscription: SubscriptionEntitlement | null;
}

export type ServiceDecision =
  | { allowed: true; subscription: SubscriptionEntitlement | null }
  | { allowed: false; error: HttpError };

export const tenantSuspendedError = (): HttpError =>
  new HttpError(403, 'TENANT_SUSPENDED', 'This business account is currently suspended.');

export const subscriptionInactiveError = (): HttpError =>
  new HttpError(403, 'SUBSCRIPTION_INACTIVE', 'The business subscription is not active.');

export const aiRequestLimitError = (): HttpError =>
  new HttpError(
    429,
    'PLAN_AI_REQUEST_LIMIT_EXCEEDED',
    'The AI request limit for the current billing period has been reached.',
  );

export const aiTokenLimitError = (): HttpError =>
  new HttpError(
    429,
    'PLAN_AI_TOKEN_LIMIT_EXCEEDED',
    'The AI token limit for the current billing period has been reached.',
  );

export const widgetLimitError = (): HttpError =>
  new HttpError(
    403,
    'PLAN_WIDGET_LIMIT_EXCEEDED',
    'The subscription plan does not allow more active widget installations.',
  );

/**
 * A subscription is serviceable while it is trialing, active, or past_due, the trial has not
 * ended, and the current period (extended by any grace period) has not ended. Suspended,
 * cancelled, and expired subscriptions are never serviceable.
 */
export function isSubscriptionServiceable(subscription: SubscriptionEntitlement, now: Date): boolean {
  if (!(SERVICEABLE_SUBSCRIPTION_STATUSES as readonly string[]).includes(subscription.status)) {
    return false;
  }

  if (now < subscription.currentPeriodStart) {
    return false;
  }

  if (subscription.status === 'trialing') {
    // Missing trial bounds are invalid data, not evidence that a trial may continue.
    if (subscription.trialEndsAt === null || now >= subscription.trialEndsAt) {
      return false;
    }
  }

  const graceEnd = subscription.gracePeriodEndsAt;
  const serviceEnd =
    graceEnd !== null && graceEnd > subscription.currentPeriodEnd ? graceEnd : subscription.currentPeriodEnd;

  return now < serviceEnd;
}

/**
 * Tenant suspension wins over any subscription state. A business that requires a subscription and
 * has none is refused (fail-closed); only legacy tenants without one remain unmetered.
 */
export function evaluateTenantService(entitlement: TenantEntitlement, now: Date): ServiceDecision {
  if (entitlement.businessStatus !== 'active') {
    return { allowed: false, error: tenantSuspendedError() };
  }

  if (entitlement.subscription === null) {
    if (entitlement.subscriptionRequired) {
      return { allowed: false, error: subscriptionInactiveError() };
    }
    return { allowed: true, subscription: null };
  }

  if (!isSubscriptionServiceable(entitlement.subscription, now)) {
    return { allowed: false, error: subscriptionInactiveError() };
  }

  return { allowed: true, subscription: entitlement.subscription };
}

/** Throws the decision's error, or returns the (possibly null) serviceable subscription. */
export function assertTenantService(entitlement: TenantEntitlement, now: Date): SubscriptionEntitlement | null {
  const decision = evaluateTenantService(entitlement, now);

  if (!decision.allowed) {
    throw decision.error;
  }

  return decision.subscription;
}

/** True when another active installation would exceed the plan's widget limit. */
export function exceedsWidgetLimit(widgetLimit: number | null, activeInstallationCount: number): boolean {
  return widgetLimit !== null && activeInstallationCount >= widgetLimit;
}
