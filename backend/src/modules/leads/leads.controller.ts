import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { createLead, getLeadById, listLeads, updateLead } from './leads.repository.js';
import type { LeadRecord } from './leads.types.js';
import {
  validateCreateLeadInput,
  validateListLeadsQuery,
  validateUpdateLeadInput,
} from './leads.validation.js';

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

function serializeLead(lead: LeadRecord) {
  return {
    id: lead.id,
    businessId: lead.businessId,
    locationId: lead.locationId,
    conversationId: lead.conversationId,
    contactName: lead.contactName,
    contactEmail: lead.contactEmail,
    contactPhone: lead.contactPhone,
    notes: lead.notes,
    consentGranted: lead.consentGranted,
    consentText: lead.consentText,
    consentedAt: lead.consentedAt.toISOString(),
    source: lead.source,
    status: lead.status,
    idempotencyKey: lead.idempotencyKey,
    createdByUserId: lead.createdByUserId,
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
  };
}

export async function handleCreateLead(req: Request, res: Response): Promise<void> {
  const auth = requireVerifiedAuth(req);
  const tenant = requireVerifiedTenant(req);
  const input = validateCreateLeadInput(req.body, req.headers['idempotency-key']);
  const { lead, replayed } = await createLead(tenant.businessId, auth.user.id, input);

  res.setHeader('Cache-Control', 'no-store');
  res.status(replayed ? 200 : 201).json({
    lead: serializeLead(lead),
    replayed,
  });
}

export async function handleListLeads(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const query = validateListLeadsQuery(req.query as Record<string, unknown>);
  const result = await listLeads(tenant.businessId, query);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    businessId: tenant.businessId,
    leads: result.leads.map(serializeLead),
    pagination: {
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    },
  });
}

export async function handleGetLead(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const leadId = validateUuid(req.params.leadId, 'leadId');
  const lead = await getLeadById(tenant.businessId, leadId);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ lead: serializeLead(lead) });
}

export async function handleUpdateLead(req: Request, res: Response): Promise<void> {
  const tenant = requireVerifiedTenant(req);
  const leadId = validateUuid(req.params.leadId, 'leadId');
  const input = validateUpdateLeadInput(req.body);
  const lead = await updateLead(tenant.businessId, leadId, input);

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ lead: serializeLead(lead) });
}

