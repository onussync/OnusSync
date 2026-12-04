/**
 * Free trial rules. Pure functions only (no database, no clock reads) so they can be unit tested
 * and shared by registration, the administrator APIs and the list/history responses.
 */

export const TRIAL_MIN_DAYS = 1;
/** Longest trial that can be created (automatically or by an administrator). */
export const TRIAL_MAX_DAYS = 90;
/** Longest single extension. */
export const TRIAL_MAX_EXTENSION_DAYS = 90;
/** Longest a trial may run in total, from its start to its (extended) end. */
export const TRIAL_MAX_TOTAL_DAYS = 180;

export const DAY_MS = 24 * 60 * 60 * 1000;

export type TrialSource = 'auto' | 'admin' | 'legacy';

/**
 * Derived on read, never stored, so an elapsed trial is reported as expired even before any
 * background job exists to record it.
 *  - active:    the subscription is still a trial and its end is in the future
 *  - expired:   the subscription is still a trial but its end has passed (no service)
 *  - converted: the business moved on to a non-trial state (paid/active subscription)
 *  - ended:     the subscription was cancelled, suspended or expired by an administrator
 *  - no_subscription: the claim has no linked subscription anymore
 */
export type TrialStatus = 'active' | 'expired' | 'converted' | 'ended' | 'no_subscription';

export function isValidTrialDuration(days: unknown): days is number {
  return Number.isInteger(days) && (days as number) >= TRIAL_MIN_DAYS && (days as number) <= TRIAL_MAX_DAYS;
}

export function isValidTrialExtension(days: unknown): days is number {
  return Number.isInteger(days) && (days as number) >= TRIAL_MIN_DAYS && (days as number) <= TRIAL_MAX_EXTENSION_DAYS;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Whole days left, rounded up so "ends in 3 hours" reads as 1 day; 0 once the end has passed. */
export function remainingTrialDays(endsAt: Date, now: Date): number {
  const remainingMs = endsAt.getTime() - now.getTime();
  return remainingMs <= 0 ? 0 : Math.ceil(remainingMs / DAY_MS);
}

export function deriveTrialStatus(
  subscription: { status: string; trialEndsAt: Date | null } | null,
  now: Date,
): TrialStatus {
  if (subscription === null) return 'no_subscription';
  if (subscription.status === 'trialing') {
    return subscription.trialEndsAt !== null && now < subscription.trialEndsAt ? 'active' : 'expired';
  }
  if (subscription.status === 'active' || subscription.status === 'past_due') return 'converted';
  return 'ended';
}

export interface TrialExtensionResult {
  newEndsAt: Date;
  totalDays: number;
}

/**
 * New end for an extension. The extension counts from the later of the current end and `now`, so an
 * elapsed trial that is extended by N days gives the business N usable days, not N days that
 * partly or wholly lie in the past. The total length (start to new end) must not pass the cap.
 */
export function computeTrialExtension(
  startedAt: Date,
  currentEndsAt: Date,
  extendDays: number,
  now: Date,
): TrialExtensionResult | { error: 'TRIAL_EXTENSION_LIMIT'; maxTotalDays: number } {
  const base = currentEndsAt.getTime() > now.getTime() ? currentEndsAt : now;
  const newEndsAt = addDays(base, extendDays);
  const totalDays = Math.ceil((newEndsAt.getTime() - startedAt.getTime()) / DAY_MS);
  if (totalDays > TRIAL_MAX_TOTAL_DAYS) {
    return { error: 'TRIAL_EXTENSION_LIMIT', maxTotalDays: TRIAL_MAX_TOTAL_DAYS };
  }
  return { newEndsAt, totalDays };
}
