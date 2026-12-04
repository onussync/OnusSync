import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SECTION_PATHS, resolveSectionFromPathname } from '../src/config/routes.ts';
import {
  describeActor,
  canExtendTrial,
  describeTrialError,
  durationChoiceFor,
  formatDaysDelta,
  formatRemainingDays,
  parseTrialDays,
  previewExtension,
  trialSettingsWarning,
  validateAuditReason,
} from '../src/features/trials/trial-rules.ts';
import { ApiClientError, setCsrfToken } from '../src/services/api-client.ts';
import {
  assignPlatformTrial,
  extendPlatformTrial,
  fetchPlatformTrialHistory,
  fetchPlatformTrials,
  fetchPlatformTrialSettings,
  updatePlatformTrialSettings,
} from '../src/services/platform-api.ts';
import type { TrialSettings } from '../src/types/platform.ts';

const SUB_ID = '22222222-2222-4222-8222-222222222222';
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

function settings(overrides: Partial<TrialSettings> = {}): TrialSettings {
  return {
    autoTrialEnabled: true,
    durationDays: 14,
    presets: [7, 14],
    minDays: 1,
    maxDays: 90,
    planId: 'plan-1',
    plan: { id: 'plan-1', name: 'Starter', currency: 'USD', isActive: true },
    manualAssignmentEnabled: true,
    warning: null,
    ...overrides,
  };
}

test('trial endpoints target the Phase 2 billing APIs and send CSRF on mutations only', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null; body: unknown }> = [];
  setCsrfToken('csrf-trials');
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      csrf: new Headers(init?.headers).get('x-csrf-token'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    await fetchPlatformTrialSettings();
    await updatePlatformTrialSettings({ autoTrialDurationDays: 21, reason: 'Longer pilot' });
    await fetchPlatformTrials({ status: 'active', search: ' dental ', limit: 25, offset: 50 });
    await fetchPlatformTrials({});
    await assignPlatformTrial({ businessId: 'b', planId: 'p', durationDays: 10, billingInterval: 'monthly', reason: 'r' });
    await extendPlatformTrial(SUB_ID, { extendDays: 7, reason: 'r' });
    await fetchPlatformTrialHistory(SUB_ID);

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [
        'GET /api/v1/platform/billing/trial-settings',
        'PATCH /api/v1/platform/billing/trial-settings',
        'GET /api/v1/platform/billing/trials?status=active&search=dental&limit=25&offset=50',
        'GET /api/v1/platform/billing/trials',
        'POST /api/v1/platform/billing/trials',
        `POST /api/v1/platform/billing/subscriptions/${SUB_ID}/trial/extend`,
        `GET /api/v1/platform/billing/subscriptions/${SUB_ID}/trial-history`,
      ],
    );
    for (const call of calls) {
      assert.equal(call.csrf, call.method === 'GET' ? null : 'csrf-trials', `${call.method} ${call.url}`);
    }
    assert.deepEqual(calls[1]!.body, { autoTrialDurationDays: 21, reason: 'Longer pilot' });
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('duration validation accepts 1-90 whole days and rejects everything else', () => {
  for (const ok of ['1', '7', '14', '90', ' 30 ']) {
    assert.deepEqual(parseTrialDays(ok), { ok: true, value: Number(ok.trim()) });
  }
  for (const bad of ['', '0', '91', '-3', '1.5', '1e1', 'abc', '07x', '999999']) {
    assert.equal(parseTrialDays(bad).ok, false, `"${bad}" must be rejected`);
  }
  const rejected = parseTrialDays('0', 'Extension');
  assert.ok(!rejected.ok && rejected.error.startsWith('Extension must be'));
  assert.equal(durationChoiceFor(7, [7, 14]), '7');
  assert.equal(durationChoiceFor(14, [7, 14]), '14');
  assert.equal(durationChoiceFor(30, [7, 14]), 'custom');
});

test('audit reason is required and capped at 500 characters', () => {
  assert.equal(validateAuditReason('   '), 'An audit reason is required.');
  assert.equal(validateAuditReason('ok'), null);
  assert.match(validateAuditReason('x'.repeat(501)) ?? '', /at most 500/);
});

