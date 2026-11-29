import { apiRequest, ApiClientError } from '../../services/api/client.ts';
import type { UserMembershipSummary } from '../auth/types.ts';
import {
  BOOKING_STATUSES,
  LEAD_STATUSES,
  SLOT_STATUSES,
  type AppointmentResource,
  type AppointmentSlot,
  type BookingRequest,
  type LeadRecord,
  type LeadStatus,
} from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function invalid(message: string): never {
  throw new ApiClientError({
    status: 502,
    code: 'INVALID_OPERATIONS_RESPONSE',
    message,
  });
}

function isLead(v: unknown, businessId: string): v is LeadRecord {
  return (
    isRecord(v) &&
    v.businessId === businessId &&
    typeof v.id === 'string' &&
    typeof v.contactName === 'string' &&
    typeof v.consentGranted === 'boolean' &&
    typeof v.consentText === 'string' &&
    LEAD_STATUSES.includes(v.status as LeadStatus) &&
    typeof v.createdAt === 'string'
  );
}

function isResource(v: unknown, businessId: string): v is AppointmentResource {
  return (
    isRecord(v) &&
    v.businessId === businessId &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.serviceType === 'string' &&
    (v.status === 'active' || v.status === 'archived')
  );
}

function isSlot(v: unknown, businessId: string): v is AppointmentSlot {
  return (
    isRecord(v) &&
    v.businessId === businessId &&
    typeof v.id === 'string' &&
    typeof v.resourceId === 'string' &&
    typeof v.startsAt === 'string' &&
    typeof v.endsAt === 'string' &&
    typeof v.capacity === 'number' &&
    (v.confirmedCount === undefined || typeof v.confirmedCount === 'number') &&
    SLOT_STATUSES.includes(v.status as AppointmentSlot['status'])
  );
}

function isBooking(v: unknown, businessId: string): v is BookingRequest {
  return (
    isRecord(v) &&
    v.businessId === businessId &&
    typeof v.id === 'string' &&
    typeof v.slotId === 'string' &&
    typeof v.customerName === 'string' &&
    typeof v.consentGranted === 'boolean' &&
    BOOKING_STATUSES.includes(v.status as BookingRequest['status'])
  );
}

export class OperationsApi {
  private membership: UserMembershipSummary;
  private signal: AbortSignal;

  constructor(membership: UserMembershipSummary, signal: AbortSignal) {
    this.membership = membership;
    this.signal = signal;
  }

  private get businessId(): string {
    if (!this.membership.businessId || !['owner', 'operator'].includes(this.membership.role)) {
      throw new Error('No authorized workspace.');
    }
    return this.membership.businessId;
  }

  private assertOwner(): void {
    if (this.membership.role !== 'owner') {
      throw new ApiClientError({
        status: 403,
        code: 'INSUFFICIENT_PERMISSIONS',
        message: 'Only owners can manage appointment resources and slots.',
      });
    }
  }

  async listLeads(status?: LeadStatus): Promise<LeadRecord[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}&limit=50` : '?limit=50';
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/leads${qs}`,
      { signal: this.signal },
    );
    if (!isRecord(r) || r.businessId !== this.businessId || !Array.isArray(r.leads)) {
      invalid('Invalid leads response.');
    }
    if (!r.leads.every((item) => isLead(item, this.businessId))) {
      invalid('Invalid lead item in response.');
    }
    return r.leads;
  }

  async createLead(
    payload: {
      contactName: string;
      contactEmail?: string;
      contactPhone?: string;
      locationId?: string | null;
      notes?: string;
      consentGranted: true;
      consentText: string;
    },
    idempotencyKey: string,
  ): Promise<LeadRecord> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/leads`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: payload,
        signal: this.signal,
      },
    );
    if (!isRecord(r) || !isLead(r.lead, this.businessId)) {
      invalid('Invalid created lead response.');
    }
    return r.lead;
  }

  async updateLead(leadId: string, body: { status?: LeadStatus; notes?: string | null }): Promise<LeadRecord> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/leads/${encodeURIComponent(leadId)}`,
      { method: 'PATCH', body, signal: this.signal },
    );
    if (!isRecord(r) || !isLead(r.lead, this.businessId)) {
      invalid('Invalid updated lead response.');
    }
    return r.lead;
  }

  async listResources(): Promise<AppointmentResource[]> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/resources`,
      { signal: this.signal },
    );
    if (!isRecord(r) || r.businessId !== this.businessId || !Array.isArray(r.resources)) {
      invalid('Invalid resources response.');
    }
    if (!r.resources.every((item) => isResource(item, this.businessId))) {
      invalid('Invalid resource item.');
    }
    return r.resources;
  }

  async createResource(payload: {
    name: string;
    serviceType: string;
    locationId?: string | null;
  }): Promise<AppointmentResource> {
    this.assertOwner();
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/resources`,
      { method: 'POST', body: payload, signal: this.signal },
    );
    if (!isRecord(r) || !isResource(r.resource, this.businessId)) {
      invalid('Invalid created resource response.');
    }
    return r.resource;
  }

  async listSlots(): Promise<AppointmentSlot[]> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/slots`,
      { signal: this.signal },
    );
    if (!isRecord(r) || r.businessId !== this.businessId || !Array.isArray(r.slots)) {
      invalid('Invalid slots response.');
    }
    if (!r.slots.every((item) => isSlot(item, this.businessId))) {
      invalid('Invalid slot item.');
    }
    return r.slots;
  }

  async createSlot(payload: {
    resourceId: string;
    startsAt: string;
    endsAt: string;
    capacity: number;
  }): Promise<AppointmentSlot> {
    this.assertOwner();
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/slots`,
      { method: 'POST', body: payload, signal: this.signal },
    );
    if (!isRecord(r) || !isSlot(r.slot, this.businessId)) {
      invalid('Invalid created slot response.');
    }
    return r.slot;
  }

  async listBookings(): Promise<BookingRequest[]> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/bookings?limit=50`,
      { signal: this.signal },
    );
    if (!isRecord(r) || r.businessId !== this.businessId || !Array.isArray(r.bookingRequests)) {
      invalid('Invalid booking requests response.');
    }
    if (!r.bookingRequests.every((item) => isBooking(item, this.businessId))) {
      invalid('Invalid booking request item.');
    }
    return r.bookingRequests;
  }

  async createBookingRequest(
    payload: {
      slotId: string;
      leadId?: string | null;
      customerName: string;
      customerEmail?: string;
      customerPhone?: string;
      notes?: string;
      consentGranted: true;
    },
    idempotencyKey: string,
  ): Promise<BookingRequest> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/bookings`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: payload,
        signal: this.signal,
      },
    );
    if (!isRecord(r) || !isBooking(r.bookingRequest, this.businessId)) {
      invalid('Invalid created booking request response.');
    }
    return r.bookingRequest;
  }

  async cancelBooking(bookingId: string): Promise<BookingRequest> {
    const r = await apiRequest<unknown>(
      `/businesses/${encodeURIComponent(this.businessId)}/appointments/bookings/${encodeURIComponent(bookingId)}/cancel`,
      { method: 'POST', body: {}, signal: this.signal },
    );
    if (!isRecord(r) || !isBooking(r.bookingRequest, this.businessId)) {
      invalid('Invalid cancelled booking request response.');
    }
    return r.bookingRequest;
  }
}

