import { Router } from 'express';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import { handleGetAnalyticsSummary } from './analytics.controller.js';

export const analyticsRouter = Router({ mergeParams: true });

// Aggregate counts only (no contact details or message content), so operators may read them.
analyticsRouter.get('/summary', requireTenantMembership(['owner', 'operator']), handleGetAnalyticsSummary);
