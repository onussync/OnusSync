import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { enqueueWebhookEvent } from '../webhooks/webhooks.outbox.js';
import type {
  ApprovalAuditEvent,
  ApprovalRequestRecord,
  ApprovalResumeStatus,
  ApprovalStatus,
  ListApprovalsQuery,
} from './approvals.types.js';

const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

interface ApprovalRow {
  id: string;
  business_id: string;
  location_id: string | null;
  conversation_id: string | null;
  action_type: 'confirm_booking';
  target_resource_type: 'booking_request';
  target_resource_id: string;
  action_version: number;
  argument_hash: string;
  status: ApprovalStatus;
  expires_at: Date;
  requested_by_user_id: string | null;
  decided_by_user_id: string | null;
  decided_at: Date | null;
  decision_reason: string | null;
  thread_id: string | null;
  workflow_run_id: string | null;
  interrupt_id: string | null;
  resume_status: ApprovalResumeStatus;
  resumed_message_id: string | null;
  idempotency_key: string | null;
  created_at: Date;
  updated_at: Date;
}

const APPROVAL_COLUMNS = `
  id, business_id, location_id, conversation_id, action_type, target_resource_type,
  target_resource_id, action_version, argument_hash, status, expires_at,
  requested_by_user_id, decided_by_user_id, decided_at, decision_reason,
  thread_id, workflow_run_id, interrupt_id, resume_status, resumed_message_id,
  idempotency_key, created_at, updated_at
`;

