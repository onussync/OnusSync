import { useMemo, useState, type FormEvent } from 'react';
import { Alert } from '../../components/ui/Alert.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { Skeleton } from '../../components/ui/Skeleton.tsx';
import type { SubscriptionPlanRecord, TrialSettings } from '../../types/platform.ts';
import { TrialDialog } from './TrialDialog.tsx';
import {
  durationChoiceFor,
  parseTrialDays,
  TRIAL_MAX_DAYS,
  TRIAL_MIN_DAYS,
  trialSettingsWarning,
  validateAuditReason,
  type DurationChoice,
} from './trial-rules.ts';

export interface TrialSettingsChange {
  autoTrialEnabled?: boolean;
  autoTrialDurationDays?: number;
  autoTrialPlanId?: string | null;
  reason: string;
}

interface TrialSettingsCardProps {
  settings: TrialSettings | null;
  activePlans: SubscriptionPlanRecord[];
  loading: boolean;
  loadError: string | null;
  onRetry: () => void;
  onSave: (change: TrialSettingsChange) => Promise<void>;
}

export function TrialSettingsCard({
  settings,
  activePlans,
  loading,
  loadError,
  onRetry,
  onSave,
}: TrialSettingsCardProps) {
  const [enabled, setEnabled] = useState(false);
  const [choice, setChoice] = useState<DurationChoice>('14');
  const [customDays, setCustomDays] = useState('14');
  const [planId, setPlanId] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Re-seed the draft whenever the saved settings change (first load, after a save, after a reload).
  const [seededFrom, setSeededFrom] = useState<TrialSettings | null>(null);
  if (settings && settings !== seededFrom) {
    setSeededFrom(settings);
    setEnabled(settings.autoTrialEnabled);
    setChoice(durationChoiceFor(settings.durationDays, settings.presets));
    setCustomDays(String(settings.durationDays));
    setPlanId(settings.planId ?? '');
  }

  const activePlanIds = useMemo(() => new Set(activePlans.map((p) => p.id)), [activePlans]);

  const durationResult = parseTrialDays(choice === 'custom' ? customDays : choice);
  const duration = durationResult.ok ? durationResult.value : null;

  const change = useMemo(() => {
    if (!settings) return null;
    const next: Omit<TrialSettingsChange, 'reason'> = {};
    const lines: string[] = [];
    if (enabled !== settings.autoTrialEnabled) {
      next.autoTrialEnabled = enabled;
      lines.push(`Automatic trials: ${settings.autoTrialEnabled ? 'enabled' : 'disabled'} → ${enabled ? 'enabled' : 'disabled'}`);
    }
    if (duration !== null && duration !== settings.durationDays) {
      next.autoTrialDurationDays = duration;
      lines.push(`Duration: ${settings.durationDays} → ${duration} days`);
    }
    if (planId !== (settings.planId ?? '')) {
      next.autoTrialPlanId = planId === '' ? null : planId;
      const name = activePlans.find((p) => p.id === planId)?.name ?? 'none';
      lines.push(`Trial plan: ${settings.plan?.name ?? 'none'} → ${name}`);
    }
    return { next, lines };
  }, [settings, enabled, duration, planId, activePlans]);

  const dirty = (change?.lines.length ?? 0) > 0;
  const warning = settings ? trialSettingsWarning(settings, { enabled, planId }, activePlanIds) : null;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!settings || !change) return;
    if (!durationResult.ok) {
      setValidationError(durationResult.error);
      return;
    }
    if (enabled && (!planId || !activePlanIds.has(planId))) {
      setValidationError('Select an active trial plan before enabling automatic trials.');
      return;
    }
    if (!dirty) return;
    setValidationError(null);
    setReason('');
    setConfirming(true);
  }

  function closeConfirm() {
    setConfirming(false);
    setValidationError(null);
  }

  async function handleConfirm(event: FormEvent) {
    event.preventDefault();
    if (submitting || !change) return;
    const reasonError = validateAuditReason(reason);
    if (reasonError) {
      setValidationError(reasonError);
      return;
    }
    setValidationError(null);
    setSubmitting(true);
    try {
      await onSave({ ...change.next, reason: reason.trim() });
      setConfirming(false);
    } catch (error) {
      // Keep the dialog open so the administrator can retry or cancel.
      setValidationError(error instanceof Error ? error.message : 'Failed to save trial settings.');
    } finally {
      setSubmitting(false);
    }
  }

  const inputsDisabled = !settings || loading;

  return (
    <section className="sa-card" aria-label="Trial settings">
      <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>Automatic Trial Settings</h3>
      <p style={{ margin: '0 0 12px', fontSize: 'var(--text-sm)', color: 'var(--color-text-muted)' }}>
        Applies to businesses created from now on. Existing trials keep their dates.
      </p>

      {loadError && (
        <Alert tone="error">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <span>{loadError}</span>
            <Button size="sm" onClick={onRetry}>
              Retry
            </Button>
          </div>
        </Alert>
      )}

      {loading && !settings && (
        <div aria-busy="true" style={{ display: 'grid', gap: 10 }}>
          <Skeleton height={18} width="40%" />
          <Skeleton height={34} />
          <Skeleton height={34} />
        </div>
      )}

      {settings && (
        <form onSubmit={handleSubmit} noValidate>
          {warning && <Alert tone="warning">{warning}</Alert>}
          {!settings.manualAssignmentEnabled && (
            <Alert tone="info">
              Manual trial assignment is currently disabled in Platform Settings (Billing → Trial
              availability). Extending existing trials still works.
            </Alert>
          )}

          <div className="sa-field">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={enabled}
                disabled={inputsDisabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>Give every new business a free trial automatically</span>
            </label>
          </div>

          <div className="sa-field">
            <label htmlFor="trial-duration-choice">Trial duration</label>
            <div className="sa-toolbar" style={{ flexWrap: 'wrap' }}>
              <select
                id="trial-duration-choice"
                className="sa-select"
                style={{ width: 160 }}
                value={choice}
                disabled={inputsDisabled}
                onChange={(e) => {
                  const next = e.target.value as DurationChoice;
                  setChoice(next);
                  if (next !== 'custom') setCustomDays(next);
                }}
              >
                <option value="7">7 days</option>
                <option value="14">14 days</option>
                <option value="custom">Custom…</option>
              </select>
              {choice === 'custom' && (
                <input
                  className="sa-input"
                  style={{ width: 120 }}
                  type="number"
                  inputMode="numeric"
                  min={TRIAL_MIN_DAYS}
                  max={TRIAL_MAX_DAYS}
                  aria-label={`Custom trial duration in days (${TRIAL_MIN_DAYS}-${TRIAL_MAX_DAYS})`}
                  value={customDays}
                  disabled={inputsDisabled}
                  onChange={(e) => setCustomDays(e.target.value)}
                />
              )}
            </div>
            {choice === 'custom' && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Any whole number from {TRIAL_MIN_DAYS} to {TRIAL_MAX_DAYS}.
              </div>
            )}
          </div>

          <div className="sa-field">
            <label htmlFor="trial-plan">Trial subscription plan</label>
            <select
              id="trial-plan"
              className="sa-select"
              value={planId}
              disabled={inputsDisabled}
              onChange={(e) => setPlanId(e.target.value)}
            >
              <option value="">— No plan —</option>
              {settings.planId && !activePlanIds.has(settings.planId) && (
                <option value={settings.planId} disabled>
                  {settings.plan?.name ?? 'Unknown plan'} (inactive)
                </option>
              )}
              {activePlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.currency})
                </option>
              ))}
            </select>
            {activePlans.length === 0 && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: 4 }}>
                No active subscription plans exist. Create or activate one under Billing first.
              </div>
            )}
          </div>

          {validationError && !confirming && (
            <Alert tone="error">{validationError}</Alert>
          )}

          <div className="sa-row-actions">
            <Button type="submit" variant="primary" disabled={!dirty || loading}>
              Save settings
            </Button>
            {dirty && (
              <Button
                onClick={() => {
                  setEnabled(settings.autoTrialEnabled);
                  setChoice(durationChoiceFor(settings.durationDays, settings.presets));
                  setCustomDays(String(settings.durationDays));
                  setPlanId(settings.planId ?? '');
                  setValidationError(null);
                }}
              >
                Discard changes
              </Button>
            )}
          </div>
        </form>
      )}

      {confirming && change && (
        <TrialDialog
          titleId="trial-settings-confirm-title"
          title="Confirm trial settings change"
          busy={submitting}
          onCancel={closeConfirm}
        >
          <ul style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: 'var(--text-sm)' }}>
            {change.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {validationError && <Alert tone="error">{validationError}</Alert>}
          <form onSubmit={handleConfirm}>
            <div className="sa-field">
              <label htmlFor="trial-settings-reason">Audit reason (required)</label>
              <textarea
                id="trial-settings-reason"
                className="sa-textarea"
                rows={3}
                maxLength={500}
                disabled={submitting}
                placeholder="Provide context for the platform audit log"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
              <Button onClick={closeConfirm} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Saving...' : 'Confirm & save'}
              </Button>
            </div>
          </form>
        </TrialDialog>
      )}
    </section>
  );
}
