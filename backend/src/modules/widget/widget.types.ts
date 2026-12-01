import type { AssistantTone } from '../assistants/assistants.types.js';
import type { WeeklyOpeningHours } from '../businesses/businesses.types.js';

export const WIDGET_INSTALLATION_STATUSES = ['active', 'disabled'] as const;
export type WidgetInstallationStatus = (typeof WIDGET_INSTALLATION_STATUSES)[number];
export const WIDGET_TEMPLATES = ['system', 'professional-dark', 'professional-light', 'minimal'] as const;
export type WidgetTemplate = (typeof WIDGET_TEMPLATES)[number];

export const MAX_ALLOWED_ORIGINS = 10;

export interface WidgetInstallation {
  id: string;
  businessId: string;
  assistantId: string;
  name: string;
  allowedOrigins: string[];
  template: WidgetTemplate;
  status: WidgetInstallationStatus;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWidgetInstallationInput {
  assistantId: string;
  name: string;
  allowedOrigins: string[];
}

export interface UpdateWidgetInstallationInput {
  name?: string;
  allowedOrigins?: string[];
  template?: WidgetTemplate;
  status?: WidgetInstallationStatus;
}

/** Verified visitor session attached to a request by `requireVisitorSession`. */
export interface VisitorContext {
  sessionId: string;
  businessId: string;
  installationId: string;
  assistantId: string;
  origin: string;
  expiresAt: Date;
}

/** Visitor-safe assistant fields returned by the bootstrap endpoint. */
export interface WidgetAssistantProfile {
  displayName: string;
  description: string | null;
  welcomeMessage: string;
  language: string;
  tone: AssistantTone;
}

/** Public business hours used to set visitor expectations during a human handoff. */
export interface WidgetBusinessHours {
  timezone: string | null;
  openingHours: WeeklyOpeningHours | null;
}

export interface VisitorSessionBootstrap {
  token: string;
  expiresAt: Date;
  installationId: string;
  assistant: WidgetAssistantProfile;
  businessHours: WidgetBusinessHours;
  template: WidgetTemplate;
  limits: {
    maxConversations: number;
    maxTurns: number;
  };
}

export interface VisitorMessagesQuery {
  afterSequence: number;
  limit: number;
}
