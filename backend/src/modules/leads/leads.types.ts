export const LEAD_SOURCES = ['staff', 'playground', 'visitor', 'tool_proposal'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'archived'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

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
  consentedAt: Date;
  source: LeadSource;
  status: LeadStatus;
  idempotencyKey: string | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateLeadInput {
  locationId: string | null;
  conversationId: string | null;
  contactName: string;
  contactEmail: string | null;
  contactPhone: string | null;
  notes: string | null;
  consentGranted: true;
  consentText: string;
  source: LeadSource;
  idempotencyKey: string | null;
  requestHash: string;
}

export interface UpdateLeadInput {
  status?: LeadStatus;
  notes?: string | null;
}

export interface ListLeadsQuery {
  status?: LeadStatus | undefined;
  locationId?: string | undefined;
  limit: number;
  offset: number;
}
