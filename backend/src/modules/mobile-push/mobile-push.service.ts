import type { MobileSessionContext } from '../../types/express.js';
import {
  enqueuePushDeliveries, findLatestHandoffId, getPushRegistration, removePushRegistration,
  updatePushPreferences, upsertPushToken, type DeviceScope,
} from './mobile-push.repository.js';
import type { PushEventType, PushPreferences, PushRegistration, RegistrationOutcome } from './mobile-push.types.js';
import type { RegisterTokenInput } from './mobile-push.validation.js';
import { HttpError } from '../../utils/http-error.js';

/** The scope always comes from the verified session, never from the request. */
function scopeOf(session: MobileSessionContext): DeviceScope {
  return { businessId: session.businessId, mobileAppId: session.mobileAppId, mobileDeviceId: session.mobileDeviceId };
}

export async function registerPushToken(
  session: MobileSessionContext,
  input: RegisterTokenInput,
  requestId: string | null,
): Promise<{ outcome: RegistrationOutcome; preferences: PushPreferences }> {
  return upsertPushToken({
    scope: scopeOf(session), token: input.token, appVersionName: input.appVersionName,
    preferences: input.preferences, requestId,
  });
}

export const getPushStatus = (session: MobileSessionContext): Promise<PushRegistration> =>
  getPushRegistration(scopeOf(session));

export async function setPushPreferences(
  session: MobileSessionContext,
  preferences: Partial<PushPreferences>,
  requestId: string | null,
): Promise<PushPreferences> {
  const updated = await updatePushPreferences({ scope: scopeOf(session), preferences, requestId });

  if (!updated) {
    throw new HttpError(404, 'PUSH_TOKEN_NOT_REGISTERED', 'No push token is registered for this device.');
  }

  return updated;
}

/** Idempotent: unregistering a device that has no token is not an error. */
export const unregisterPushToken = (session: MobileSessionContext, requestId: string | null): Promise<boolean> =>
  removePushRegistration(scopeOf(session), requestId);

// ---------------------------------------------------------------------------------------------
// Producers. Called after the business change committed, never awaited by the request path, and
// never throwing: a push problem must not fail or slow a conversation action. The event key makes
// a repeat of the same fact (a retried request, a double click) enqueue nothing.
// ---------------------------------------------------------------------------------------------

async function safeEnqueue(params: { businessId: string; conversationId: string; eventType: PushEventType; eventKey: string }): Promise<void> {
  try {
    await enqueuePushDeliveries(params);
  } catch {
    // Best effort by design; the conversation action already succeeded.
  }
}

/** A human agent's reply. Keyed by the stored message, so an idempotent replay never notifies twice. */
export function notifyHandoffReply(businessId: string, conversationId: string, messageId: string): Promise<void> {
  return safeEnqueue({ businessId, conversationId, eventType: 'handoff_reply', eventKey: `reply:${messageId}` });
}

/** A handoff changed state (accepted, returned to the AI). Keyed by the handoff and the new state. */
export async function notifyHandoffStatus(businessId: string, conversationId: string, change: 'accepted' | 'returned_to_ai'): Promise<void> {
  try {
    const handoffId = await findLatestHandoffId(businessId, conversationId);
    await safeEnqueue({
      businessId, conversationId, eventType: 'handoff_status', eventKey: `status:${change}:${handoffId ?? conversationId}`,
    });
  } catch {
    // See safeEnqueue.
  }
}

/** Other conversation changes a customer should know about (currently: closed by the team). */
export function notifyConversationClosed(businessId: string, conversationId: string, messageCount: number): Promise<void> {
  return safeEnqueue({
    businessId, conversationId, eventType: 'conversation_update', eventKey: `closed:${conversationId}:${messageCount}`,
  });
}
