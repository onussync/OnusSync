import { useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/ui/Alert.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { fetchPlatformTenants } from '../../services/platform-api.ts';
import type {
  BillingInterval,
  PlatformTenantSummary,
  SubscriptionPlanRecord,
  TrialRecord,
} from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime, isValidUuid } from '../../utils/validation.ts';
import { TrialDialog } from './TrialDialog.tsx';
import {
  describeTrialError,
  parseTrialDays,
  previewExtension,
  TRIAL_MAX_DAYS,
  TRIAL_MAX_TOTAL_DAYS,
  TRIAL_MIN_DAYS,
  validateAuditReason,
} from './trial-rules.ts';

export type TrialActionState =
  | { kind: 'assign' }
  | { kind: 'extend'; trial: TrialRecord };

export type TrialActionPayload =
  | { kind: 'assign'; businessId: string; planId: string; billingInterval: BillingInterval; durationDays: number; reason: string }
  | { kind: 'extend'; subscriptionId: string; extendDays: number; reason: string };

interface TrialActionModalProps {
  action: TrialActionState;
  activePlans: SubscriptionPlanRecord[];
  defaultDurationDays: number;
  /** Throws (with a displayable message) when the request fails. */
  onConfirm: (payload: TrialActionPayload) => Promise<void>;
  onCancel: () => void;
}

