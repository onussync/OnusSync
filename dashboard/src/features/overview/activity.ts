import type { Conversation, ConversationStatus } from '../conversations/types.ts';

/** How many rows each Overview activity card shows. */
export const OVERVIEW_ACTIVITY_LIMIT = 5;

export interface ConversationStatusView {
  label: string;
  tone: 'success' | 'warning' | 'info' | 'neutral';
}

export function describeConversationStatus(status: ConversationStatus): ConversationStatusView {
  switch (status) {
    case 'active':
      return { label: 'AI active', tone: 'success' };
    case 'pending_human':
      return { label: 'Waiting for staff', tone: 'warning' };
    case 'human_active':
      return { label: 'Staff replying', tone: 'info' };
    case 'closed':
      return { label: 'Closed', tone: 'neutral' };
  }
}

export function conversationLink(conversation: Pick<Conversation, 'id' | 'businessId'>): string {
  const params = new URLSearchParams({ workspace: conversation.businessId, conversation: conversation.id });
  return `/conversations?${params.toString()}`;
}

export function approvalLink(approvalId: string): string {
  return `/approvals?${new URLSearchParams({ approval: approvalId }).toString()}`;
}

/** Short, locale-aware timestamp; falls back to the raw value if it cannot be parsed. */
export function formatActivityTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
