export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'archived'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const SLOT_STATUSES = ['available', 'reserved', 'booked', 'cancelled'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export const BOOKING_STATUSES = [
  'pending_approval',
  'cancelled',
  'expired',
  'denied',
  'confirmed',
] as const;
export type BookingRequestStatus = (typeof BOOKING_STATUSES)[number];

export interface LeadRecord {
  id: string;
  businessId: string;
  locationId: string | null;
  conversationId: string | null;
  contactName: string;
  contactEmail: string | null;
  contactPhone: string | null;
  notes: string | null;
  consentGranted: boolean;
  consentText: string;
  consentedAt: string;
  source: string;
  status: LeadStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AppointmentResource {
  id: string;
  businessId: string;
  locationId: string | null;
  name: string;
  serviceType: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface AppointmentSlot {
  id: string;
  businessId: string;
  locationId: string | null;
  resourceId: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  confirmedCount: number;
  status: SlotStatus;
  createdAt: string;
  updatedAt: string;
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
  createdAt: string;
  updatedAt: string;
}

