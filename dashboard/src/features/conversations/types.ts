export const CHANNELS = ['playground', 'visitor', 'mobile'] as const;
export type ConversationChannel = typeof CHANNELS[number];
export const STATUSES = ['active', 'pending_human', 'human_active', 'closed'] as const;
export type ConversationStatus = typeof STATUSES[number];
export interface Conversation {
  id: string; businessId: string; assistantId: string; assistantVersionId: string;
  locationId: string | null; channel: ConversationChannel; status: ConversationStatus;
  assignedOperatorUserId?: string | null; handoffReason?: string | null;
  messageCount: number; createdAt: string; updatedAt: string;
}

export interface ConversationHandoff {
  id: string;
  businessId: string;
  locationId: string | null;
  conversationId: string;
  requestedByActorType: 'staff' | 'visitor' | 'ai';
  requestedByUserId: string | null;
  assignedOperatorUserId: string | null;
  status: 'pending' | 'accepted' | 'resolved' | 'cancelled';
  reason: string;
  acceptedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface Message {
  id: string; businessId: string; conversationId: string; sequenceNumber: number;
  role: 'user' | 'assistant' | 'operator' | 'system'; content: string; createdAt: string;
  metadata: Record<string, string | number | boolean | null>;
}
export interface Pagination { limit: number; offset: number; total: number; hasMore: boolean }
export type TurnConsentScope = 'lead_capture' | 'appointment_booking';

export interface TurnConsentPayload {
  granted: true;
  consentText: string;
  scope: TurnConsentScope[];
}

export interface ToolExecutionSummary {
  toolName: string;
  status: 'executed' | 'replayed' | 'recorded' | 'rejected' | 'failed';
  code?: string;
  message: string;
  resourceType?: 'lead' | 'booking_request' | 'human_handoff';
  resourceId?: string;
  bookingStatus?: string;
}

export interface Turn {
  businessId: string; conversationId: string; assistantVersionId: string;
  userMessage: Message; assistantMessage: Message; idempotentReplay: boolean;
  ai: {
    mode: string; model: string; promptVersion: string; grounded: boolean; status: string; requestId: string;
    usage: { inputTokens: number; outputTokens: number; totalTokens: number; latencyMs: number }
  };
  toolExecutions: ToolExecutionSummary[];
}
