import type { Assistant } from '../assistants/types.ts';
import type {
  CreateInstallationFormErrors,
  CreateInstallationFormValues,
  CreateWidgetInstallationPayload,
} from './types.ts';

// Limits mirror backend/src/modules/widget/widget.validation.ts and migration 0031. The backend
// stays authoritative; these checks only give owners clear messages before submitting.
export const MAX_INSTALLATION_NAME_LENGTH = 120;
export const MAX_ALLOWED_ORIGINS = 10;
const MAX_ORIGIN_LENGTH = 255;

export const ORIGIN_EXAMPLE = 'https://shop.example.com';

export type OriginCheck = { ok: true; origin: string } | { ok: false; error: string };

/**
 * Check one allowed origin (`scheme://host[:port]`). Surrounding whitespace is trimmed; the
 * rules otherwise match the backend `normalizeOrigin`, so anything accepted here is accepted
 * there. Returns the normalized origin (lowercase host, no trailing slash).
 */
export function checkOrigin(raw: string): OriginCheck {
  const value = raw.trim();

  if (value.length === 0) {
    return { ok: false, error: 'Enter a website origin.' };
  }

  if (value.length > MAX_ORIGIN_LENGTH) {
    return { ok: false, error: `Origins can be at most ${MAX_ORIGIN_LENGTH} characters.` };
  }

  if (value.includes('*')) {
    return { ok: false, error: 'Wildcards are not allowed. Add each website origin separately.' };
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: `Enter a full origin, for example ${ORIGIN_EXAMPLE}.` };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Origins must start with https:// or http://.' };
  }

  if (url.username || url.password) {
    return { ok: false, error: 'Remove the username or password from the origin.' };
  }

  if (url.pathname !== '/' || url.search || url.hash || /[?#]/.test(value)) {
    return {
      ok: false,
      error: `Use only the origin, without a path, query, or fragment (for example ${ORIGIN_EXAMPLE}).`,
    };
  }

  // Rejects forms that only normalize to an origin, such as "https://shop.example.com/x/.." or
  // a default port written out ("https://shop.example.com:443").
  if (value.replace(/\/$/, '').toLowerCase() !== url.origin.toLowerCase()) {
    return { ok: false, error: 'Enter the origin exactly as scheme://host or scheme://host:port.' };
  }

  return { ok: true, origin: url.origin };
}

export function createEmptyInstallationFormValues(): CreateInstallationFormValues {
  return { name: '', assistantId: '', origins: [''] };
}

export type AssistantEligibility = { eligible: true } | { eligible: false; reason: string };

/**
 * A widget session needs a published assistant version that may use public knowledge
 * (backend `createVisitorSession`). Other assistants would yield a dead widget, so they are not
 * offered even though the create endpoint itself would accept them.
 */
export function getAssistantEligibility(assistant: Assistant): AssistantEligibility {
  if (!assistant.publishedVersion) {
    return { eligible: false, reason: 'not published' };
  }

  if (!assistant.publishedVersion.allowedKnowledgeScopes.includes('public')) {
    return { eligible: false, reason: 'public knowledge not allowed' };
  }

  return { eligible: true };
}

export function getAssistantLabel(assistant: Assistant): string {
  return assistant.publishedVersion?.displayName ?? assistant.draftVersion?.displayName ?? 'Untitled assistant';
}

export function hasFormErrors(errors: CreateInstallationFormErrors): boolean {
  return Boolean(
    errors.name || errors.assistantId || errors.originList || errors.origins?.some(Boolean),
  );
}

/** Validate the form; returns field errors and, when valid, the exact request payload. */
export function validateCreateInstallationForm(
  values: CreateInstallationFormValues,
  eligibleAssistantIds: ReadonlySet<string>,
): { errors: CreateInstallationFormErrors; payload: CreateWidgetInstallationPayload | null } {
  const errors: CreateInstallationFormErrors = {};
  const name = values.name.trim();

  if (name.length === 0) {
    errors.name = 'Enter an installation name.';
  } else if (name.length > MAX_INSTALLATION_NAME_LENGTH) {
    errors.name = `Installation name can be at most ${MAX_INSTALLATION_NAME_LENGTH} characters.`;
  }

  if (!values.assistantId) {
    errors.assistantId = 'Select an assistant.';
  } else if (!eligibleAssistantIds.has(values.assistantId)) {
    errors.assistantId = 'Select a published assistant that can use public knowledge.';
  }

  if (values.origins.length < 1 || values.origins.length > MAX_ALLOWED_ORIGINS) {
    errors.originList = `Add between 1 and ${MAX_ALLOWED_ORIGINS} website origins.`;
  }

  const origins: string[] = [];
  const originErrors = values.origins.map((raw) => {
    const result = checkOrigin(raw);

    if (!result.ok) {
      return result.error;
    }

    if (origins.includes(result.origin)) {
      return 'This origin is already in the list.';
    }

    origins.push(result.origin);
    return undefined;
  });

  if (originErrors.some(Boolean)) {
    errors.origins = originErrors;
  }

  return {
    errors,
    payload: hasFormErrors(errors) ? null : { assistantId: values.assistantId, name, allowedOrigins: origins },
  };
}
