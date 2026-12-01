import type { ConversationStatus } from './conversations.types.js';

/**
 * Transitions allowed through `PATCH /conversations/:id`.
 *
 * Human handoff states are entered and left only through the dedicated endpoints:
 * the AI `request_human_handoff` tool (→ `pending_human`), `handoff/accept`
 * (→ `human_active`), and `handoff/return-to-ai` (→ `active`). Those endpoints keep
 * `conversation_handoffs` consistent and apply the assigned-operator/owner check, so a
 * generic status update must not be able to skip them. Staff may still close a
 * conversation from any open state and reopen a closed one.
 */
const ALLOWED_PATCH_TRANSITIONS: Readonly<Record<ConversationStatus, readonly ConversationStatus[]>> = {
  active: ['closed'],
  closed: ['active'],
  pending_human: ['closed'],
  human_active: ['closed'],
};

export type StatusPatchDecision = 'apply' | 'unchanged' | 'rejected';

/**
 * `unchanged` (same status) is accepted as an idempotent no-op so a retried PATCH does not
 * fail; it performs no writes and no side effects.
 */
export function decideStatusPatch(from: ConversationStatus, to: ConversationStatus): StatusPatchDecision {
  if (from === to) return 'unchanged';
  return ALLOWED_PATCH_TRANSITIONS[from].includes(to) ? 'apply' : 'rejected';
}
