import type { OnusSyncError } from './errors';
import type { OnusNotification, PushPermission } from './push/types';

// ---- Conversations -------------------------------------------------------------------------------

export type ConversationStatus = 'active' | 'pending_human' | 'human_active' | 'closed';
export type MessageRole = 'user' | 'assistant' | 'operator' | 'system';

export interface Conversation {
  id: string;
  status: ConversationStatus;
  messageCount: number;
  createdAt: string;
  lastMessageAt: string | null;
}

export interface Citation {
  sourceId: string;
  title: string;
}

export interface Message {
  id: string;
  /** Monotonic per conversation; use it for ordering and for `afterSequence` pagination. */
  sequenceNumber: number;
  role: MessageRole;
  content: string;
  citations: Citation[];
  createdAt: string;
}

export interface ConversationPage {
  conversations: Conversation[];
  /** Pass to `list({ cursor })` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

export interface MessagePage {
  conversationId: string;
  messages: Message[];
  hasMore: boolean;
  /** Pass to `listMessages({ afterSequence })` for the next page; null on the last page. */
  nextAfterSequence: number | null;
}

export interface ListConversationsOptions {
  /** 1-50, default 20. */
  limit?: number;
  cursor?: string;
}

export interface ListMessagesOptions {
  /** Return messages with a sequence number greater than this. Default 0 (from the start). */
  afterSequence?: number;
  /** 1-100, default 50. */
  limit?: number;
}

export interface MessageConsent {
  granted: boolean;
  consentText?: string;
  scope?: Array<'lead_capture' | 'appointment_booking'>;
}

export interface SendMessageOptions {
  /**
   * Identifies this logical send. Reuse the same key when retrying a failed send so the server
   * replays the original result instead of processing the message twice. Generated when omitted.
   */
  idempotencyKey?: string;
  consent?: MessageConsent;
}

export interface ActionOutcome {
  toolName: string;
  status: string;
  code?: string;
  resourceType?: string;
  bookingStatus?: string;
}

export interface SendMessageResult {
  conversationId: string;
  /** `ai` when the assistant answered; `human` when a team member owns the conversation. */
  mode: 'ai' | 'human';
  userMessage: Message;
  /** Null in human mode: the reply arrives later through `listMessages`. */
  assistantMessage: Message | null;
  answer: { grounded: boolean; status: string } | null;
  actions: ActionOutcome[];
  /** True when the server recognized the idempotency key and returned the stored result. */
  idempotentReplay: boolean;
  /** The idempotency key used (generated or supplied). */
  idempotencyKey: string;
}

export interface HandoffResult {
  conversation: Conversation;
  handoff: { status: string; createdAt: string };
  /** False when a handoff was already open (the call was idempotent). */
  created: boolean;
}

// ---- Identity ------------------------------------------------------------------------------------

export interface IdentityLinkResult {
  identified: true;
  mergedWithExistingCustomer: boolean;
  movedConversations: number;
  alreadyLinked: boolean;
}

/**
 * Supplied by the host app. Send `nonce` to YOUR backend, which authenticates the customer and
 * returns a signed identity assertion (a compact JWT). The SDK never sees customer credentials.
 */
export type IdentityAssertionProvider = (request: { nonce: string }) => Promise<string>;

// ---- Sessions ------------------------------------------------------------------------------------

export interface DeviceSessionInfo {
  sessionId: string;
  current: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

// ---- Client state and events ---------------------------------------------------------------------

export type OnusSyncStatus =
  | 'uninitialized'
  | 'initializing'
  | 'ready'
  /** The business, subscription, or app cannot be served right now. Retrying later may succeed. */
  | 'unavailable'
  /** The server no longer accepts this device. Call `resetDevice()` to register again. */
  | 'revoked'
  /** Initialization failed (for example offline on first launch). Call `initialize()` again. */
  | 'error';

export interface RemoteUiConfig {
  mode: 'prebuilt' | 'customizable' | 'headless';
  theme: 'light' | 'dark';
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string | null;
  headerTitle: string;
  welcomeMessage: string;
  language: 'en' | 'ta';
  showHandoff: boolean;
  suggestedQuestions: string[];
  composer: {
    placeholder: string;
    borderRadius: number;
  };
}

export interface OnusSyncState {
  status: OnusSyncStatus;
  /** True once this installation holds a registered device identity. */
  deviceRegistered: boolean;
  /** True while a session exists locally (it may still need a refresh). */
  hasSession: boolean;
  /** Whether the device is linked to a verified customer. Null until known. */
  identified: boolean | null;
  /** Remote UI configuration fetched for this publicAppId, or null if unavailable. */
  uiConfig: RemoteUiConfig | null;
  error: OnusSyncError | null;
}

export type SessionEndReason = 'logout' | 'logout_all' | 'session_revoked' | 'device_revoked' | 'reset';

export interface OnusSyncCallbacks {
  onStateChange?: (state: OnusSyncState) => void;
  /** A device was registered with the server (first launch or after `resetDevice()`). */
  onDeviceRegistered?: (info: { deviceId: string; integrityStatus: string }) => void;
  /** A session was created by device authentication. */
  onSessionStarted?: (info: { sessionId: string }) => void;
  /** Tokens were rotated. Never receives the tokens themselves. */
  onSessionRefreshed?: (info: { sessionId: string }) => void;
  onSessionEnded?: (info: { reason: SessionEndReason }) => void;
  onIdentityChanged?: (info: { identified: boolean }) => void;
  /** Every SDK error that reaches the host app, for logging. */
  onError?: (error: OnusSyncError) => void;
  /** A transient failure is being retried automatically. */
  onRetry?: (info: { attempt: number; delayMs: number; error: OnusSyncError }) => void;
  /** A notification arrived while the app was in the foreground. Carries identifiers only, never message text. */
  onNotificationReceived?: (notification: OnusNotification) => void;
  /** The user tapped a notification (background or cold start). Fetch the content with `client.conversations`. */
  onNotificationOpened?: (notification: OnusNotification) => void;
  /** The FCM token was registered, rotated, or refreshed with the server. Never receives the token. */
  onPushTokenRegistered?: (info: { outcome: 'registered' | 'rotated' | 'updated' }) => void;
  onPushPermissionChanged?: (info: { permission: PushPermission }) => void;
}
