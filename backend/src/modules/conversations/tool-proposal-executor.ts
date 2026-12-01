import type { AiPendingInterrupt, AiToolProposal } from '../../integrations/ai/ai-contract.js';
import { HttpError } from '../../utils/http-error.js';
import { createPendingBookingRequest } from '../appointments/appointments.repository.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { validateUuid } from '../auth/auth.validation.js';
import { APPROVED_TOOL_REGISTRY, type ApprovedToolId } from '../assistants/assistants.types.js';
import { createConversationHandoff } from './conversations.repository.js';
import { createLead } from '../leads/leads.repository.js';
import {
  computeCanonicalHash,
  validateOptionalContactEmail,
  validateOptionalContactPhone,
} from '../leads/leads.validation.js';
import { hashToken } from '../../utils/tokens.js';
import type { TurnConsentInput } from './conversations.types.js';

const APPROVED_TOOL_SET = new Set<string>(APPROVED_TOOL_REGISTRY.map((t) => t.id));
const MAX_PROPOSALS_PER_TURN = 5;

const LEAD_PROPOSAL_FIELDS = new Set([
  'contact_name',
  'contact_email',
  'contact_phone',
  'consent_granted',
  'consent_text',
  'notes',
]);

const BOOKING_PROPOSAL_FIELDS = new Set([
  'slot_id',
  'customer_name',
  'customer_email',
  'customer_phone',
  'consent_granted',
  'notes',
]);

const HANDOFF_PROPOSAL_FIELDS = new Set(['reason']);

export interface ToolProposalExecutionResult {
  toolName: string;
  status: 'executed' | 'replayed' | 'recorded' | 'rejected' | 'failed';
  code?: string;
  message: string;
  resourceType?: 'lead' | 'booking_request' | 'human_handoff';
  resourceId?: string;
  bookingStatus?: string;
}

export interface ExecuteToolProposalsParams {
  businessId: string;
  locationId: string | null;
  conversationId: string;
  /**
   * Staff user for playground turns. Null for visitor turns: business records then carry no
   * staff identity and are attributed through the visitor-owned conversation instead.
   */
  userId: string | null;
  /** Defaults to 'staff'. Visitor turns get conversation-scoped idempotency keys. */
  actorType?: 'staff' | 'visitor';
  allowedTools: ApprovedToolId[];
  turnIdempotencyKey: string | null;
  aiRequestId: string;
  consent?: TurnConsentInput | undefined;
  pendingInterrupt?: AiPendingInterrupt | null | undefined;
  proposals: AiToolProposal[];
}

function parseProposalArgsObject(rawJson: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'Proposal argumentsJson is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'Proposal arguments must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', `Unexpected tool argument "${key}".`);
    }
  }
}

function assertVerifiedCustomerConsent(
  consent: TurnConsentInput | undefined,
  requiredScope: 'lead_capture' | 'appointment_booking',
): string {
  if (!consent || consent.granted !== true) {
    throw new HttpError(
      400,
      'CONSENT_REQUIRED',
      'Independent customer consent is required before executing this operation.',
    );
  }
  if (consent.scope && !consent.scope.includes(requiredScope)) {
    throw new HttpError(
      400,
      'CONSENT_REQUIRED',
      `Customer consent does not cover "${requiredScope}".`,
    );
  }
  if (!consent.consentText || consent.consentText.trim().length === 0) {
    throw new HttpError(
      400,
      'CONSENT_REQUIRED',
      'Explicit consentText is required when executing consented operations.',
    );
  }
  return consent.consentText.trim();
}

/**
 * Lead and booking idempotency keys are unique per business. Staff keys keep their original
 * format. A visitor chooses its own Idempotency-Key, so its keys are hashed together with the
 * conversation ID: one visitor cannot collide with (or probe) another conversation's records.
 */
export function buildToolIdempotencyBase(params: {
  conversationId: string;
  actorType?: 'staff' | 'visitor';
  turnIdempotencyKey: string | null;
  aiRequestId: string;
}): string {
  const turnKey = params.turnIdempotencyKey ?? `ai-${params.aiRequestId}`;

  if (params.actorType === 'visitor') {
    return `v:${hashToken(`${params.conversationId}\n${turnKey}`)}`;
  }

  return turnKey;
}

