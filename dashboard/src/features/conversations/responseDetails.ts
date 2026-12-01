// Step 11.03: read-only interpretation of persisted assistant-message metadata for the staff
// playground. Everything here treats metadata as untrusted: it only ever returns values that
// are safe to render as text, and it never returns source text (the backend does not store
// it on messages; citations carry only document/chunk identifiers and a title).
import { ApiClientError } from '../../services/api/client.ts';
import type { Conversation, Message, ToolExecutionSummary } from './types.ts';

export interface DisplayCitation {
  sourceId: string;
  chunkId: string;
  title: string;
}

export interface ParsedCitations {
  citations: DisplayCitation[];
  /** Entries present in the stored JSON that could not be shown (malformed or oversized). */
  unreadable: number;
  /** The stored value existed but was not a JSON array. */
  malformed: boolean;
}

const MAX_TITLE_LENGTH = 200;
const MAX_CITATIONS = 20;
// Same shape rule the AI service applies to exported trace identifiers (Step 10.01).
const IDENTIFIER = /^[A-Za-z0-9._:=-]{1,128}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function cleanTitle(raw: string): string {
  const flattened = raw.replace(/\s+/g, ' ').trim();
  return flattened.length > MAX_TITLE_LENGTH ? `${flattened.slice(0, MAX_TITLE_LENGTH - 1)}…` : flattened;
}

export function parseCitations(raw: unknown): ParsedCitations {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
    return { citations: [], unreadable: 0, malformed: false };
  }
  if (typeof raw !== 'string') return { citations: [], unreadable: 0, malformed: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { citations: [], unreadable: 0, malformed: true };
  }
  if (!Array.isArray(parsed)) return { citations: [], unreadable: 0, malformed: true };

  const seen = new Set<string>();
  const citations: DisplayCitation[] = [];
  let unreadable = 0;
  for (const item of parsed) {
    if (
      !isRecord(item) ||
      typeof item.sourceId !== 'string' || !IDENTIFIER.test(item.sourceId) ||
      typeof item.chunkId !== 'string' || !IDENTIFIER.test(item.chunkId) ||
      typeof item.title !== 'string' || !item.title.trim()
    ) {
      unreadable += 1;
      continue;
    }
    if (seen.has(item.chunkId)) continue;
    seen.add(item.chunkId);
    if (citations.length >= MAX_CITATIONS) {
      unreadable += 1;
      continue;
    }
    // Copy only the three allowlisted fields so extra keys (for example a future `text`)
    // can never reach the DOM through this path.
    citations.push({ sourceId: item.sourceId, chunkId: item.chunkId, title: cleanTitle(item.title) });
  }
  return { citations, unreadable, malformed: false };
}

export function parseToolExecutions(raw: unknown): ToolExecutionSummary[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ToolExecutionSummary =>
        isRecord(item) &&
        typeof item.toolName === 'string' &&
        typeof item.status === 'string' &&
        typeof item.message === 'string',
    );
  } catch {
    return [];
  }
}

/**
 * The correlation ID shared by Node.js, FastAPI, and the redacted LangSmith trace
 * (`request_id`). It is a reference only: trace contents are never fetched by the dashboard.
 */
export function traceReference(metadata: Message['metadata']): string | null {
  const value = metadata.requestId;
  return typeof value === 'string' && IDENTIFIER.test(value) ? value : null;
}

export type ResponseState = 'grounded' | 'abstained' | 'ungrounded' | 'unknown';

export interface ResponseClassification {
  state: ResponseState;
  label: string;
  tone: 'success' | 'warning' | 'neutral';
  description: string;
}

export function classifyAssistantResponse(metadata: Message['metadata']): ResponseClassification {
  const status = metadata.aiStatus;
  if (status === 'abstained') {
    return {
      state: 'abstained',
      label: 'Abstained',
      tone: 'warning',
      description: 'The assistant declined to answer because the approved knowledge did not support an answer.',
    };
  }
  if (metadata.grounded === true) {
    return {
      state: 'grounded',
      label: 'Grounded',
      tone: 'success',
      description: 'Answer supported by approved knowledge sources.',
    };
  }
  if (status === 'completed' || metadata.grounded === false) {
    return {
      state: 'ungrounded',
      label: 'Not grounded',
      tone: 'neutral',
      description: 'Answer was not drawn from knowledge sources (for example a greeting or a tool result).',
    };
  }
  return {
    state: 'unknown',
    label: 'Status unavailable',
    tone: 'neutral',
    description: 'This response has no recorded grounding status.',
  };
}

export type AiAvailabilityState = 'active' | 'paused_handoff' | 'paused_approval' | 'closed' | 'not_playground';

export interface AiAvailability {
  state: AiAvailabilityState;
  canSubmit: boolean;
  label: string;
  reason: string;
}

/**
 * AI replies are allowed only when the backend reports `active` and no approval is pending.
 * Any other backend status is shown as paused; the UI never infers "active" on its own.
 */
export function aiAvailability(conversation: Pick<Conversation, 'status' | 'channel'>, pendingApprovalCount: number): AiAvailability {
  if (conversation.status === 'closed') {
    return { state: 'closed', canSubmit: false, label: 'AI off · closed', reason: 'AI replies are disabled because this conversation is closed.' };
  }
  if (conversation.status === 'pending_human' || conversation.status === 'human_active') {
    return {
      state: 'paused_handoff',
      canSubmit: false,
      label: 'AI paused · human handoff',
      reason: conversation.status === 'pending_human'
        ? 'AI replies are paused: a human handoff was requested and is waiting for an operator.'
        : 'AI replies are paused while a human operator handles this conversation.',
    };
  }
  if (pendingApprovalCount > 0) {
    return { state: 'paused_approval', canSubmit: false, label: 'AI paused · approval pending', reason: 'AI turn submission is paused while a booking approval is pending.' };
  }
  if (conversation.channel !== 'playground') {
    return { state: 'not_playground', canSubmit: false, label: 'AI active', reason: 'Staff can send AI turns only in playground conversations.' };
  }
  return { state: 'active', canSubmit: true, label: 'AI active', reason: '' };
}

/**
 * Status values staff may pick in the status selector. Handoff states are changed only through
 * the handoff actions (accept / return to AI), so the selector cannot move a conversation in or
 * out of human handling and skip the ownership checks those endpoints apply.
 */
export function selectableStatuses(current: Conversation['status']): Conversation['status'][] {
  if (current === 'pending_human' || current === 'human_active') return [current, 'closed'];
  if (current === 'closed') return ['closed', 'active'];
  return ['active', 'closed'];
}

export type TurnFailureKind = 'unavailable' | 'failed';

/** Distinguishes "AI cannot answer right now" from other failed turns. Nothing is persisted in either case. */
export function describeTurnFailure(error: unknown): { kind: TurnFailureKind; title: string } {
  if (error instanceof ApiClientError && ['AI_SERVICE_UNAVAILABLE', 'AI_SERVICE_TIMEOUT', 'AI_RATE_LIMITED'].includes(error.code)) {
    return { kind: 'unavailable', title: 'AI response unavailable' };
  }
  return { kind: 'failed', title: 'AI response failed' };
}