export function TrialActionModal({ action, activePlans, defaultDurationDays, onConfirm, onCancel }: TrialActionModalProps) {
  const isAssign = action.kind === 'assign';
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [tenantSearch, setTenantSearch] = useState('');
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [tenantsLoading, setTenantsLoading] = useState(isAssign);
  const [tenantsError, setTenantsError] = useState<string | null>(null);
  const [businessId, setBusinessId] = useState('');
  const [planId, setPlanId] = useState(activePlans[0]?.id ?? '');
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('monthly');
  const [days, setDays] = useState(isAssign ? String(defaultDurationDays) : '7');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Debounced tenant lookup so the picker works for platforms with many businesses.
  useEffect(() => {
    if (!isAssign) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setTenantsLoading(true);
      setTenantsError(null);
      try {
        const res = await fetchPlatformTenants({ search: tenantSearch, limit: 20, offset: 0 }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setTenants(res.tenants);
        setBusinessId((current) => (res.tenants.some((t) => t.id === current) ? current : (res.tenants[0]?.id ?? '')));
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        setTenantsError(describeTrialError(err, 'Failed to load businesses.'));
      } finally {
        if (!controller.signal.aborted) setTenantsLoading(false);
      }
    }, tenantSearch ? 300 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isAssign, tenantSearch]);

  const daysResult = parseTrialDays(days, isAssign ? 'Trial duration' : 'Extension');
  const extendPreview =
    action.kind === 'extend' && daysResult.ok ? previewExtension(action.trial, daysResult.value, new Date()) : null;
  const selectedTenant = tenants.find((t) => t.id === businessId) ?? null;
  const selectedPlan = activePlans.find((p) => p.id === planId) ?? null;

  function validate(): string | null {
    if (action.kind === 'assign') {
      if (!isValidUuid(businessId)) return 'Select a business.';
      if (!isValidUuid(planId)) return 'Select an active subscription plan.';
    }
    if (!daysResult.ok) return daysResult.error;
    if (extendPreview?.exceedsTotalLimit) {
      return `A trial cannot run longer than ${TRIAL_MAX_TOTAL_DAYS} days in total (this would be ${extendPreview.totalDays}).`;
    }
    return validateAuditReason(reason);
  }

  function handleReview(event: FormEvent) {
    event.preventDefault();
    const problem = validate();
    setError(problem);
    if (!problem) setStep('review');
  }

  async function handleConfirm() {
    if (submitting || !daysResult.ok) return;
    setSubmitting(true);
    setError(null);
    try {
      if (action.kind === 'assign') {
        await onConfirm({ kind: 'assign', businessId, planId, billingInterval, durationDays: daysResult.value, reason: reason.trim() });
      } else {
        await onConfirm({ kind: 'extend', subscriptionId: action.trial.subscriptionId ?? '', extendDays: daysResult.value, reason: reason.trim() });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request failed.');
      setStep('form');
    } finally {
      setSubmitting(false);
    }
  }

  const title = isAssign ? 'Assign Free Trial' : `Extend Trial — ${action.trial.businessName}`;
  const busy = submitting;

  return (
    <TrialDialog titleId="trial-action-title" title={step === 'review' ? `Confirm: ${title}` : title} busy={busy} onCancel={onCancel}>
      {error && <Alert tone="error">{error}</Alert>}

      {step === 'review' && daysResult.ok ? (
        <>
          <dl style={{ margin: '0 0 12px', fontSize: 'var(--text-sm)', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px' }}>
            <dt>Business</dt>
            <dd style={{ margin: 0 }}>{action.kind === 'assign' ? (selectedTenant?.name ?? businessId) : action.trial.businessName}</dd>
            {action.kind === 'assign' ? (
              <>
                <dt>Plan</dt>
                <dd style={{ margin: 0 }}>{selectedPlan?.name ?? planId} ({billingInterval})</dd>
                <dt>Duration</dt>
                <dd style={{ margin: 0 }}>{daysResult.value} days</dd>
              </>
            ) : (
              <>
                <dt>Extension</dt>
                <dd style={{ margin: 0 }}>+{daysResult.value} days</dd>
                <dt>Current end</dt>
                <dd style={{ margin: 0 }}>{formatDateTime(action.trial.endsAt)}</dd>
                <dt>New end</dt>
                <dd style={{ margin: 0 }}>{extendPreview ? formatDateTime(extendPreview.newEndsAt.toISOString()) : '—'}</dd>
              </>
            )}
            <dt>Reason</dt>
            <dd style={{ margin: 0 }}>{reason.trim()}</dd>
          </dl>
          <p style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', margin: '0 0 12px' }}>
            This is recorded in the platform audit log. No payment is taken.
          </p>
          <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
            <Button onClick={() => setStep('form')} disabled={busy}>Back</Button>
            <Button variant="primary" onClick={() => void handleConfirm()} disabled={busy}>
              {busy ? 'Applying...' : isAssign ? 'Confirm assignment' : 'Confirm extension'}
            </Button>
          </div>
        </>
      ) : (
        <form onSubmit={handleReview} noValidate>
          {isAssign && (
            <>
              <div className="sa-field">
                <label htmlFor="trial-tenant-search">Business</label>
                <input
                  id="trial-tenant-search"
                  className="sa-input"
                  type="search"
                  placeholder="Search businesses by name..."
                  value={tenantSearch}
                  onChange={(e) => setTenantSearch(e.target.value)}
                  style={{ marginBottom: 6 }}
                />
                <select
                  id="trial-tenant"
                  className="sa-select"
                  aria-label="Select business"
                  value={businessId}
                  disabled={tenantsLoading || tenants.length === 0}
                  onChange={(e) => setBusinessId(e.target.value)}
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
                {tenantsLoading && <div style={{ fontSize: 'var(--text-xs)' }}>Loading businesses...</div>}
                {tenantsError && <div className="sa-alert error" role="alert">{tenantsError}</div>}
                {!tenantsLoading && !tenantsError && tenants.length === 0 && (
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>No businesses match.</div>
                )}
              </div>
              <div className="sa-field">
                <label htmlFor="trial-assign-plan">Plan</label>
                <select id="trial-assign-plan" className="sa-select" value={planId} onChange={(e) => setPlanId(e.target.value)}>
                  {activePlans.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.currency})</option>
                  ))}
                </select>
              </div>
              <div className="sa-field">
                <label htmlFor="trial-assign-interval">Billing interval after the trial</label>
                <select id="trial-assign-interval" className="sa-select" value={billingInterval} onChange={(e) => setBillingInterval(e.target.value as BillingInterval)}>
                  <option value="monthly">monthly</option>
                  <option value="yearly">yearly</option>
                </select>
              </div>
            </>
          )}

          {action.kind === 'extend' && (
            <p style={{ fontSize: 'var(--text-sm)', margin: '0 0 12px' }}>
              Current end: <strong>{formatDateTime(action.trial.endsAt)}</strong>
              {action.trial.status === 'expired' && ' (expired — the extension counts from today)'}
            </p>
          )}

          <div className="sa-field">
            <label htmlFor="trial-days">
              {isAssign ? 'Trial duration (days)' : 'Extend by (days)'}
            </label>
            <input
              id="trial-days"
              className="sa-input"
              type="number"
              inputMode="numeric"
              min={TRIAL_MIN_DAYS}
              max={TRIAL_MAX_DAYS}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: 4 }}>
              {TRIAL_MIN_DAYS}–{TRIAL_MAX_DAYS} days{!isAssign && `; total trial length is capped at ${TRIAL_MAX_TOTAL_DAYS} days`}.
              {extendPreview && ` New end: ${formatDateTime(extendPreview.newEndsAt.toISOString())}.`}
            </div>
          </div>

          <div className="sa-field">
            <label htmlFor="trial-action-reason">Audit reason (required)</label>
            <textarea
              id="trial-action-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              placeholder="Provide context for the platform audit log"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={isAssign && (tenantsLoading || activePlans.length === 0)}>
              Review
            </Button>
          </div>
        </form>
      )}
    </TrialDialog>
  );
}
