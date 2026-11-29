import { Router } from 'express';
import { requireInternalWorkerAuth } from '../../middlewares/internal-auth.js';
import { requireTenantMembership } from '../../middlewares/tenant.js';
import {
  handleCancelBookingRequest,
  handleCreateBookingRequest,
  handleCreateResource,
  handleCreateSlot,
  handleGetBookingRequest,
  handleInternalLookupAvailability,
  handleListBookingRequests,
  handleListResources,
  handleListSlots,
} from './appointments.controller.js';

export const appointmentsRouter = Router({ mergeParams: true });

appointmentsRouter.get(
  '/resources',
  requireTenantMembership(['owner', 'operator']),
  handleListResources,
);
appointmentsRouter.post(
  '/resources',
  requireTenantMembership(['owner']),
  handleCreateResource,
);

appointmentsRouter.get(
  '/slots',
  requireTenantMembership(['owner', 'operator']),
  handleListSlots,
);
appointmentsRouter.post(
  '/slots',
  requireTenantMembership(['owner']),
  handleCreateSlot,
);

appointmentsRouter.get(
  '/bookings',
  requireTenantMembership(['owner', 'operator']),
  handleListBookingRequests,
);
appointmentsRouter.post(
  '/bookings',
  requireTenantMembership(['owner', 'operator']),
  handleCreateBookingRequest,
);
appointmentsRouter.get(
  '/bookings/:bookingId',
  requireTenantMembership(['owner', 'operator']),
  handleGetBookingRequest,
);
appointmentsRouter.post(
  '/bookings/:bookingId/cancel',
  requireTenantMembership(['owner', 'operator']),
  handleCancelBookingRequest,
);

export const internalAppointmentsRouter = Router();

internalAppointmentsRouter.post(
  '/availability',
  requireInternalWorkerAuth('appointments:read'),
  handleInternalLookupAvailability,
);

