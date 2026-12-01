import { useEffect, useState, type FormEvent } from 'react';
import type { BillingInterval, SubscriptionPlanRecord } from '../../types/platform.ts';

export interface PlanFormPayload {
  name: string;
  description: string | null;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  defaultBillingInterval: BillingInterval;
  aiRequestLimit: number | null;
  aiTokenLimit: number | null;
  widgetLimit: number | null;
  staffLimit: number | null;
  reason: string;
}

interface BillingPlanModalProps {
  existingPlan: SubscriptionPlanRecord | null;
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (payload: PlanFormPayload) => Promise<void>;
}

function parseOptionalLimit(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0) return 'invalid';
  return parsed;
}

export function BillingPlanModal({
  existingPlan,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: BillingPlanModalProps) {
  const [name, setName] = useState(existingPlan?.name ?? '');
  const [description, setDescription] = useState(existingPlan?.description ?? '');
  const [monthlyPriceCents, setMonthlyPriceCents] = useState(
    String(existingPlan?.monthlyPriceCents ?? 2900),
  );
  const [yearlyPriceCents, setYearlyPriceCents] = useState(
    String(existingPlan?.yearlyPriceCents ?? 29000),
  );
  const [currency, setCurrency] = useState(existingPlan?.currency ?? 'USD');
  const [interval, setInterval] = useState<BillingInterval>(
    existingPlan?.defaultBillingInterval ?? 'monthly',
  );
  const [aiRequestLimit, setAiRequestLimit] = useState(
    existingPlan?.aiRequestLimit !== null && existingPlan?.aiRequestLimit !== undefined
      ? String(existingPlan.aiRequestLimit)
      : '',
  );
  const [aiTokenLimit, setAiTokenLimit] = useState(
    existingPlan?.aiTokenLimit !== null && existingPlan?.aiTokenLimit !== undefined
      ? String(existingPlan.aiTokenLimit)
      : '',
  );
  const [widgetLimit, setWidgetLimit] = useState(
    existingPlan?.widgetLimit !== null && existingPlan?.widgetLimit !== undefined
      ? String(existingPlan.widgetLimit)
      : '',
  );
  const [staffLimit, setStaffLimit] = useState(
    existingPlan?.staffLimit !== null && existingPlan?.staffLimit !== undefined
      ? String(existingPlan.staffLimit)
      : '',
  );
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !submitting) {
        onCancel();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [submitting, onCancel]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError('Plan name is required.');
      return;
    }

    const monthly = Number(monthlyPriceCents);
    const yearly = Number(yearlyPriceCents);
    if (!Number.isInteger(monthly) || monthly < 0 || !Number.isInteger(yearly) || yearly < 0) {
      setValidationError('Monthly and yearly prices (in cents) must be non-negative integers.');
      return;
    }

    const trimmedCurrency = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(trimmedCurrency)) {
      setValidationError('Currency must be a 3-letter ISO code (e.g., USD).');
      return;
    }

    const reqLimit = parseOptionalLimit(aiRequestLimit);
    const tokLimit = parseOptionalLimit(aiTokenLimit);
    const widLimit = parseOptionalLimit(widgetLimit);
    const stfLimit = parseOptionalLimit(staffLimit);
    if (
      reqLimit === 'invalid' ||
      tokLimit === 'invalid' ||
      widLimit === 'invalid' ||
      stfLimit === 'invalid'
    ) {
      setValidationError('Limits must be non-negative integers or blank for unlimited.');
      return;
    }

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setValidationError('An audit reason is required.');
      return;
    }

    setValidationError(null);
    await onConfirm({
      name: trimmedName,
      description: description.trim() ? description.trim() : null,
      monthlyPriceCents: monthly,
      yearlyPriceCents: yearly,
      currency: trimmedCurrency,
      defaultBillingInterval: interval,
      aiRequestLimit: reqLimit,
      aiTokenLimit: tokLimit,
      widgetLimit: widLimit,
      staffLimit: stfLimit,
      reason: trimmedReason,
    });
  }

  const displayedError = validationError ?? apiError;

  return (
    <div
      className="sa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="billing-plan-modal-title"
    >
      <div className="sa-modal" style={{ maxWidth: 560 }}>
        <h3 id="billing-plan-modal-title" style={{ margin: '0 0 8px' }}>
          {existingPlan ? `Edit Plan: ${existingPlan.name}` : 'Create Subscription Plan'}
        </h3>
        {existingPlan && (
          <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--color-text-muted)' }}>
            Existing tenant subscriptions retain their snapshotted price and currency.
          </p>
        )}

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="sa-field">
            <label htmlFor="plan-name">Plan Name</label>
            <input
              id="plan-name"
              className="sa-input"
              value={name}
              disabled={submitting}
              required
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="sa-field">
            <label htmlFor="plan-description">Description (optional)</label>
            <input
              id="plan-description"
              className="sa-input"
              value={description}
              disabled={submitting}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 100px', gap: 10 }}>
            <div className="sa-field">
              <label htmlFor="plan-monthly-cents">Monthly Price (cents)</label>
              <input
                id="plan-monthly-cents"
                className="sa-input"
                type="number"
                min={0}
                value={monthlyPriceCents}
                disabled={submitting}
                required
                onChange={(e) => setMonthlyPriceCents(e.target.value)}
              />
            </div>
            <div className="sa-field">
              <label htmlFor="plan-yearly-cents">Yearly Price (cents)</label>
              <input
                id="plan-yearly-cents"
                className="sa-input"
                type="number"
                min={0}
                value={yearlyPriceCents}
                disabled={submitting}
                required
                onChange={(e) => setYearlyPriceCents(e.target.value)}
              />
            </div>
            <div className="sa-field">
              <label htmlFor="plan-currency">Currency</label>
              <input
                id="plan-currency"
                className="sa-input"
                maxLength={3}
                value={currency}
                disabled={submitting}
                required
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="sa-field">
              <label htmlFor="plan-interval">Default Interval</label>
              <select
                id="plan-interval"
                className="sa-select"
                value={interval}
                disabled={submitting}
                onChange={(e) => setInterval(e.target.value as BillingInterval)}
              >
                <option value="monthly">monthly</option>
                <option value="yearly">yearly</option>
              </select>
            </div>
            <div className="sa-field">
              <label htmlFor="plan-ai-req">AI Request Limit</label>
              <input
                id="plan-ai-req"
                className="sa-input"
                type="number"
                min={0}
                placeholder="Unlimited"
                value={aiRequestLimit}
                disabled={submitting}
                onChange={(e) => setAiRequestLimit(e.target.value)}
              />
            </div>
            <div className="sa-field">
              <label htmlFor="plan-ai-tokens">AI Token Limit</label>
              <input
                id="plan-ai-tokens"
                className="sa-input"
                type="number"
                min={0}
                placeholder="Unlimited"
                value={aiTokenLimit}
                disabled={submitting}
                onChange={(e) => setAiTokenLimit(e.target.value)}
              />
            </div>
            <div className="sa-field">
              <label htmlFor="plan-widgets">Widget Limit</label>
              <input
                id="plan-widgets"
                className="sa-input"
                type="number"
                min={0}
                placeholder="Unlimited"
                value={widgetLimit}
                disabled={submitting}
                onChange={(e) => setWidgetLimit(e.target.value)}
              />
            </div>
            <div className="sa-field">
              <label htmlFor="plan-staff">Staff Limit</label>
              <input
                id="plan-staff"
                className="sa-input"
                type="number"
                min={0}
                placeholder="Unlimited"
                value={staffLimit}
                disabled={submitting}
                onChange={(e) => setStaffLimit(e.target.value)}
              />
            </div>
          </div>

          <div className="sa-field">
            <label htmlFor="plan-audit-reason">Audit Reason (required)</label>
            <textarea
              id="plan-audit-reason"
              className="sa-textarea"
              rows={2}
              maxLength={500}
              required
              value={reason}
              disabled={submitting}
              placeholder="e.g., Introduce Starter tier pricing"
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="sa-btn" onClick={onCancel} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="sa-btn primary" disabled={submitting}>
              {submitting ? 'Saving...' : existingPlan ? 'Save Plan' : 'Create Plan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

