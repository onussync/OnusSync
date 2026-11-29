import { Router } from 'express';
import { requireAuth, requireCsrf } from '../../middlewares/auth.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  approveBookingHandler,
  getApprovalHandler,
  listApprovalsHandler,
  rejectBookingHandler,
  retryApprovalResumeHandler,
} from './approvals.controller.js';

export const approvalsRouter = Router({ mergeParams: true });

approvalsRouter.use(requireAuth);

approvalsRouter.get('/', requireTenantMembership(['owner', 'operator']), listApprovalsHandler);
approvalsRouter.get('/:approvalId', requireTenantMembership(['owner', 'operator']), getApprovalHandler);
approvalsRouter.post(
  '/:approvalId/approve',
  requireCsrf,
  requireTenantMembership(['owner', 'operator']),
  approveBookingHandler,
);
approvalsRouter.post(
  '/:approvalId/reject',
  requireCsrf,
  requireTenantMembership(['owner', 'operator']),
  rejectBookingHandler,
);
approvalsRouter.post(
  '/:approvalId/resume',
  requireCsrf,
  requireTenantMembership(['owner', 'operator']),
  retryApprovalResumeHandler,
);