function mapApproval(row: ApprovalRow): ApprovalRequestRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    conversationId: row.conversation_id,
    actionType: row.action_type,
    targetResourceType: row.target_resource_type,
    targetResourceId: row.target_resource_id,
    actionVersion: row.action_version,
    argumentHash: row.argument_hash,
    status: row.status,
    expiresAt: row.expires_at,
    requestedByUserId: row.requested_by_user_id,
    decidedByUserId: row.decided_by_user_id,
    decidedAt: row.decided_at,
    decisionReason: row.decision_reason,
    threadId: row.thread_id,
    workflowRunId: row.workflow_run_id,
    interruptId: row.interrupt_id,
    resumeStatus: row.resume_status,
    resumedMessageId: row.resumed_message_id,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function computeBookingArgumentHash(params: {
  slotId: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  consentGranted: boolean;
}): string {
  const canonical = JSON.stringify({
    slotId: params.slotId,
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    customerPhone: params.customerPhone,
    consentGranted: params.consentGranted,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

async function runInTx<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await postgresPool.connect();
  let failed = true;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    failed = false;
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw error;
  } finally {
    client.release(failed);
  }
}

export async function insertApprovalAuditEvent(
  queryable: Pick<PoolClient, 'query'>,
  params: {
    businessId: string;
    approvalId: string;
    eventType: ApprovalAuditEvent['eventType'];
    actorUserId: string | null;
    previousStatus: string | null;
    newStatus: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await queryable.query(
    `INSERT INTO approval_audit_events (
       business_id, approval_id, event_type, actor_user_id, previous_status, new_status, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      params.businessId,
      params.approvalId,
      params.eventType,
      params.actorUserId,
      params.previousStatus,
      params.newStatus,
      JSON.stringify(params.metadata ?? {}),
    ],
  );
}

export async function createApprovalForBooking(
  params: {
    businessId: string;
    locationId: string | null;
    conversationId: string | null;
    bookingId: string;
    slotId: string;
    customerName: string;
    customerEmail: string | null;
    customerPhone: string | null;
    consentGranted: boolean;
    requestedByUserId: string | null;
    threadId?: string | null;
    workflowRunId?: string | null;
    interruptId?: string | null;
    idempotencyKey?: string | null;
    ttlMs?: number;
  },
  existingClient?: PoolClient,
): Promise<ApprovalRequestRecord> {
  const exec = async (client: Pick<PoolClient, 'query'>): Promise<ApprovalRequestRecord> => {
    const existing = await client.query<ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS}
       FROM approval_requests
       WHERE business_id = $1
         AND target_resource_type = 'booking_request'
         AND target_resource_id = $2
         AND status = 'pending'
       LIMIT 1`,
      [params.businessId, params.bookingId],
    );
    if (existing.rows[0]) {
      return mapApproval(existing.rows[0]);
    }

    const argHash = computeBookingArgumentHash({
      slotId: params.slotId,
      customerName: params.customerName,
      customerEmail: params.customerEmail,
      customerPhone: params.customerPhone,
      consentGranted: params.consentGranted,
    });
    const ttlMs = params.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    const resumeStatus: ApprovalResumeStatus = params.threadId ? 'pending' : 'not_needed';

    const inserted = await client.query<ApprovalRow>(
      `INSERT INTO approval_requests (
         business_id, location_id, conversation_id, action_type,
         target_resource_type, target_resource_id, action_version, argument_hash,
         status, expires_at, requested_by_user_id, thread_id, workflow_run_id,
         interrupt_id, resume_status, idempotency_key
       ) VALUES (
         $1, $2, $3, 'confirm_booking',
         'booking_request', $4, 1, $5,
         'pending', CURRENT_TIMESTAMP + ($6::bigint * INTERVAL '1 millisecond'),
         $7, $8, $9, $10, $11, $12
       )
       RETURNING ${APPROVAL_COLUMNS}`,
      [
        params.businessId,
        params.locationId,
        params.conversationId,
        params.bookingId,
        argHash,
        ttlMs,
        params.requestedByUserId,
        params.threadId ?? null,
        params.workflowRunId ?? null,
        params.interruptId ?? null,
        resumeStatus,
        params.idempotencyKey ?? null,
      ],
    );
    const row = inserted.rows[0];
    if (!row) {
      throw new HttpError(500, 'INTERNAL_ERROR', 'Failed to create approval request.');
    }

    await insertApprovalAuditEvent(client, {
      businessId: params.businessId,
      approvalId: row.id,
      eventType: 'created',
      actorUserId: params.requestedByUserId,
      previousStatus: null,
      newStatus: 'pending',
      metadata: {
        bookingId: params.bookingId,
        slotId: params.slotId,
      },
    });

    return mapApproval(row);
  };

  if (existingClient) {
    return exec(existingClient);
  }
  return runInTx(exec);
}

export async function listApprovalsForTenant(
  businessId: string,
  query: ListApprovalsQuery,
): Promise<{ approvals: ApprovalRequestRecord[]; total: number }> {
  const conditions: string[] = ['business_id = $1'];
  const params: unknown[] = [businessId];

  if (query.status !== undefined) {
    params.push(query.status);
    conditions.push(`status = $${params.length}`);
  }
  if (query.locationId !== undefined) {
    params.push(query.locationId);
    conditions.push(`location_id = $${params.length}`);
  }

  const whereClause = conditions.join(' AND ');
  const countRes = await postgresPool.query<{ total: string }>(
    `SELECT count(*) AS total FROM approval_requests WHERE ${whereClause}`,
    params,
  );

  params.push(query.limit, query.offset);
  const rowsRes = await postgresPool.query<ApprovalRow>(
    `SELECT ${APPROVAL_COLUMNS}
     FROM approval_requests
     WHERE ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    approvals: rowsRes.rows.map(mapApproval),
    total: Number(countRes.rows[0]?.total ?? 0),
  };
}

export async function getApprovalWithAuditForTenant(
  businessId: string,
  approvalId: string,
): Promise<{ approval: ApprovalRequestRecord; auditEvents: ApprovalAuditEvent[] }> {
  const res = await postgresPool.query<ApprovalRow>(
    `SELECT ${APPROVAL_COLUMNS}
     FROM approval_requests
     WHERE business_id = $1 AND id = $2`,
    [businessId, approvalId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new HttpError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found.');
  }

  const auditRes = await postgresPool.query<{
    id: string;
    business_id: string;
    approval_id: string;
    event_type: ApprovalAuditEvent['eventType'];
    actor_user_id: string | null;
    previous_status: string | null;
    new_status: string;
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT id, business_id, approval_id, event_type, actor_user_id, previous_status, new_status, metadata, created_at
     FROM approval_audit_events
     WHERE business_id = $1 AND approval_id = $2
     ORDER BY created_at ASC, id ASC`,
    [businessId, approvalId],
  );

  return {
    approval: mapApproval(row),
    auditEvents: auditRes.rows.map((e) => ({
      id: e.id,
      businessId: e.business_id,
      approvalId: e.approval_id,
      eventType: e.event_type,
      actorUserId: e.actor_user_id,
      previousStatus: e.previous_status,
      newStatus: e.new_status,
      metadata: e.metadata,
      createdAt: e.created_at,
    })),
  };
}

export async function approveBookingTransactional(params: {
  businessId: string;
  approvalId: string;
  actorUserId: string;
  reason?: string | undefined;
  idempotencyKey?: string | null | undefined;
}): Promise<{
  approval: ApprovalRequestRecord;
  bookingId: string;
  bookingStatus: 'confirmed';
  replayed: boolean;
}> {
  return runInTx(async (client) => {
    const appRes = await client.query<ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS}
       FROM approval_requests
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [params.businessId, params.approvalId],
    );
    const approval = appRes.rows[0];
    if (!approval) {
      throw new HttpError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found.');
    }

    if (
      approval.status === 'approved' &&
      params.idempotencyKey &&
      approval.idempotency_key === params.idempotencyKey
    ) {
      return {
        approval: mapApproval(approval),
        bookingId: approval.target_resource_id,
        bookingStatus: 'confirmed' as const,
        replayed: true,
      };
    }

    if (approval.status !== 'pending') {
      throw new HttpError(
        409,
        'APPROVAL_ALREADY_DECIDED',
        `Approval request is already "${approval.status}".`,
      );
    }

    const bookingRes = await client.query<{
      id: string;
      slot_id: string;
      customer_name: string;
      customer_email: string | null;
      customer_phone: string | null;
      consent_granted: boolean;
      status: string;
    }>(
      `SELECT id, slot_id, customer_name, customer_email, customer_phone, consent_granted, status
       FROM booking_requests
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [params.businessId, approval.target_resource_id],
    );
    const booking = bookingRes.rows[0];
    if (!booking) {
      throw new HttpError(404, 'BOOKING_REQUEST_NOT_FOUND', 'Target booking request not found.');
    }

    if (approval.expires_at.getTime() <= Date.now()) {
      await client.query(
        `UPDATE approval_requests SET status = 'expired' WHERE business_id = $1 AND id = $2`,
        [params.businessId, approval.id],
      );
      if (booking.status === 'pending_approval') {
        await client.query(
          `UPDATE booking_requests SET status = 'expired' WHERE business_id = $1 AND id = $2`,
          [params.businessId, booking.id],
        );
      }
      await insertApprovalAuditEvent(client, {
        businessId: params.businessId,
        approvalId: approval.id,
        eventType: 'expired',
        actorUserId: params.actorUserId,
        previousStatus: 'pending',
        newStatus: 'expired',
      });
      // Throw after commit? No: we want the expired status committed! Use a separate error or commit?
      // Actually, if we throw inside runInTx it rolls back! So we return an expired flag and throw outside runInTx.
      return {
        approval: { ...mapApproval(approval), status: 'expired' as ApprovalStatus },
        bookingId: booking.id,
        bookingStatus: 'confirmed' as const,
        replayed: false,
        expiredNow: true,
      } as unknown as {
        approval: ApprovalRequestRecord;
        bookingId: string;
        bookingStatus: 'confirmed';
        replayed: boolean;
      };
    }

    if (booking.status !== 'pending_approval') {
      throw new HttpError(
        409,
        'BOOKING_NOT_PENDING',
        `Booking request is already "${booking.status}".`,
      );
    }

    const currentHash = computeBookingArgumentHash({
      slotId: booking.slot_id,
      customerName: booking.customer_name,
      customerEmail: booking.customer_email,
      customerPhone: booking.customer_phone,
      consentGranted: booking.consent_granted,
    });
    if (currentHash !== approval.argument_hash) {
      throw new HttpError(
        409,
        'APPROVAL_ARGUMENT_MISMATCH',
        'Booking arguments changed after approval request was created.',
      );
    }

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
      [params.businessId, booking.slot_id],
    );
    const slot = slotRes.rows[0];
    if (!slot) {
      throw new HttpError(404, 'SLOT_NOT_FOUND', 'Appointment slot not found.');
    }

    if (
      (slot.status !== 'available' && slot.status !== 'reserved') ||
      slot.confirmed_count >= slot.capacity
    ) {
      throw new HttpError(
        409,
        'SLOT_CAPACITY_EXCEEDED',
        'Appointment slot no longer has available capacity.',
      );
    }

    const nextConfirmed = slot.confirmed_count + 1;
    const nextSlotStatus = nextConfirmed >= slot.capacity ? 'booked' : slot.status;

    await client.query(
      `UPDATE appointment_slots
       SET confirmed_count = $3, status = $4
       WHERE business_id = $1 AND id = $2`,
      [params.businessId, slot.id, nextConfirmed, nextSlotStatus],
    );

    await client.query(
      `UPDATE booking_requests
       SET status = 'confirmed'
       WHERE business_id = $1 AND id = $2`,
      [params.businessId, booking.id],
    );

    // Transactional outbox: booking.confirmed commits atomically with the confirmation.
    await enqueueWebhookEvent(client, {
      businessId: params.businessId,
      eventType: 'booking.confirmed',
      aggregateId: booking.id,
      payload: { bookingId: booking.id, slotId: slot.id, approvalId: approval.id },
    });

    const nextResumeStatus: ApprovalResumeStatus = approval.thread_id ? 'pending' : 'not_needed';
    const updatedApp = await client.query<ApprovalRow>(
      `UPDATE approval_requests
       SET
         status = 'approved',
         decided_by_user_id = $3,
         decided_at = CURRENT_TIMESTAMP,
         decision_reason = $4,
         resume_status = $5,
         idempotency_key = COALESCE($6, idempotency_key)
       WHERE business_id = $1 AND id = $2
       RETURNING ${APPROVAL_COLUMNS}`,
      [
        params.businessId,
        approval.id,
        params.actorUserId,
        params.reason ?? null,
        nextResumeStatus,
        params.idempotencyKey ?? null,
      ],
    );

    await insertApprovalAuditEvent(client, {
      businessId: params.businessId,
      approvalId: approval.id,
      eventType: 'approved',
      actorUserId: params.actorUserId,
      previousStatus: 'pending',
      newStatus: 'approved',
      metadata: {
        bookingId: booking.id,
        slotId: slot.id,
        confirmedCount: nextConfirmed,
        capacity: slot.capacity,
      },
    });

    return {
      approval: mapApproval(updatedApp.rows[0]!),
      bookingId: booking.id,
      bookingStatus: 'confirmed' as const,
      replayed: false,
    };
  }).then((res) => {
    if ((res as { expiredNow?: boolean }).expiredNow) {
      throw new HttpError(409, 'APPROVAL_EXPIRED', 'Approval request has expired.');
    }
    return res;
  });
}

export async function rejectBookingTransactional(params: {
  businessId: string;
  approvalId: string;
  actorUserId: string;
  reason?: string | undefined;
}): Promise<{
  approval: ApprovalRequestRecord;
  bookingId: string;
  bookingStatus: 'denied';
}> {
  return runInTx(async (client) => {
    const appRes = await client.query<ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS}
       FROM approval_requests
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [params.businessId, params.approvalId],
    );
    const approval = appRes.rows[0];
    if (!approval) {
      throw new HttpError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found.');
    }
    if (approval.status !== 'pending') {
      throw new HttpError(
        409,
        'APPROVAL_ALREADY_DECIDED',
        `Approval request is already "${approval.status}".`,
      );
    }

    const bookingRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status
       FROM booking_requests
       WHERE business_id = $1 AND id = $2
       FOR UPDATE`,
      [params.businessId, approval.target_resource_id],
    );
    const booking = bookingRes.rows[0];
    if (!booking) {
      throw new HttpError(404, 'BOOKING_REQUEST_NOT_FOUND', 'Target booking request not found.');
    }
    if (booking.status === 'pending_approval') {
      await client.query(
        `UPDATE booking_requests SET status = 'denied' WHERE business_id = $1 AND id = $2`,
        [params.businessId, booking.id],
      );
    }

    const nextResumeStatus: ApprovalResumeStatus = approval.thread_id ? 'pending' : 'not_needed';
    const updatedApp = await client.query<ApprovalRow>(
      `UPDATE approval_requests
       SET
         status = 'rejected',
         decided_by_user_id = $3,
         decided_at = CURRENT_TIMESTAMP,
         decision_reason = $4,
         resume_status = $5
       WHERE business_id = $1 AND id = $2
       RETURNING ${APPROVAL_COLUMNS}`,
      [
        params.businessId,
        approval.id,
        params.actorUserId,
        params.reason ?? null,
        nextResumeStatus,
      ],
    );

    await insertApprovalAuditEvent(client, {
      businessId: params.businessId,
      approvalId: approval.id,
      eventType: 'rejected',
      actorUserId: params.actorUserId,
      previousStatus: 'pending',
      newStatus: 'rejected',
      metadata: {
        bookingId: booking.id,
      },
    });

    return {
      approval: mapApproval(updatedApp.rows[0]!),
      bookingId: booking.id,
      bookingStatus: 'denied',
    };
  });
}

