import { ApiClientError } from '../../services/api-client.ts';
import type {
  TrialRecord,
  TrialSettings,
  TrialSettingsWarning,
  TrialSource,
  TrialStatus,
} from '../../types/platform.ts';
import type { StatusBadgeTone } from '../../components/ui/StatusBadge.tsx';

// These limits mirror the Phase 2 backend rules (trials.domain.ts). The server stays authoritative;
// the UI only uses them to give instant feedback before a request is sent.
export const TRIAL_MIN_DAYS = 1;
export const TRIAL_MAX_DAYS = 90;
export const TRIAL_MAX_TOTAL_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

export type DaysParseResult = { ok: true; value: number } | { ok: false; error: string };

/** Parses a whole-number day count typed into an input. */
export function parseTrialDays(raw: string, label = 'Trial duration'): DaysParseResult {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: `${label} must be a whole number of days from ${TRIAL_MIN_DAYS} to ${TRIAL_MAX_DAYS}.` };
  }
  const value = Number(text);
  if (value < TRIAL_MIN_DAYS || value > TRIAL_MAX_DAYS) {
    return { ok: false, error: `${label} must be a whole number of days from ${TRIAL_MIN_DAYS} to ${TRIAL_MAX_DAYS}.` };
  }
  return { ok: true, value };
}

export function validateAuditReason(raw: string): string | null {
  const reason = raw.trim();
  if (!reason) return 'An audit reason is required.';
  if (reason.length > 500) return 'Audit reason must be at most 500 characters.';
  return null;
}

export type DurationChoice = '7' | '14' | 'custom';

export function durationChoiceFor(days: number, presets: readonly number[]): DurationChoice {
  return presets.includes(days) ? (String(days) as DurationChoice) : 'custom';
}

/** Mirrors the backend: an extension counts from the later of the current end and now. */
export function previewExtension(
  trial: Pick<TrialRecord, 'startedAt' | 'endsAt'>,
  extendDays: number,
  now: Date,
): { newEndsAt: Date; totalDays: number; exceedsTotalLimit: boolean } {
  const currentEnd = new Date(trial.endsAt);
  const base = currentEnd.getTime() > now.getTime() ? currentEnd : now;
  const newEndsAt = new Date(base.getTime() + extendDays * DAY_MS);
  const totalDays = Math.ceil((newEndsAt.getTime() - new Date(trial.startedAt).getTime()) / DAY_MS);
  return { newEndsAt, totalDays, exceedsTotalLimit: totalDays > TRIAL_MAX_TOTAL_DAYS };
}

/** Only a trial that is still a trialing subscription (active or just elapsed) can be extended. */
export function canExtendTrial(trial: Pick<TrialRecord, 'status' | 'subscriptionId'>): boolean {
  return trial.subscriptionId !== null && (trial.status === 'active' || trial.status === 'expired');
}

export const TRIAL_STATUS_LABELS: Record<TrialStatus, string> = {
  active: 'Active',
  expired: 'Expired',
  converted: 'Converted',
  ended: 'Ended',
  no_subscription: 'No subscription',
};

export const TRIAL_STATUS_TONES: Record<TrialStatus, StatusBadgeTone> = {
  active: 'success',
  expired: 'error',
  converted: 'info',
  ended: 'neutral',
  no_subscription: 'neutral',
};

export const TRIAL_SOURCE_LABELS: Record<TrialSource, string> = {
  auto: 'Automatic',
  admin: 'Manual',
  legacy: 'Legacy',
};

export function formatRemainingDays(trial: Pick<TrialRecord, 'status' | 'remainingDays'>): string {
  if (trial.status !== 'active') return '—';
  return trial.remainingDays === 1 ? '1 day' : `${trial.remainingDays} days`;
}

export function formatDaysDelta(days: number): string {
  return `${days > 0 ? '+' : ''}${days} ${Math.abs(days) === 1 ? 'day' : 'days'}`;
}

export const TRIAL_WARNING_MESSAGES: Record<TrialSettingsWarning, string> = {
  NO_PLAN_CONFIGURED:
    'No active trial plan is configured. New businesses will NOT receive an automatic trial until you select an active plan.',
  PLAN_NOT_FOUND:
    'The configured trial plan no longer exists. New businesses will NOT receive an automatic trial until you select an active plan.',
  PLAN_INACTIVE:
    'The configured trial plan is inactive. New businesses will NOT receive an automatic trial until you select an active plan.',
  INVALID_DURATION:
    'The configured trial duration is invalid. New businesses will NOT receive an automatic trial until you save a duration from 1 to 90 days.',
};

/** Warning shown for the saved settings, or for a draft that would leave automatic trials unusable. */
export function trialSettingsWarning(
  saved: TrialSettings,
  draft: { enabled: boolean; planId: string },
  activePlanIds: ReadonlySet<string>,
): string | null {
  if (saved.warning && draft.enabled === saved.autoTrialEnabled && draft.planId === (saved.planId ?? '')) {
    return TRIAL_WARNING_MESSAGES[saved.warning];
  }
  if (draft.enabled && (!draft.planId || !activePlanIds.has(draft.planId))) {
    return TRIAL_WARNING_MESSAGES.NO_PLAN_CONFIGURED;
  }
  return null;
}

/** Maps an API failure to a message the administrator can act on, without leaking internals. */
export function describeTrialError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    if (error.status === 403) {
      return 'You do not have permission to manage trials. A platform administrator account is required.';
    }
    if (error.code === 'TRIAL_AVAILABILITY_DISABLED') {
      return 'Manual trial assignment is disabled in Platform Settings (Billing → Trial availability). Enable it to assign trials.';
    }
    return `${error.message} (${error.code})`;
  }
  return fallback;
}

/** The API identifies administrators by id only, so the actor is shown as a short id. */
export function describeActor(event: { actorType: 'system' | 'platform_admin'; platformAdminId: string | null }): string {
  if (event.actorType === 'system') return 'System (automatic)';
  return event.platformAdminId ? `Platform admin ${event.platformAdminId.slice(0, 8)}` : 'Platform admin';
}

