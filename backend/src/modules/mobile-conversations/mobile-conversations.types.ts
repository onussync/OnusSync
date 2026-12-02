import type { ConversationStatus } from '../conversations/conversations.types.js';

// Mobile 07: conversation API for the Android SDK. Conversations live in the shared conversations
// and conversation_messages tables (channel = 'mobile', owned by the stable mobile end user); there
// is no mobile-specific conversation, AI, or usage store.

export interface MobileConversationRecord {
  id: string;
  status: ConversationStatus;
  messageCount: number;
  createdAt: Date;
  lastMessageAt: Date | null;
}

export interface MobileConversationList {
  conversations: MobileConversationRecord[];
  /** Opaque cursor for the next (older) page, or null when this is the last page. */
  nextCursor: string | null;
}

export interface ListMobileConversationsQuery {
  limit: number;
  /** Decoded keyset cursor: continue strictly after (createdAt, id) in newest-first order. */
  after: { createdAt: string; id: string } | null;
}

/** The authenticated mobile identity every operation is scoped to (from the session, never the client). */
export interface MobileScope {
  businessId: string;
  mobileAppId: string;
  mobileEndUserId: string;
}
