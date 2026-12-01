import type { Request, Response } from 'express';
import { validateUuid } from '../auth/auth.validation.js';
import {
  activatePlatformBillingPlan,
  cancelPlatformSubscription,
  changePlatformSubscriptionPlan,
  createPlatformBillingPlan,
  createPlatformBillingSubscription,
  deactivatePlatformBillingPlan,
  extendPlatformSubscription,
  getPlatformBillingInvoiceDetail,
  getPlatformBillingInvoices,
  getPlatformBillingOverview,
  getPlatformBillingPaymentDetail,
  getPlatformBillingPayments,
  getPlatformBillingPlanDetail,
  getPlatformBillingPlans,
  getPlatformBillingSubscriptionDetail,
  getPlatformBillingSubscriptions,
  reactivatePlatformSubscription,
  suspendPlatformSubscription,
  updatePlatformBillingPlan,
} from './billing.service.js';
import {
  validateChangePlanBody,
  validateCreatePlanBody,
  validateCreateSubscriptionBody,
  validateExtendSubscriptionBody,
  validateListInvoicesQuery,
  validateListPaymentsQuery,
  validateListPlansQuery,
  validateListSubscriptionsQuery,
  validateUpdatePlanBody,
} from './billing.validation.js';
import {
  validateOptionalReasonBody,
  validateRequiredReasonBody,
} from './platform-admin.validation.js';
import { getRuntimePlatformSetting } from './settings.service.js';
import { HttpError } from '../../utils/http-error.js';

export async function billingOverviewHandler(_req: Request, res: Response): Promise<void> {
  const overview = await getPlatformBillingOverview();
  res.set('Cache-Control', 'no-store');
  res.status(200).json(overview);
}

export async function listBillingPlansHandler(req: Request, res: Response): Promise<void> {
  const query = validateListPlansQuery(req.query);
  const result = await getPlatformBillingPlans(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getBillingPlanDetailHandler(req: Request, res: Response): Promise<void> {
  const planId = validateUuid(req.params.planId, 'planId');
  const plan = await getPlatformBillingPlanDetail(planId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ plan });
}

export async function createBillingPlanHandler(req: Request, res: Response): Promise<void> {
  const body = validateCreatePlanBody(req.body);
  const result = await createPlatformBillingPlan({
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(201).json(result);
}

export async function updateBillingPlanHandler(req: Request, res: Response): Promise<void> {
  const planId = validateUuid(req.params.planId, 'planId');
  const { reason, ...updates } = validateUpdatePlanBody(req.body);
  const result = await updatePlatformBillingPlan({
    planId,
    updates,
    reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function activateBillingPlanHandler(req: Request, res: Response): Promise<void> {
  const planId = validateUuid(req.params.planId, 'planId');
  const body = validateOptionalReasonBody(req.body);
  const result = await activatePlatformBillingPlan({
    planId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function deactivateBillingPlanHandler(req: Request, res: Response): Promise<void> {
  const planId = validateUuid(req.params.planId, 'planId');
  const body = validateRequiredReasonBody(req.body);
  const result = await deactivatePlatformBillingPlan({
    planId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listBillingSubscriptionsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListSubscriptionsQuery(req.query);
  const result = await getPlatformBillingSubscriptions(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getBillingSubscriptionDetailHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const subscription = await getPlatformBillingSubscriptionDetail(subscriptionId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ subscription });
}

export async function createBillingSubscriptionHandler(req: Request, res: Response): Promise<void> {
  const body = validateCreateSubscriptionBody(req.body);
  if (!(await getRuntimePlatformSetting<boolean>('billing', 'subscriptionCreationEnabled'))) {
    throw new HttpError(409, 'SUBSCRIPTION_CREATION_DISABLED', 'New subscription creation is disabled by platform settings.');
  }
  if (body.trialDays > 0 && !(await getRuntimePlatformSetting<boolean>('billing', 'trialAvailabilityEnabled'))) {
    throw new HttpError(409, 'TRIAL_AVAILABILITY_DISABLED', 'Trial availability is disabled by platform settings.');
  }
  const result = await createPlatformBillingSubscription({
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(201).json(result);
}

export async function changeBillingSubscriptionPlanHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const body = validateChangePlanBody(req.body);
  const result = await changePlatformSubscriptionPlan({
    subscriptionId,
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function extendBillingSubscriptionHandler(req: Request, res: Response): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const body = validateExtendSubscriptionBody(req.body);
  const result = await extendPlatformSubscription({
    subscriptionId,
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function cancelBillingSubscriptionHandler(req: Request, res: Response): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const body = validateRequiredReasonBody(req.body);
  const result = await cancelPlatformSubscription({
    subscriptionId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function reactivateBillingSubscriptionHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const body = validateRequiredReasonBody(req.body);
  const result = await reactivatePlatformSubscription({
    subscriptionId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function suspendBillingSubscriptionHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const body = validateRequiredReasonBody(req.body);
  const result = await suspendPlatformSubscription({
    subscriptionId,
    reason: body.reason,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listBillingPaymentsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListPaymentsQuery(req.query);
  const result = await getPlatformBillingPayments(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getBillingPaymentDetailHandler(req: Request, res: Response): Promise<void> {
  const paymentId = validateUuid(req.params.paymentId, 'paymentId');
  const payment = await getPlatformBillingPaymentDetail(paymentId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ payment });
}

export async function listBillingInvoicesHandler(req: Request, res: Response): Promise<void> {
  const query = validateListInvoicesQuery(req.query);
  const result = await getPlatformBillingInvoices(query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getBillingInvoiceDetailHandler(req: Request, res: Response): Promise<void> {
  const invoiceId = validateUuid(req.params.invoiceId, 'invoiceId');
  const invoice = await getPlatformBillingInvoiceDetail(invoiceId);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ invoice });
}

