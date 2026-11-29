import { Router } from 'express';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  handleCreateLead,
  handleGetLead,
  handleListLeads,
  handleUpdateLead,
} from './leads.controller.js';

export const leadsRouter = Router({ mergeParams: true });

leadsRouter.get('/', requireTenantMembership(['owner', 'operator']), handleListLeads);
leadsRouter.post('/', requireTenantMembership(['owner', 'operator']), handleCreateLead);
leadsRouter.get('/:leadId', requireTenantMembership(['owner', 'operator']), handleGetLead);
leadsRouter.patch('/:leadId', requireTenantMembership(['owner', 'operator']), handleUpdateLead);

