import { Router } from 'express';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  handleCreateEndpoint,
  handleGetContract,
  handleGetDelivery,
  handleGetEndpoint,
  handleListDeliveries,
  handleListEndpoints,
  handleRedeliver,
  handleRotateSecret,
  handleUpdateEndpoint,
} from './webhooks.controller.js';

// Mounted under /businesses/:businessId/webhooks (auth + CSRF applied by the parent router).
// Endpoint configuration and secrets are owner-only; operators can observe delivery status.
export const webhooksRouter = Router({ mergeParams: true });

const owner = requireTenantMembership(['owner']);
const staff = requireTenantMembership(['owner', 'operator']);

webhooksRouter.get('/contract', staff, handleGetContract);
webhooksRouter.get('/endpoints', owner, handleListEndpoints);
webhooksRouter.post('/endpoints', owner, handleCreateEndpoint);
webhooksRouter.get('/endpoints/:endpointId', owner, handleGetEndpoint);
webhooksRouter.patch('/endpoints/:endpointId', owner, handleUpdateEndpoint);
webhooksRouter.post('/endpoints/:endpointId/rotate-secret', owner, handleRotateSecret);
webhooksRouter.get('/deliveries', staff, handleListDeliveries);
webhooksRouter.get('/deliveries/:deliveryId', staff, handleGetDelivery);
webhooksRouter.post('/deliveries/:deliveryId/redeliver', owner, handleRedeliver);
