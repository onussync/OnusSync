import { postgresPool } from '../../integrations/database/postgres.js';
import type { ToolProposalExecutionResult } from './tool-proposal-executor.js';

/**
 * Authoritative visitor-facing text for lead and booking actions (Step 12.03).
 *
 * The model writes its reply before Node.js validates and executes (or refuses) a proposed
 * action, so its wording ("I have submitted your booking") cannot be trusted. For visitor turns
 * that proposed a lead or booking, the reply is replaced with text derived only from the actual
 * execution result. No IDs and no internal error codes are included.
 */
const STATE_CHANGING_TOOLS = new Set(['request_lead_capture', 'request_appointment_booking']);
const SUCCESS = new Set(['executed', 'replayed']);

export const OUTCOME_TEXT = {
  consentRequired: 'Before I pass this request on, please review the consent statement below and choose whether you agree. Nothing has been saved yet.',
  refused: 'I could not pass that request on, and nothing was saved. Please check the details or choose another time, or ask to talk to a person.',
  lead: 'Thank you. I have passed your contact details on to the team, and they will contact you about your request.',
  bookingPrefix: 'I have passed your booking request',
  bookingSuffix: 'on to the team. It is not confirmed yet: a staff member will review it, and you will see the outcome here.',
} as const;

export interface BookingTimeLookup {
  (businessId: string, bookingRequestId: string): Promise<{ startsAt: Date; timezone: string | null } | null>;
}

/** Slot start and business timezone for a booking request, tenant-scoped. */
export const lookupBookingTime: BookingTimeLookup = async (businessId, bookingRequestId) => {
  const result = await postgresPool.query<{ starts_at: Date; timezone: string | null }>(
    `SELECT s.starts_at, b.timezone
     FROM booking_requests br
     JOIN appointment_slots s ON s.business_id = br.business_id AND s.id = br.slot_id
     JOIN businesses b ON b.id = br.business_id
     WHERE br.business_id = $1 AND br.id = $2
     LIMIT 1`,
    [businessId, bookingRequestId],
  );
  const row = result.rows[0];
  return row ? { startsAt: row.starts_at, timezone: row.timezone } : null;
};

export function formatSlotTime(startsAt: Date, timezone: string | null): string {
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  };
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: timezone ?? 'UTC' }).format(startsAt);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(startsAt);
  }
}

/**
 * The replacement reply, or null when the turn proposed no lead or booking (the model's answer
 * then stands). Any refused lead/booking wins: the visitor must never read "submitted".
 */
export async function buildVisitorActionOutcome(
  businessId: string,
  executions: ToolProposalExecutionResult[],
  lookup: BookingTimeLookup = lookupBookingTime,
): Promise<string | null> {
  const relevant = executions.filter((item) => STATE_CHANGING_TOOLS.has(item.toolName));
  if (relevant.length === 0) {
    return null;
  }

  const refused = relevant.filter((item) => !SUCCESS.has(item.status));
  if (refused.length > 0) {
    return refused.some((item) => item.code === 'CONSENT_REQUIRED') ? OUTCOME_TEXT.consentRequired : OUTCOME_TEXT.refused;
  }

  const parts: string[] = [];
  const booking = relevant.find((item) => item.toolName === 'request_appointment_booking');
  if (booking) {
    let when = '';
    if (booking.resourceId) {
      const slot = await lookup(businessId, booking.resourceId).catch(() => null);
      if (slot) when = ` for ${formatSlotTime(slot.startsAt, slot.timezone)}`;
    }
    parts.push(`${OUTCOME_TEXT.bookingPrefix}${when} ${OUTCOME_TEXT.bookingSuffix}`);
  }
  if (relevant.some((item) => item.toolName === 'request_lead_capture')) {
    parts.push(OUTCOME_TEXT.lead);
  }
  return parts.join(' ');
}
