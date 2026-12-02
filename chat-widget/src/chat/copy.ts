import type { WidgetApiError } from '../api/client.ts';
import type { ConsentScope, VisitorAction } from '../api/types.ts';

/**
 * Exact consent statements. The widget shows this text and sends the identical string as
 * `consentText`, so what the business stores is what the visitor saw.
 */
export const CONSENT_TEXT: Readonly<Record<ConsentScope, string>> = {
  lead_capture:
    'I agree that this business may store the name and contact details I share in this chat and contact me about my request.',
  appointment_booking:
    'I agree that this business may use the name and contact details I share in this chat to request this appointment. The appointment is confirmed only after a staff member approves it.',
};

const TOOL_SCOPES: Readonly<Record<string, ConsentScope>> = {
  request_lead_capture: 'lead_capture',
  request_appointment_booking: 'appointment_booking',
};

/** Consent scope the visitor must grant before the given action can run, if any. */
export function consentScopeFor(action: VisitorAction): ConsentScope | null {
  return action.code === 'CONSENT_REQUIRED' ? (TOOL_SCOPES[action.toolName] ?? null) : null;
}

/** Visitor-facing description of an action result. Visitors never approve bookings themselves. */
export function describeAction(action: VisitorAction): string | null {
  if (action.toolName === 'request_appointment_booking') {
    if (action.status === 'executed' || action.status === 'replayed') {
      return action.bookingStatus === 'confirmed'
        ? 'Appointment confirmed.'
        : 'Booking request sent. A staff member will review it; you will see the outcome here.';
    }
    if (action.code === 'CONSENT_REQUIRED') return 'Your consent is needed before we can request this booking.';
    if (action.code === 'SLOT_UNAVAILABLE' || action.code === 'SLOT_NOT_FOUND' || action.code === 'SLOT_IN_PAST') {
      return 'That time is no longer available. Please choose another time.';
    }
    return 'The booking request could not be sent.';
  }

  if (action.toolName === 'request_lead_capture') {
    if (action.status === 'executed' || action.status === 'replayed') return 'Your contact details were shared with the business.';
    if (action.code === 'CONSENT_REQUIRED') return 'Your consent is needed before we can save your contact details.';
    return 'Your contact details could not be saved.';
  }

  return null;
}

export interface FriendlyError {
  message: string;
  retryable: boolean;
}

/** Map an API failure to visitor-facing text. Internal codes are never shown. */
export function describeError(error: WidgetApiError): FriendlyError {
  switch (error.code) {
    case 'NETWORK_ERROR':
      return { message: 'We could not reach the chat service. Check your connection and try again.', retryable: true };
    case 'TIMEOUT':
      return { message: 'The chat service took too long to respond. Please try again.', retryable: true };
    case 'VISITOR_TURN_QUOTA_EXCEEDED':
      return { message: 'This chat has reached its message limit.', retryable: false };
    case 'VISITOR_CONVERSATION_QUOTA_EXCEEDED':
      return { message: 'You cannot start more conversations in this chat session.', retryable: false };
    case 'RATE_LIMIT_EXCEEDED':
    case 'WIDGET_SESSION_QUOTA_EXCEEDED':
      return { message: 'The chat is busy right now. Please wait a moment and try again.', retryable: true };
    case 'CONVERSATION_TURN_IN_PROGRESS':
      return { message: 'Your previous message is still being answered. Please try again.', retryable: true };
    case 'WIDGET_ORIGIN_DENIED':
    case 'WIDGET_INSTALLATION_NOT_FOUND':
    case 'WIDGET_ASSISTANT_UNAVAILABLE':
    case 'PUBLIC_KNOWLEDGE_UNAVAILABLE':
      return { message: 'Chat is not available on this website right now.', retryable: false };
    // Tenant or billing state (Mobile 02). Retrying cannot help, and billing details stay
    // server-side: visitors only learn that chat is unavailable.
    case 'TENANT_SUSPENDED':
    case 'SUBSCRIPTION_INACTIVE':
      return { message: 'Chat is temporarily unavailable. Please contact the business directly.', retryable: false };
    case 'PLAN_AI_REQUEST_LIMIT_EXCEEDED':
    case 'PLAN_AI_TOKEN_LIMIT_EXCEEDED':
      return {
        message: 'The assistant cannot answer more questions right now. Please try again later or contact the business directly.',
        retryable: false,
      };
    case 'PLAN_WIDGET_LIMIT_EXCEEDED':
      return { message: 'Chat is not available on this website right now.', retryable: false };
    case 'CONVERSATION_CLOSED':
      return { message: 'This conversation has been closed.', retryable: false };
    case 'VALIDATION_ERROR':
      return { message: 'This message could not be sent. Please shorten or rephrase it.', retryable: false };
    default:
      return { message: 'Something went wrong. Please try again.', retryable: true };
  }
}