export async function executeToolProposals(
  params: ExecuteToolProposalsParams,
): Promise<ToolProposalExecutionResult[]> {
  if (params.proposals.length === 0) {
    return [];
  }

  const allowedSet = new Set<string>(params.allowedTools);
  const baseIdemKey = buildToolIdempotencyBase(params);
  const results: ToolProposalExecutionResult[] = [];

  for (const [index, proposal] of params.proposals.slice(0, MAX_PROPOSALS_PER_TURN).entries()) {
    const toolName = proposal.toolName;

    if (!APPROVED_TOOL_SET.has(toolName) || !allowedSet.has(toolName)) {
      results.push({
        toolName,
        status: 'rejected',
        code: 'TOOL_NOT_ALLOWED',
        message: 'Proposed tool is not allowed by the published assistant configuration.',
      });
      continue;
    }

    let args: Record<string, unknown>;
    try {
      args = parseProposalArgsObject(proposal.argumentsJson);
    } catch (error) {
      const err = error as HttpError;
      results.push({
        toolName,
        status: 'rejected',
        code: err.code ?? 'INVALID_TOOL_ARGUMENTS',
        message: err.message,
      });
      continue;
    }

    if (toolName === 'request_lead_capture') {
      try {
        assertAllowedKeys(args, LEAD_PROPOSAL_FIELDS);
        if (args.consent_granted !== true) {
          throw new HttpError(400, 'CONSENT_REQUIRED', 'Proposal missing consent_granted: true.');
        }
        const trustedConsentText = assertVerifiedCustomerConsent(params.consent, 'lead_capture');

        if (
          typeof args.contact_name !== 'string' ||
          args.contact_name.trim().length === 0 ||
          args.contact_name.trim().length > 120
        ) {
          throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'contact_name is invalid.');
        }
        const contactName = args.contact_name.trim();
        const contactEmail = validateOptionalContactEmail(args.contact_email);
        const contactPhone = validateOptionalContactPhone(args.contact_phone);
        if (contactEmail === null && contactPhone === null) {
          throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'Email or phone is required.');
        }

        let notes: string | null = null;
        if (args.notes !== undefined && args.notes !== null) {
          if (typeof args.notes !== 'string' || args.notes.trim().length > 2000) {
            throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'notes is invalid.');
          }
          notes = args.notes.trim() || null;
        }

        const idempotencyKey = `${baseIdemKey}:t${index}:lead`.slice(0, 128);
        const requestHash = computeCanonicalHash({
          locationId: params.locationId,
          conversationId: params.conversationId,
          contactName,
          contactEmail,
          contactPhone,
          notes,
          consentGranted: true,
          consentText: trustedConsentText,
          source: 'tool_proposal',
        });

        const { lead, replayed } = await createLead(params.businessId, params.userId, {
          locationId: params.locationId,
          conversationId: params.conversationId,
          contactName,
          contactEmail,
          contactPhone,
          notes,
          consentGranted: true,
          consentText: trustedConsentText,
          source: 'tool_proposal',
          idempotencyKey,
          requestHash,
        });

        results.push({
          toolName,
          status: replayed ? 'replayed' : 'executed',
          message: replayed ? 'Lead already captured for this turn.' : 'Consented lead captured.',
          resourceType: 'lead',
          resourceId: lead.id,
        });
      } catch (error) {
        const httpErr = error instanceof HttpError ? error : null;
        results.push({
          toolName,
          status: httpErr && httpErr.statusCode < 500 ? 'rejected' : 'failed',
          code: httpErr?.code ?? 'LEAD_EXECUTION_FAILED',
          message: httpErr?.message ?? 'Lead capture could not be completed.',
        });
      }
      continue;
    }

    if (toolName === 'request_appointment_booking') {
      try {
        assertAllowedKeys(args, BOOKING_PROPOSAL_FIELDS);
        if (args.consent_granted !== true) {
          throw new HttpError(400, 'CONSENT_REQUIRED', 'Proposal missing consent_granted: true.');
        }
        assertVerifiedCustomerConsent(params.consent, 'appointment_booking');

        const slotId = validateUuid(args.slot_id, 'slot_id');
        if (
          typeof args.customer_name !== 'string' ||
          args.customer_name.trim().length === 0 ||
          args.customer_name.trim().length > 120
        ) {
          throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'customer_name is invalid.');
        }
        const customerName = args.customer_name.trim();
        const customerEmail = validateOptionalContactEmail(args.customer_email);
        const customerPhone = validateOptionalContactPhone(args.customer_phone);
        if (customerEmail === null && customerPhone === null) {
          throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'Email or phone is required.');
        }

        let notes: string | null = null;
        if (args.notes !== undefined && args.notes !== null) {
          if (typeof args.notes !== 'string' || args.notes.trim().length > 2000) {
            throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'notes is invalid.');
          }
          notes = args.notes.trim() || null;
        }

        if (params.locationId !== null) {
          const slotLoc = await postgresPool.query<{ location_id: string | null }>(
            `SELECT location_id FROM appointment_slots WHERE business_id = $1 AND id = $2`,
            [params.businessId, slotId],
          );
          if (
            slotLoc.rows[0] &&
            slotLoc.rows[0].location_id !== null &&
            slotLoc.rows[0].location_id !== params.locationId
          ) {
            throw new HttpError(
              403,
              'CROSS_LOCATION_FORBIDDEN',
              'Slot does not belong to the conversation location.',
            );
          }
        }

        const idempotencyKey = `${baseIdemKey}:t${index}:booking`.slice(0, 128);
        const requestHash = computeCanonicalHash({
          slotId,
          leadId: null,
          conversationId: params.conversationId,
          customerName,
          customerEmail,
          customerPhone,
          notes,
          consentGranted: true,
        });

        const { bookingRequest, replayed } = await createPendingBookingRequest(
          params.businessId,
          params.userId,
          {
            slotId,
            leadId: null,
            conversationId: params.conversationId,
            customerName,
            customerEmail,
            customerPhone,
            notes,
            consentGranted: true,
            idempotencyKey,
            requestHash,
          },
          params.pendingInterrupt
            ? {
                threadId: params.pendingInterrupt.threadId,
                workflowRunId: params.pendingInterrupt.workflowRunId,
                interruptId: params.pendingInterrupt.interruptId,
              }
            : undefined,
        );

        results.push({
          toolName,
          status: replayed ? 'replayed' : 'executed',
          message: replayed
            ? 'Pending booking request already recorded for this turn.'
            : 'Pending booking request created (awaiting approval).',
          resourceType: 'booking_request',
          resourceId: bookingRequest.id,
          bookingStatus: bookingRequest.status,
        });
      } catch (error) {
        const httpErr = error instanceof HttpError ? error : null;
        results.push({
          toolName,
          status: httpErr && httpErr.statusCode < 500 ? 'rejected' : 'failed',
          code: httpErr?.code ?? 'BOOKING_EXECUTION_FAILED',
          message: httpErr?.message ?? 'Pending booking request could not be created.',
        });
      }
      continue;
    }

    if (toolName === 'request_human_handoff') {
      try {
        assertAllowedKeys(args, HANDOFF_PROPOSAL_FIELDS);
        if (
          typeof args.reason !== 'string' ||
          args.reason.trim().length === 0 ||
          args.reason.trim().length > 500
        ) {
          throw new HttpError(400, 'INVALID_TOOL_ARGUMENTS', 'reason must be 1 to 500 characters.');
        }
        const { handoff, created } = await createConversationHandoff({
          businessId: params.businessId,
          locationId: params.locationId,
          conversationId: params.conversationId,
          requestedByActorType: 'ai',
          requestedByUserId: params.userId,
          reason: args.reason.trim(),
        });
        results.push({
          toolName,
          status: created ? 'executed' : 'replayed',
          message: created
            ? 'Human handoff requested; conversation is now pending human operator.'
            : 'Human handoff already active for this conversation.',
          resourceType: 'human_handoff',
          resourceId: handoff.id,
        });
      } catch (error) {
        const httpErr = error instanceof HttpError ? error : null;
        results.push({
          toolName,
          status: 'rejected',
          code: httpErr?.code ?? 'INVALID_TOOL_ARGUMENTS',
          message: httpErr?.message ?? 'Invalid human handoff arguments.',
        });
      }
      continue;
    }

    results.push({
      toolName,
      status: 'recorded',
      message: 'Read-only tool proposal acknowledged.',
    });
  }

  return results;
}