test('extension preview counts from the later of the end and now, and enforces the 180-day total', () => {
  const now = new Date('2026-12-10T00:00:00.000Z');
  const running = { startedAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-15T00:00:00.000Z' };
  const fromEnd = previewExtension(running, 7, now);
  assert.equal(fromEnd.newEndsAt.toISOString(), '2026-12-22T00:00:00.000Z');
  assert.equal(fromEnd.totalDays, 21);
  assert.equal(fromEnd.exceedsTotalLimit, false);

  const elapsed = { startedAt: '2026-11-01T00:00:00.000Z', endsAt: '2026-11-15T00:00:00.000Z' };
  assert.equal(previewExtension(elapsed, 5, now).newEndsAt.toISOString(), '2026-12-15T00:00:00.000Z');

  const long = { startedAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-06-20T00:00:00.000Z' };
  assert.equal(previewExtension(long, 90, new Date('2026-06-01T00:00:00.000Z')).exceedsTotalLimit, true);
});

test('only still-trialing subscriptions can be extended', () => {
  assert.equal(canExtendTrial({ status: 'active', subscriptionId: SUB_ID }), true);
  assert.equal(canExtendTrial({ status: 'expired', subscriptionId: SUB_ID }), true);
  assert.equal(canExtendTrial({ status: 'converted', subscriptionId: SUB_ID }), false);
  assert.equal(canExtendTrial({ status: 'ended', subscriptionId: SUB_ID }), false);
  assert.equal(canExtendTrial({ status: 'no_subscription', subscriptionId: null }), false);
  assert.equal(canExtendTrial({ status: 'active', subscriptionId: null }), false);
});

test('display helpers format remaining days, deltas, and actors', () => {
  assert.equal(formatRemainingDays({ status: 'active', remainingDays: 1 }), '1 day');
  assert.equal(formatRemainingDays({ status: 'active', remainingDays: 9 }), '9 days');
  assert.equal(formatRemainingDays({ status: 'expired', remainingDays: 0 }), '—');
  assert.equal(formatDaysDelta(14), '+14 days');
  assert.equal(formatDaysDelta(1), '+1 day');
  assert.equal(describeActor({ actorType: 'system', platformAdminId: null }), 'System (automatic)');
  assert.equal(
    describeActor({ actorType: 'platform_admin', platformAdminId: 'abcdef12-0000-4000-8000-000000000000' }),
    'Platform admin abcdef12',
  );
});

test('missing-plan warning appears for saved and draft settings, and not for a healthy config', () => {
  const active = new Set(['plan-1']);
  assert.equal(trialSettingsWarning(settings(), { enabled: true, planId: 'plan-1' }, active), null);
  assert.match(
    trialSettingsWarning(settings({ planId: null, plan: null, warning: 'NO_PLAN_CONFIGURED' }), { enabled: true, planId: '' }, active) ?? '',
    /No active trial plan/,
  );
  assert.match(
    trialSettingsWarning(settings({ plan: { id: 'plan-1', name: 'Starter', currency: 'USD', isActive: false }, warning: 'PLAN_INACTIVE' }), { enabled: true, planId: 'plan-1' }, new Set()) ?? '',
    /inactive/,
  );
  // Draft turns automatic trials on without a plan.
  assert.match(
    trialSettingsWarning(settings({ autoTrialEnabled: false }), { enabled: true, planId: '' }, active) ?? '',
    /No active trial plan/,
  );
  // Disabled with no plan is not a problem.
  assert.equal(trialSettingsWarning(settings({ autoTrialEnabled: false, planId: null, plan: null }), { enabled: false, planId: '' }, active), null);
});

test('API errors map to actionable messages (permission, disabled availability, generic, unknown)', () => {
  const api = (status: number, code: string, message: string) => new ApiClientError({ status, code, message });
  assert.match(describeTrialError(api(403, 'FORBIDDEN', 'x'), 'fb'), /do not have permission/);
  assert.match(describeTrialError(api(409, 'TRIAL_AVAILABILITY_DISABLED', 'x'), 'fb'), /disabled in Platform Settings/);
  assert.equal(
    describeTrialError(api(409, 'TRIAL_ALREADY_CLAIMED', 'This business has already used its free trial.'), 'fb'),
    'This business has already used its free trial. (TRIAL_ALREADY_CLAIMED)',
  );
  assert.equal(describeTrialError(new Error('boom'), 'Failed to load trials.'), 'Failed to load trials.');
});

test('trials route is registered', () => {
  assert.equal(SECTION_PATHS.trials, '/trials');
  assert.equal(resolveSectionFromPathname('/trials'), 'trials');
});

test('trial UI keeps confirmation, Escape handling, async guards, and the nav entry', () => {
  const dialog = read('../src/features/trials/TrialDialog.tsx');
  const action = read('../src/features/trials/TrialActionModal.tsx');
  const card = read('../src/features/trials/TrialSettingsCard.tsx');
  const view = read('../src/features/trials/TrialsView.tsx');
  const shell = read('../src/layouts/PlatformShell.tsx');
  assert.match(dialog, /event\.key === 'Escape'/);
  assert.match(action, /Confirm assignment/);
  assert.match(action, /Confirm extension/);
  assert.match(card, /Confirm & save/);
  assert.match(view, /listSeq/);
  assert.match(view, /isAbortError/);
  assert.match(shell, /'billing', 'trials'/);
});
