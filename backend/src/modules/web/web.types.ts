import type { WidgetAssistantProfile } from '../widget/widget.types.js';
import type { ConversationStatus } from '../conversations/conversations.types.js';
import type { ResolvedMobileAppUiConfig } from '../mobile-apps/mobile-apps.types.js';

export type WebAppStatus = 'active' | 'disabled';

export interface ResolvedWebApp {
  id: string;
  businessId: string;
  businessActive: boolean;
  assistantId: string;
  publicAppId: string;
  name: string;
  allowedOrigins: string[];
  status: WebAppStatus;
  config: Record<string, unknown>;
  assistant: WidgetAssistantProfile;
}

export interface WebScope {
  businessId: string;
  webAppId: string;
  webEndUserId: string;
}

export interface WebConfigResponse {
  publicAppId: string;
  assistant: WidgetAssistantProfile;
  ui: ResolvedMobileAppUiConfig;
}

export interface IssuedWebSession {
  sessionId: string;
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  refreshOperationId: string;
  assistant: WidgetAssistantProfile;
  ui: ResolvedMobileAppUiConfig;
}

export interface RefreshedWebSession {
  sessionId: string;
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  refreshOperationId: string;
}

export interface WebConversationRecord {
  id: string;
  status: ConversationStatus;
  messageCount: number;
  createdAt: Date;
  lastMessageAt: Date | null;
}

export interface WebConversationCursor {
  createdAt: string;
  id: string;
}

export interface ListWebConversationsQuery {
  limit: number;
  after: WebConversationCursor | null;
}

export interface WebConversationList {
  conversations: WebConversationRecord[];
  nextCursor: string | null;
}
