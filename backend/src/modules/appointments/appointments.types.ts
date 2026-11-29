export const RESOURCE_STATUSES = ['active', 'archived'] as const;
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

export const SLOT_STATUSES = ['available', 'reserved', 'booked', 'cancelled'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export const BOOKING_REQUEST_STATUSES = [
  'pending_approval',
  'cancelled',
  'expired',
  'denied',
  'confirmed',
] as const;
export type BookingRequestStatus = (typeof BOOKING_REQUEST_STATUSES)[number];

export interface AppointmentResource {
  id: string;
  businessId: string;
  locationId: string | null;
  name: string;
  serviceType: string;
  status: ResourceStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface AppointmentSlot {
  id: string;
  businessId: string;
  locationId: string | null;
  resourceId: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  confirmedCount: number;
  status: SlotStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface BookingRequest {
  id: string;
  businessId: string;
  locationId: string | null;
  resourceId: string;
  slotId: string;
  leadId: string | null;
  conversationId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  notes: string | null;
  consentGranted: boolean;
  status: BookingRequestStatus;
  idempotencyKey: string | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateResourceInput {
  locationId: string | null;
  name: string;
  serviceType: string;
}

export interface CreateSlotInput {
  resourceId: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
}

export interface ListSlotsQuery {
  resourceId?: string | undefined;
  locationId?: string | undefined;
  status?: SlotStatus | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
}

export interface CreateBookingRequestInput {
  slotId: string;
  leadId: string | null;
  conversationId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  notes: string | null;
  consentGranted: true;
  idempotencyKey: string | null;
  requestHash: string;
}

export interface ListBookingsQuery {
  status?: BookingRequestStatus | undefined;
  slotId?: string | undefined;
  limit: number;
  offset: number;
}

export interface InternalAvailabilityQuery {
  businessId: string;
  locationId?: string | undefined;
  resourceId?: string | undefined;
  serviceType?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
}

export interface InternalAvailabilitySlot {
  slotId: string;
  businessId: string;
  locationId: string | null;
  resourceId: string;
  resourceName: string;
  serviceType: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
}
