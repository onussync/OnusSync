// Timing for the proactive session-expiry check. The backend session has an absolute
// expiry (`session.expiresAt`); at that moment the dashboard re-verifies with /auth/me
// instead of trusting the browser clock alone.

export const SESSION_EXPIRED_NOTICE = 'Your session has expired. Please sign in again.';

// Check slightly after the stated expiry so the server agrees the session has ended.
const EXPIRY_GRACE_MS = 1_000;
// When the server still accepted a session the client believed expired (clock skew) or
// the check itself failed, wait at least this long before asking again.
export const SESSION_RECHECK_MIN_DELAY_MS = 60_000;
// setTimeout treats delays above 2^31-1 ms (~24.8 days) as 0 and would fire at once.
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export function getSessionCheckDelayMs(
  expiresAt: string,
  now: number,
  alreadyChecked: boolean,
): number | null {
  const expiry = Date.parse(expiresAt);

  if (!Number.isFinite(expiry)) {
    return null;
  }

  const untilExpiry = Math.max(expiry - now, 0) + EXPIRY_GRACE_MS;
  const delay = alreadyChecked ? Math.max(untilExpiry, SESSION_RECHECK_MIN_DELAY_MS) : untilExpiry;
  return Math.min(delay, MAX_TIMER_DELAY_MS);
}
