import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import { enqueueWebhookEvent } from '../webhooks/webhooks.outbox.js';
import type {
  CreateLeadInput,
  LeadRecord,
  ListLeadsQuery,
  UpdateLeadInput,
} from './leads.types.js';

interface LeadRow {
  id: string;
  business_id: string;
  location_id: string | null;
  conversation_id: string | null;
  contact_name: string;
  contact_email: string | null;
  contact_phone: string | null;
  notes: string | null;
  consent_granted: boolean;
  consent_text: string;
  consented_at: Date;
  source: LeadRecord['source'];
  status: LeadRecord['status'];
  idempotency_key: string | null;
  request_hash: string | null;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const LEAD_COLUMNS = `
  id, business_id, location_id, conversation_id,
  contact_name, contact_email, contact_phone, notes,
  consent_granted, consent_text, consented_at,
  source, status, idempotency_key, request_hash,
  created_by_user_id, created_at, updated_at
`;

function mapLead(row: LeadRow): LeadRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    conversationId: row.conversation_id,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    notes: row.notes,
    consentGranted: row.consent_granted,
    consentText: row.consent_text,
    consentedAt: row.consented_at,
    source: row.source,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createLead(
  businessId: string,
  /** Staff creator, or null when a visitor's consented tool proposal creates the lead. */
  userId: string | null,
  input: CreateLeadInput,
): Promise<{ lead: LeadRecord; replayed: boolean }> {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');

    if (input.idempotencyKey !== null) {
      const existing = await client.query<LeadRow>(
        `SELECT ${LEAD_COLUMNS}
         FROM leads
         WHERE business_id = $1 AND idempotency_key = $2`,
        [businessId, input.idempotencyKey],
      );
      const row = existing.rows[0];
      if (row) {
        if (row.request_hash !== input.requestHash) {
          throw new HttpError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency-Key was already used with a different lead payload.',
          );
        }
        await client.query('COMMIT');
        return { lead: mapLead(row), replayed: true };
      }
    }

    if (input.locationId !== null) {
      const locCheck = await client.query<{ archived_at: Date | null }>(
        `SELECT archived_at
         FROM business_locations
         WHERE business_id = $1 AND id = $2`,
        [businessId, input.locationId],
      );
      const locRow = locCheck.rows[0];
      if (!locRow) {
        throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.');
      }
      if (locRow.archived_at !== null) {
        throw new HttpError(409, 'LOCATION_ARCHIVED', 'Cannot link lead to an archived location.');
      }
    }

    if (input.conversationId !== null) {
      const convCheck = await client.query<{ id: string }>(
        `SELECT id
         FROM conversations
         WHERE business_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [businessId, input.conversationId],
      );
      if (convCheck.rows.length === 0) {
        throw new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      }
    }

    const inserted = await client.query<LeadRow>(
      `INSERT INTO leads (
         business_id, location_id, conversation_id,
         contact_name, contact_email, contact_phone, notes,
         consent_granted, consent_text, source,
         idempotency_key, request_hash, created_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING ${LEAD_COLUMNS}`,
      [
        businessId,
        input.locationId,
        input.conversationId,
        input.contactName,
        input.contactEmail,
        input.contactPhone,
        input.notes,
        input.consentGranted,
        input.consentText,
        input.source,
        input.idempotencyKey,
        input.requestHash,
        userId,
      ],
    );

    const lead = mapLead(inserted.rows[0]!);
    // Transactional outbox: the event commits or rolls back with the lead itself.
    await enqueueWebhookEvent(client, {
      businessId,
      eventType: 'lead.created',
      aggregateId: lead.id,
      payload: {
        leadId: lead.id,
        locationId: lead.locationId,
        conversationId: lead.conversationId,
        source: lead.source,
        status: lead.status,
      },
    });

    await client.query('COMMIT');
    return { lead, replayed: false };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if ((error as { code?: string }).code === '23505') {
      throw new HttpError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'Idempotency-Key was already used for another lead request.',
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listLeads(
  businessId: string,
  query: ListLeadsQuery,
): Promise<{ leads: LeadRecord[]; total: number }> {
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
    `SELECT count(*) AS total FROM leads WHERE ${whereClause}`,
    params,
  );

  params.push(query.limit, query.offset);
  const rowsRes = await postgresPool.query<LeadRow>(
    `SELECT ${LEAD_COLUMNS}
     FROM leads
     WHERE ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    leads: rowsRes.rows.map(mapLead),
    total: Number(countRes.rows[0]?.total ?? 0),
  };
}

export async function getLeadById(businessId: string, leadId: string): Promise<LeadRecord> {
  const res = await postgresPool.query<LeadRow>(
    `SELECT ${LEAD_COLUMNS}
     FROM leads
     WHERE business_id = $1 AND id = $2`,
    [businessId, leadId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new HttpError(404, 'LEAD_NOT_FOUND', 'Lead not found.');
  }
  return mapLead(row);
}

export async function updateLead(
  businessId: string,
  leadId: string,
  input: UpdateLeadInput,
): Promise<LeadRecord> {
  const sets: string[] = [];
  const params: unknown[] = [businessId, leadId];

  if (input.status !== undefined) {
    params.push(input.status);
    sets.push(`status = $${params.length}`);
  }
  if (input.notes !== undefined) {
    params.push(input.notes);
    sets.push(`notes = $${params.length}`);
  }

  const res = await postgresPool.query<LeadRow>(
    `UPDATE leads
     SET ${sets.join(', ')}
     WHERE business_id = $1 AND id = $2
     RETURNING ${LEAD_COLUMNS}`,
    params,
  );
  const row = res.rows[0];
  if (!row) {
    throw new HttpError(404, 'LEAD_NOT_FOUND', 'Lead not found.');
  }
  return mapLead(row);
}
