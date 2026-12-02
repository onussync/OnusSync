import { Router } from 'express';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import { handleGetTenantUsage } from '../usage-reporting/usage-reporting.controller.js';
import { handleGetAnalyticsSummary } from './analytics.controller.js';

export const analyticsRouter = Router({ mergeParams: true });

// Aggregate counts only (no contact details or message content), so operators may read them.
analyticsRouter.get('/summary', requireTenantMembership(['owner', 'operator']), handleGetAnalyticsSummary);

// Mobile 09: shared-allowance usage by channel (widget, mobile, total) for the current billing period.
analyticsRouter.get('/usage', requireTenantMembership(['owner', 'operator']), handleGetTenantUsage);
