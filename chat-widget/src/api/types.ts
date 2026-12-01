// Visitor API contract (backend Steps 12.01 / 12.01b). Responses are untrusted input and are
// validated by `parse.ts` before use.

export type ConversationStatus = 'active' | 'pending_human' | 'human_active' | 'closed';
export type VisitorMessageRole = 'user' | 'assistant' | 'operator';
export type ConsentScope = 'lead_capture' | 'appointment_booking';
export type WidgetTemplate = 'system' | 'professional-dark' | 'professional-light' | 'minimal';

export interface AssistantProfile {
  displayName: string;
  description: string | null;
  welcomeMessage: string;
  language: string;
  tone: string;
}

export type Weekday = 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
export type DayBusinessHours = { closed: true } | { closed: false; open: string; close: string };

export interface BusinessHoursInfo {
  timezone: string | null;
  openingHours: Record<Weekday, DayBusinessHours> | null;
}

export interface SessionInfo {
  token: string;
  expiresAt: string;
  assistant: AssistantProfile;
  businessHours?: BusinessHoursInfo | null;
  template?: WidgetTemplate;
  limits: { maxConversations: number; maxTurns: number };
}

export interface ConversationInfo {
  id: string;
  status: ConversationStatus;
}

export interface Citation {
  sourceId: string;
  title: string;
}

export interface VisitorMessage {
  id: string;
  sequenceNumber: number;
  role: VisitorMessageRole;
  content: string;
  citations: Citation[];
  createdAt: string;
}

export interface VisitorAction {
  toolName: string;
  status: string;
  code?: string;
  resourceType?: string;
  bookingStatus?: string;
}

export interface TurnResult {
  userMessage: VisitorMessage;
  assistantMessage: VisitorMessage;
  grounded: boolean;
  actions: VisitorAction[];
  idempotentReplay: boolean;
}

export interface MessagePage {
  messages: VisitorMessage[];
  hasMore: boolean;
}

export interface ConsentInput {
  granted: true;
  consentText: string;
  scope: ConsentScope[];
}
