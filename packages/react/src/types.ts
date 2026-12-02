import type { OnusSyncError } from './errors.js';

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

// ---- Assistant & UI Config -----------------------------------------------------------------------

export interface AssistantProfile {
  name: string;
  personaName: string;
  greetingMessage: string;
}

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

export interface WebAppConfig {
  publicAppId: string;
  assistant: AssistantProfile;
  ui: RemoteUiConfig;
}

// ---- Storage -------------------------------------------------------------------------------------

export interface WebStorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

// ---- Client state and events ---------------------------------------------------------------------

export type OnusSyncStatus =
  | 'uninitialized'
  | 'initializing'
  | 'ready'
  /** The stored session expired and could not be refreshed (when autoReauthenticate is false). */
  | 'expired'
  /** The business, subscription, app, or origin cannot be served right now. */
  | 'unavailable'
  /** The browser is offline. */
  | 'offline'
  /** Initialization or a session operation failed. Call `initialize()` to retry. */
  | 'error';

export interface OnusSyncState {
  status: OnusSyncStatus;
  hasSession: boolean;
  sessionId: string | null;
  isOnline: boolean;
  assistant: AssistantProfile | null;
  uiConfig: RemoteUiConfig | null;
  error: OnusSyncError | null;
}

export interface OnusSyncCallbacks {
  onStateChange?: (state: OnusSyncState) => void;
  onSessionStarted?: (info: { sessionId: string }) => void;
  onSessionRefreshed?: (info: { sessionId: string }) => void;
  onSessionExpired?: (error: OnusSyncError) => void;
  onSessionEnded?: (info: { sessionId: string | null }) => void;
  onError?: (error: OnusSyncError) => void;
  onRetry?: (info: { attempt: number; delayMs: number; error: OnusSyncError }) => void;
}
