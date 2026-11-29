import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import {
  cancelPendingBookingRequest,
  createAppointmentResource,
  createAppointmentSlot,
  createPendingBookingRequest,
  getBookingRequestById,
  listAppointmentResources,
  listAppointmentSlots,
  listBookingRequests,
  queryInternalAvailability,
} from './appointments.repository.js';
import type {
  AppointmentResource,
  AppointmentSlot,
  BookingRequest,
} from './appointments.types.js';
import {
  validateCreateBookingRequestInput,
  validateCreateResourceInput,
  validateCreateSlotInput,
  validateInternalAvailabilityQuery,
  validateListBookingsQuery,
  validateListSlotsQuery,
} from './appointments.validation.js';

function requireVerifiedAuth(req: Request) {
  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }
  return req.auth;
}

function requireVerifiedTenant(req: Request) {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }
  return req.tenant;
}

function serializeResource(r: AppointmentResource) {
  return {
    id: r.id,
    businessId: r.businessId,
    locationId: r.locationId,
    name: r.name,
    serviceType: r.serviceType,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function serializeSlot(s: AppointmentSlot) {
  return {
    id: s.id,
    businessId: s.businessId,
    locationId: s.locationId,
    resourceId: s.resourceId,
    startsAt: s.startsAt.toISOString(),
    endsAt: s.endsAt.toISOString(),
    capacity: s.capacity,
    confirmedCount: s.confirmedCount,
    status: s.status,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

function serializeBooking(b: BookingRequest) {
  return {
    id: b.id,
    businessId: b.businessId,
    locationId: b.locationId,
    resourceId: b.resourceId,
    slotId: b.slotId,
    leadId: b.leadId,
    conversationId: b.conversationId,
    customerName: b.customerName,
    customerEmail: b.customerEmail,
    customerPhone: b.customerPhone,
    notes: b.notes,
    consentGranted: b.consentGranted,
    status: b.status,
    idempotencyKey: b.idempotencyKey,
    createdByUserId: b.createdByUserId,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

export async function handleCreateResource(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const input = validateCreateResourceInput(req.body);
  const resource = await createAppointmentResource(tenant.businessId, input);

  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({ resource: serializeResource(resource) });
}

export async function handleListResources(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const resources = await listAppointmentResources(tenant.businessId);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    businessId: tenant.businessId,
    resources: resources.map(serializeResource),
  });
}

export async function handleCreateSlot(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const input = validateCreateSlotInput(req.body);
  const slot = await createAppointmentSlot(tenant.businessId, input);

  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({ slot: serializeSlot(slot) });
}

export async function handleListSlots(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const query = validateListSlotsQuery(req.query as Record<string, unknown>);
  const slots = await listAppointmentSlots(tenant.businessId, query);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    businessId: tenant.businessId,
    slots: slots.map(serializeSlot),
  });
}

export async function handleCreateBookingRequest(req: Request, res: Response): Promise<void> {
  const auth = requireVerifiedAuth(req);
  const tenant = requireVerifiedTenant(req);
  const input = validateCreateBookingRequestInput(req.body, req.headers['idempotency-key']);
  const { bookingRequest, replayed } = await createPendingBookingRequest(
    tenant.businessId,
    auth.user.id,
    input,
  );

  res.setHeader('Cache-Control', 'no-store');
  res.status(replayed ? 200 : 201).json({
    bookingRequest: serializeBooking(bookingRequest),
    replayed,
  });
}

export async function handleListBookingRequests(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const query = validateListBookingsQuery(req.query as Record<string, unknown>);
  const result = await listBookingRequests(tenant.businessId, query);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    businessId: tenant.businessId,
    bookingRequests: result.bookingRequests.map(serializeBooking),
    pagination: {
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    },
  });
}

export async function handleGetBookingRequest(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const bookingId = validateUuid(req.params.bookingId, 'bookingId');
  const bookingRequest = await getBookingRequestById(tenant.businessId, bookingId);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ bookingRequest: serializeBooking(bookingRequest) });
}

export async function handleCancelBookingRequest(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const bookingId = validateUuid(req.params.bookingId, 'bookingId');
  const bookingRequest = await cancelPendingBookingRequest(tenant.businessId, bookingId);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ bookingRequest: serializeBooking(bookingRequest) });
}

export async function handleInternalLookupAvailability(req: Request, res: Response): Promise<void> {
  const query = validateInternalAvailabilityQuery(req.body);
  const slots = await queryInternalAvailability(query);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    businessId: query.businessId,
    slots: slots.map((s) => ({
      slotId: s.slotId,
      businessId: s.businessId,
      locationId: s.locationId,
      resourceId: s.resourceId,
      resourceName: s.resourceName,
      serviceType: s.serviceType,
      startsAt: s.startsAt.toISOString(),
      endsAt: s.endsAt.toISOString(),
      capacity: s.capacity,
    })),
  });
}

