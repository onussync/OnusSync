import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import {
  createApprovalForBooking,
  insertApprovalAuditEvent,
} from '../approvals/approvals.repository.js';
import type {
  AppointmentResource,
  AppointmentSlot,
  BookingRequest,
  CreateBookingRequestInput,
  CreateResourceInput,
  CreateSlotInput,
  InternalAvailabilityQuery,
  InternalAvailabilitySlot,
  ListBookingsQuery,
  ListSlotsQuery,
} from './appointments.types.js';

interface ResourceRow {
  id: string;
  business_id: string;
  location_id: string | null;
  name: string;
  service_type: string;
  status: AppointmentResource['status'];
  created_at: Date;
  updated_at: Date;
}

interface SlotRow {
  id: string;
  business_id: string;
  location_id: string | null;
  resource_id: string;
  starts_at: Date;
  ends_at: Date;
  capacity: number;
  confirmed_count: number;
  status: AppointmentSlot['status'];
  created_at: Date;
  updated_at: Date;
}

interface BookingRow {
  id: string;
  business_id: string;
  location_id: string | null;
  resource_id: string;
  slot_id: string;
  lead_id: string | null;
  conversation_id: string | null;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  notes: string | null;
  consent_granted: boolean;
  status: BookingRequest['status'];
  idempotency_key: string | null;
  request_hash: string | null;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const BOOKING_COLUMNS = `
  id, business_id, location_id, resource_id, slot_id, lead_id, conversation_id,
  customer_name, customer_email, customer_phone, notes, consent_granted,
  status, idempotency_key, request_hash, created_by_user_id, created_at, updated_at
`;

function mapResource(row: ResourceRow): AppointmentResource {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    name: row.name,
    serviceType: row.service_type,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSlot(row: SlotRow): AppointmentSlot {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    resourceId: row.resource_id,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    capacity: row.capacity,
    confirmedCount: row.confirmed_count,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBooking(row: BookingRow): BookingRequest {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    resourceId: row.resource_id,
    slotId: row.slot_id,
    leadId: row.lead_id,
    conversationId: row.conversation_id,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    notes: row.notes,
    consentGranted: row.consent_granted,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createAppointmentResource(
  businessId: string,
  input: CreateResourceInput,
): Promise<AppointmentResource> {
  if (input.locationId !== null) {
    const loc = await postgresPool.query<{ archived_at: Date | null }>(
      `SELECT archived_at FROM business_locations WHERE business_id = $1 AND id = $2`,
      [businessId, input.locationId],
    );
    const locRow = loc.rows[0];
    if (!locRow) {
      throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
    }
    if (locRow.archived_at !== null) {
      throw new HttpError(409, 'LOCATION_ARCHIVED', 'Cannot create resource for an archived location.');
    }
  }

  try {
    const res = await postgresPool.query<ResourceRow>(
      `INSERT INTO appointment_resources (business_id, location_id, name, service_type)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [businessId, input.locationId, input.name, input.serviceType],
    );
    return mapResource(res.rows[0]!);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new HttpError(409, 'RESOURCE_NAME_CONFLICT', 'An active resource with this name already exists.');
    }
    throw error;
  }
}

export async function listAppointmentResources(businessId: string): Promise<AppointmentResource[]> {
  const res = await postgresPool.query<ResourceRow>(
    `SELECT * FROM appointment_resources WHERE business_id = $1 ORDER BY name ASC`,
    [businessId],
  );
  return res.rows.map(mapResource);
}

export async function createAppointmentSlot(
  businessId: string,
  input: CreateSlotInput,
): Promise<AppointmentSlot> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    const resRow = await client.query<{
      id: string;
      location_id: string | null;
      status: string;
    }>(
      `SELECT id, location_id, status
       FROM appointment_resources
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [businessId, input.resourceId],
    );
    const resourceRow = resRow.rows[0];
    if (!resourceRow) {
      throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Appointment resource not found.');
    }
    if (resourceRow.status !== 'active') {
      throw new HttpError(409, 'RESOURCE_ARCHIVED', 'Cannot create slots for an archived resource.');
    }

    const overlap = await client.query<{ id: string }>(
      `SELECT id
       FROM appointment_slots
       WHERE business_id = $1
         AND resource_id = $2
         AND status <> 'cancelled'
         AND starts_at < $4
         AND ends_at > $3
       LIMIT 1`,
      [businessId, input.resourceId, input.startsAt, input.endsAt],
    );
    if (overlap.rows.length > 0) {
      throw new HttpError(
        409,
        'SLOT_CONFLICT',
        'An active slot already overlaps this time window for the resource.',
      );
    }

    const inserted = await client.query<SlotRow>(
      `INSERT INTO appointment_slots (business_id, location_id, resource_id, starts_at, ends_at, capacity)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        businessId,
        resourceRow.location_id,
        input.resourceId,
        input.startsAt,
        input.endsAt,
        input.capacity,
      ],
    );

    await client.query('COMMIT');
    return mapSlot(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if ((error as { code?: string }).code === '23505') {
      throw new HttpError(409, 'SLOT_CONFLICT', 'A slot already exists for this resource and window.');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listAppointmentSlots(
  businessId: string,
  query: ListSlotsQuery,
): Promise<AppointmentSlot[]> {
  const conditions: string[] = ['business_id = $1'];
  const params: unknown[] = [businessId];

  if (query.resourceId !== undefined) {
    params.push(query.resourceId);
    conditions.push(`resource_id = $${params.length}`);
  }
  if (query.locationId !== undefined) {
    params.push(query.locationId);
    conditions.push(`location_id = $${params.length}`);
  }
  if (query.status !== undefined) {
    params.push(query.status);
    conditions.push(`status = $${params.length}`);
  }
  if (query.from !== undefined) {
    params.push(query.from);
    conditions.push(`ends_at >= $${params.length}`);
  }
  if (query.to !== undefined) {
    params.push(query.to);
    conditions.push(`starts_at <= $${params.length}`);
  }

  const res = await postgresPool.query<SlotRow>(
    `SELECT * FROM appointment_slots
     WHERE ${conditions.join(' AND ')}
     ORDER BY starts_at ASC, id ASC`,
    params,
  );
  return res.rows.map(mapSlot);
}

export async function createPendingBookingRequest(
  businessId: string,
  /** Staff requester, or null for a visitor's consented tool proposal (approval still required). */
  userId: string | null,
  input: CreateBookingRequestInput,
  approvalBinding?: {
    threadId?: string | null | undefined;
    workflowRunId?: string | null | undefined;
    interruptId?: string | null | undefined;
  },
): Promise<{ bookingRequest: BookingRequest; replayed: boolean }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    if (input.idempotencyKey !== null) {
      const existing = await client.query<BookingRow>(
        `SELECT ${BOOKING_COLUMNS}
         FROM booking_requests
         WHERE business_id = $1 AND idempotency_key = $2`,
        [businessId, input.idempotencyKey],
      );
      const row = existing.rows[0];
      if (row) {
        if (row.request_hash !== input.requestHash) {
          throw new HttpError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency-Key was already used with a different booking request payload.',
          );
        }
        await client.query('COMMIT');
        return { bookingRequest: mapBooking(row), replayed: true };
      }
    }

    const slotRes = await client.query<SlotRow>(
      `SELECT *
       FROM appointment_slots
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [businessId, input.slotId],
    );
    const slot = slotRes.rows[0];
    if (!slot) {
      throw new HttpError(404, 'SLOT_NOT_FOUND', 'Appointment slot not found.');
    }
    if (slot.status !== 'available') {
      throw new HttpError(409, 'SLOT_UNAVAILABLE', 'Appointment slot is not available.');
    }
    if (slot.starts_at.getTime() <= Date.now()) {
      throw new HttpError(409, 'SLOT_IN_PAST', 'Cannot request a booking for a past slot.');
    }

    if (input.leadId !== null) {
      const leadCheck = await client.query<{ id: string }>(
        `SELECT id FROM leads WHERE business_id = $1 AND id = $2`,
        [businessId, input.leadId],
      );
      if (leadCheck.rows.length === 0) {
        throw new HttpError(404, 'LEAD_NOT_FOUND', 'Lead not found.');
      }
    }

    if (input.conversationId !== null) {
      const convCheck = await client.query<{ id: string }>(
        `SELECT id FROM conversations WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [businessId, input.conversationId],
      );
      if (convCheck.rows.length === 0) {
        throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      }
    }

    // Step 07.02 always creates requests in 'pending_approval'; final booking confirmation is deferred to Phase 08.
    const inserted = await client.query<BookingRow>(
      `INSERT INTO booking_requests (
         business_id, location_id, resource_id, slot_id, lead_id, conversation_id,
         customer_name, customer_email, customer_phone, notes, consent_granted,
         status, idempotency_key, request_hash, created_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending_approval', $12, $13, $14)
       RETURNING ${BOOKING_COLUMNS}`,
      [
        businessId,
        slot.location_id,
        slot.resource_id,
        slot.id,
        input.leadId,
        input.conversationId,
        input.customerName,
        input.customerEmail,
        input.customerPhone,
        input.notes,
        input.consentGranted,
        input.idempotencyKey,
        input.requestHash,
        userId,
      ],
    );

    const insertedRow = inserted.rows[0]!;
    await createApprovalForBooking(
      {
        businessId,
        locationId: slot.location_id,
        conversationId: input.conversationId,
        bookingId: insertedRow.id,
        slotId: slot.id,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        consentGranted: input.consentGranted,
        requestedByUserId: userId,
        threadId: approvalBinding?.threadId ?? null,
        workflowRunId: approvalBinding?.workflowRunId ?? null,
        interruptId: approvalBinding?.interruptId ?? null,
      },
      client,
    );

    await client.query('COMMIT');
    return { bookingRequest: mapBooking(insertedRow), replayed: false };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if ((error as { code?: string }).code === '23505') {
      throw new HttpError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'Idempotency-Key was already used for another booking request.',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listBookingRequests(
  businessId: string,
  query: ListBookingsQuery,
): Promise<{ bookingRequests: BookingRequest[]; total: number }> {
  const conditions: string[] = ['business_id = $1'];
  const params: unknown[] = [businessId];

  if (query.status !== undefined) {
    params.push(query.status);
    conditions.push(`status = $${params.length}`);
  }
  if (query.slotId !== undefined) {
    params.push(query.slotId);
    conditions.push(`slot_id = $${params.length}`);
  }

  const whereClause = conditions.join(' AND ');
  const countRes = await postgresPool.query<{ total: string }>(
    `SELECT count(*) AS total FROM booking_requests WHERE ${whereClause}`,
    params,
  );

  params.push(query.limit, query.offset);
  const rowsRes = await postgresPool.query<BookingRow>(
    `SELECT ${BOOKING_COLUMNS}
     FROM booking_requests
     WHERE ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    bookingRequests: rowsRes.rows.map(mapBooking),
    total: Number(countRes.rows[0]?.total ?? 0),
  };
}

export async function getBookingRequestById(
  businessId: string,
  bookingId: string,
): Promise<BookingRequest> {
  const res = await postgresPool.query<BookingRow>(
    `SELECT ${BOOKING_COLUMNS}
     FROM booking_requests
     WHERE business_id = $1 AND id = $2`,
    [businessId, bookingId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new HttpError(404, 'BOOKING_REQUEST_NOT_FOUND', 'Booking request not found.');
  }
  return mapBooking(row);
}

export async function cancelPendingBookingRequest(
  businessId: string,
  bookingId: string,
  actorUserId: string | null = null,
): Promise<BookingRequest> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    const bookingRes = await client.query<BookingRow>(
      `SELECT ${BOOKING_COLUMNS}
       FROM booking_requests
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [businessId, bookingId],
    );
    const existing = bookingRes.rows[0];
    if (!existing) {
      throw new HttpError(404, 'BOOKING_REQUEST_NOT_FOUND', 'Booking request not found.');
    }
    if (existing.status !== 'pending_approval' && existing.status !== 'confirmed') {
      throw new HttpError(
        409,
        'BOOKING_NOT_PENDING',
        'Only pending_approval or confirmed booking requests can be cancelled.',
      );
    }

    if (existing.status === 'confirmed') {
      const slotRes = await client.query<{
        id: string;
        capacity: number;
        confirmed_count: number;
        status: string;
      }>(
        `SELECT id, capacity, confirmed_count, status
         FROM appointment_slots
         WHERE business_id = $1 AND id = $2
         FOR UPDATE`,
        [businessId, existing.slot_id],
      );
      const slot = slotRes.rows[0];
      if (slot && slot.confirmed_count > 0) {
        const nextCount = slot.confirmed_count - 1;
        const nextStatus =
          slot.status === 'booked' && nextCount < slot.capacity ? 'available' : slot.status;
        await client.query(
          `UPDATE appointment_slots
           SET confirmed_count = $3, status = $4
           WHERE business_id = $1 AND id = $2`,
          [businessId, slot.id, nextCount, nextStatus],
        );
      }
    }

    const updatedRes = await client.query<BookingRow>(
      `UPDATE booking_requests
       SET status = 'cancelled'
       WHERE business_id = $1 AND id = $2
       RETURNING ${BOOKING_COLUMNS}`,
      [businessId, bookingId],
    );

    const cancelledApprovals = await client.query<{ id: string }>(
      `UPDATE approval_requests
       SET status = 'cancelled'
       WHERE business_id = $1
         AND target_resource_type = 'booking_request'
         AND target_resource_id = $2
         AND status = 'pending'
       RETURNING id`,
      [businessId, bookingId],
    );
    for (const appRow of cancelledApprovals.rows) {
      await insertApprovalAuditEvent(client, {
        businessId,
        approvalId: appRow.id,
        eventType: 'cancelled',
        actorUserId,
        previousStatus: 'pending',
        newStatus: 'cancelled',
        metadata: { bookingId },
      });
    }

    await client.query('COMMIT');
    return mapBooking(updatedRes.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function queryInternalAvailability(
  query: InternalAvailabilityQuery,
): Promise<InternalAvailabilitySlot[]> {
  if (query.locationId !== undefined) {
    const loc = await postgresPool.query<{ id: string }>(
      `SELECT id FROM business_locations
       WHERE business_id = $1 AND id = $2 AND archived_at IS NULL`,
      [query.businessId, query.locationId],
    );
    if (loc.rows.length === 0) {
      throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
    }
  }

  if (query.resourceId !== undefined) {
    const resCheck = await postgresPool.query<{ id: string }>(
      `SELECT id FROM appointment_resources
       WHERE business_id = $1 AND id = $2 AND status = 'active'`,
      [query.businessId, query.resourceId],
    );
    if (resCheck.rows.length === 0) {
      throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Appointment resource not found.');
    }
  }

  const conditions: string[] = [
    's.business_id = $1',
    `s.status = 'available'`,
    's.starts_at > CURRENT_TIMESTAMP',
    `r.status = 'active'`,
  ];
  const params: unknown[] = [query.businessId];

  if (query.locationId !== undefined) {
    params.push(query.locationId);
    conditions.push(`s.location_id = $${params.length}`);
  }
  if (query.resourceId !== undefined) {
    params.push(query.resourceId);
    conditions.push(`s.resource_id = $${params.length}`);
  }
  if (query.serviceType !== undefined) {
    params.push(query.serviceType);
    conditions.push(`lower(r.service_type) = lower($${params.length})`);
  }
  if (query.from !== undefined) {
    params.push(query.from);
    conditions.push(`s.ends_at >= $${params.length}`);
  }
  if (query.to !== undefined) {
    params.push(query.to);
    conditions.push(`s.starts_at <= $${params.length}`);
  }

  params.push(query.limit);
  const res = await postgresPool.query<{
    slot_id: string;
    business_id: string;
    location_id: string | null;
    resource_id: string;
    resource_name: string;
    service_type: string;
    starts_at: Date;
    ends_at: Date;
    capacity: number;
  }>(
    `SELECT
       s.id AS slot_id,
       s.business_id,
       s.location_id,
       s.resource_id,
       r.name AS resource_name,
       r.service_type,
       s.starts_at,
       s.ends_at,
       s.capacity
     FROM appointment_slots s
     JOIN appointment_resources r
       ON r.business_id = s.business_id AND r.id = s.resource_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY s.starts_at ASC, s.id ASC
     LIMIT $${params.length}`,
    params,
  );

  return res.rows.map((row) => ({
    slotId: row.slot_id,
    businessId: row.business_id,
    locationId: row.location_id,
    resourceId: row.resource_id,
    resourceName: row.resource_name,
    serviceType: row.service_type,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    capacity: row.capacity,
  }));
}
