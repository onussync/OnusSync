// Mirrors the staff widget-installation contract in backend/src/modules/widget.

export const WIDGET_TEMPLATES = ['system', 'professional-dark', 'professional-light', 'minimal'] as const;
export type WidgetTemplate = (typeof WIDGET_TEMPLATES)[number];

export const WIDGET_INSTALLATION_STATUSES = ['active', 'disabled'] as const;
export type WidgetInstallationStatus = (typeof WIDGET_INSTALLATION_STATUSES)[number];

export interface WidgetInstallation {
  id: string;
  businessId: string;
  assistantId: string;
  name: string;
  allowedOrigins: string[];
  template: WidgetTemplate;
  status: WidgetInstallationStatus;
}

/** Body of `POST /businesses/:businessId/widget-installations`. The business comes from the URL. */
export interface CreateWidgetInstallationPayload {
  assistantId: string;
  name: string;
  allowedOrigins: string[];
}

export interface CreateInstallationFormValues {
  name: string;
  assistantId: string;
  origins: string[];
}

export interface CreateInstallationFormErrors {
  name?: string;
  assistantId?: string;
  /** Per-row origin errors, index-aligned with `CreateInstallationFormValues.origins`. */
  origins?: (string | undefined)[];
  /** Problems with the origin list as a whole (count). */
  originList?: string;
}
