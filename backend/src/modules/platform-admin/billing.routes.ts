import { Router } from 'express';
import {
  activateBillingPlanHandler,
  billingOverviewHandler,
  cancelBillingSubscriptionHandler,
  changeBillingSubscriptionPlanHandler,
  createBillingPlanHandler,
  createBillingSubscriptionHandler,
  deactivateBillingPlanHandler,
  extendBillingSubscriptionHandler,
  getBillingInvoiceDetailHandler,
  getBillingPaymentDetailHandler,
  getBillingPlanDetailHandler,
  getBillingSubscriptionDetailHandler,
  listBillingInvoicesHandler,
  listBillingPaymentsHandler,
  listBillingPlansHandler,
  listBillingSubscriptionsHandler,
  reactivateBillingSubscriptionHandler,
  suspendBillingSubscriptionHandler,
  updateBillingPlanHandler,
} from './billing.controller.js';

export const platformBillingRouter = Router();

platformBillingRouter.get('/overview', billingOverviewHandler);

platformBillingRouter.get('/plans', listBillingPlansHandler);
platformBillingRouter.get('/plans/:planId', getBillingPlanDetailHandler);
platformBillingRouter.post('/plans', createBillingPlanHandler);
platformBillingRouter.patch('/plans/:planId', updateBillingPlanHandler);
platformBillingRouter.post('/plans/:planId/activate', activateBillingPlanHandler);
platformBillingRouter.post('/plans/:planId/deactivate', deactivateBillingPlanHandler);

platformBillingRouter.get('/subscriptions', listBillingSubscriptionsHandler);
platformBillingRouter.get('/subscriptions/:subscriptionId', getBillingSubscriptionDetailHandler);
platformBillingRouter.post('/subscriptions', createBillingSubscriptionHandler);
platformBillingRouter.post('/subscriptions/:subscriptionId/change-plan', changeBillingSubscriptionPlanHandler);
platformBillingRouter.post('/subscriptions/:subscriptionId/extend', extendBillingSubscriptionHandler);
platformBillingRouter.post('/subscriptions/:subscriptionId/cancel', cancelBillingSubscriptionHandler);
platformBillingRouter.post('/subscriptions/:subscriptionId/reactivate', reactivateBillingSubscriptionHandler);
platformBillingRouter.post('/subscriptions/:subscriptionId/suspend', suspendBillingSubscriptionHandler);

platformBillingRouter.get('/payments', listBillingPaymentsHandler);
platformBillingRouter.get('/payments/:paymentId', getBillingPaymentDetailHandler);

platformBillingRouter.get('/invoices', listBillingInvoicesHandler);
platformBillingRouter.get('/invoices/:invoiceId', getBillingInvoiceDetailHandler);

