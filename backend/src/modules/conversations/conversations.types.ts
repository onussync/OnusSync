// Channels the AI service understands (its contract is unchanged by the mobile channel).
export const CONVERSATION_CHANNELS = ['playground', 'visitor'] as const;
export type ConversationChannel = (typeof CONVERSATION_CHANNELS)[number];

// Channels stored on a conversation row. Mobile conversations (Mobile 07) are stored as `mobile`
// but are presented to the AI service as `visitor` conversations: the same public-knowledge,
// no-staff-tools policy applies. See toAiChannel in conversations.service.ts.
export const STORED_CONVERSATION_CHANNELS = [...CONVERSATION_CHANNELS, 'mobile', 'web'] as const;
export type StoredConversationChannel = (typeof STORED_CONVERSATION_CHANNELS)[number];

export const CONVERSATION_STATUSES = [
  'active',
  'pending_human',
  'human_active',
  'closed',
] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export const MESSAGE_ROLES = ['user', 'assistant', 'operator', 'system'] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

export type StaffSubmittableMessageRole = 'user' | 'operator';

export type MessageMetadataValue = string | number | boolean | null;
export type MessageMetadata = Record<string, MessageMetadataValue>;

export interface Conversation {
  id: string;
  businessId: string;
  locationId: string | null;
  assistantId: string;
  assistantVersionId: string;
  channel: StoredConversationChannel;
  status: ConversationStatus;
  assignedOperatorUserId: string | null;
  handoffReason: string | null;
  createdByUserId: string | null;
  /** Owning visitor session for `visitor` conversations (Step 12.01); never serialized to staff. */
  visitorSessionId: string | null;
  /** Owning mobile end user for `mobile` conversations (Mobile 07); never serialized to staff. */
  mobileEndUserId: string | null;
  /** Owning web end user for `web` conversations (Web SDK); never serialized to staff. */
  webEndUserId: string | null;
  messageCount: number;
  lastMessageAt: Date | null;
  retainUntil: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConversationMessage {
  id: string;
  businessId: string;
  conversationId: string;
  sequenceNumber: number;
  role: MessageRole;
  authorUserId: string | null;
  content: string;
  metadata: MessageMetadata;
  createdAt: Date;
}

export interface CreateConversationInput {
  assistantId: string;
  locationId: string | null;
  channel: 'playground';
  status: ConversationStatus;
  idempotencyKey: string | null;
}

export interface UpdateConversationStatusInput {
  status: ConversationStatus;
}

export interface CreateMessageInput {
  role: StaffSubmittableMessageRole;
  content: string;
  metadata: MessageMetadata;
  idempotencyKey: string | null;
}

import type { ToolProposalExecutionResult } from './tool-proposal-executor.js';

export type TurnConsentScope = 'lead_capture' | 'appointment_booking';

export interface TurnConsentInput {
  granted: boolean;
  consentText?: string | undefined;
  scope?: TurnConsentScope[] | undefined;
}

export interface CreateTurnInput {
  content: string;
  idempotencyKey: string | null;
  consent?: TurnConsentInput | undefined;
}

export interface ConversationTurnResult {
  conversationId: string;
  assistantVersionId: string;
  userMessage: ConversationMessage;
  assistantMessage: ConversationMessage;
  ai: {
    mode: string;
    model: string;
    promptVersion: string;
    grounded: boolean;
    status: string;
    requestId: string;
    usage: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      latencyMs: number;
    };
  };
  toolExecutions: ToolProposalExecutionResult[];
  created: boolean;
}

export interface ListConversationsFilter {
  channel?: StoredConversationChannel;
  status?: ConversationStatus;
  assistantId?: string;
  locationId?: string;
  limit: number;
  offset: number;
}

export interface ListMessagesQuery {
  limit: number;
  offset: number;
  afterSequence?: number;
}

export interface PaginationMeta {
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

