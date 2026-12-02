export type PushEventType = 'handoff_reply' | 'handoff_status' | 'conversation_update';

export interface PushPreferences {
  handoffReplies: boolean;
  handoffStatus: boolean;
  conversationUpdates: boolean;
}

export interface PushRegistration {
  registered: boolean;
  preferences: PushPreferences;
  lastRegisteredAt: Date | null;
}

export type RegistrationOutcome = 'registered' | 'rotated' | 'updated';

/** A claimed outbox row. It carries identifiers only: never a token, message text, or contact data. */
export interface ClaimedPushDelivery {
  id: string;
  businessId: string;
  mobileAppId: string;
  mobileDeviceId: string;
  conversationId: string;
  eventType: PushEventType;
  leaseToken: string;
  attemptCount: number;
  maxAttempts: number;
}

/** What the worker needs to send, re-read at send time so revocations made after enqueue are honored. */
export type SendContext =
  | { eligible: true; fcmToken: string; tokenId: string; tokenHash: string }
  | { eligible: false; reason: SkipReason };

export type SkipReason =
  | 'no_token' | 'preference_off' | 'tenant_suspended' | 'app_disabled'
  | 'device_revoked' | 'no_live_session' | 'conversation_unavailable';

export type FcmSendResult =
  | { outcome: 'sent' }
  | { outcome: 'invalid_token'; code: string }
  | { outcome: 'retryable'; code: string; retryAfterSeconds: number | null }
  | { outcome: 'permanent'; code: string };

/** Generic, fixed notification content plus the identifiers the SDK needs to fetch real data. */
export interface PushMessage {
  token: string;
  eventType: PushEventType;
  conversationId: string;
}

export interface FcmSender {
  send(message: PushMessage): Promise<FcmSendResult>;
}