export async function recordApprovalResumeOutcome(params: {
  businessId: string;
  approvalId: string;
  actorUserId: string | null;
  resumeStatus: 'completed' | 'failed';
  resumedMessageId?: string | null;
  errorCode?: string;
}): Promise<ApprovalRequestRecord> {
  return runInTx(async (client) => {
    const res = await client.query<ApprovalRow>(
      `UPDATE approval_requests
       SET
         resume_status = $3,
         resumed_message_id = COALESCE($4, resumed_message_id)
       WHERE business_id = $1 AND id = $2
       RETURNING ${APPROVAL_COLUMNS}`,
      [
        params.businessId,
        params.approvalId,
        params.resumeStatus,
        params.resumedMessageId ?? null,
      ],
    );
    const updated = res.rows[0];
    if (!updated) {
      throw new HttpError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found.');
    }

    await insertApprovalAuditEvent(client, {
      businessId: params.businessId,
      approvalId: updated.id,
      eventType: params.resumeStatus === 'completed' ? 'resume_succeeded' : 'resume_failed',
      actorUserId: params.actorUserId,
      previousStatus: updated.status,
      newStatus: updated.status,
      metadata: {
        resumeStatus: params.resumeStatus,
        ...(params.resumedMessageId ? { resumedMessageId: params.resumedMessageId } : {}),
        ...(params.errorCode ? { errorCode: params.errorCode } : {}),
      },
    });

    return mapApproval(updated);
  });
}
