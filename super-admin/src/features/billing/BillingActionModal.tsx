import { useEffect, useState, type FormEvent } from 'react';
import type {
  BillingInterval,
  PlatformTenantSummary,
  SubscriptionPlanRecord,
  TenantSubscriptionRecord,
} from '../../types/platform.ts';
import { isValidUuid } from '../../utils/validation.ts';

export type BillingActionModalState =
  | { kind: 'assign-subscription' }
  | { kind: 'change-plan'; subscription: TenantSubscriptionRecord }
  | { kind: 'extend-subscription'; subscription: TenantSubscriptionRecord }
  | { kind: 'cancel-subscription'; subscription: TenantSubscriptionRecord }
  | { kind: 'reactivate-subscription'; subscription: TenantSubscriptionRecord }
  | { kind: 'suspend-subscription'; subscription: TenantSubscriptionRecord }
  | { kind: 'activate-plan'; plan: SubscriptionPlanRecord }
  | { kind: 'deactivate-plan'; plan: SubscriptionPlanRecord };

export type BillingActionModalPayload =
  | {
      kind: 'assign-subscription';
      businessId: string;
      planId: string;
      billingInterval: BillingInterval;
      trialDays: number;
      reason: string;
    }
  | {
      kind: 'change-plan';
      subscriptionId: string;
      planId: string;
      billingInterval: BillingInterval;
      reason: string;
    }
  | { kind: 'extend-subscription'; subscriptionId: string; extendDays: number; reason: string }
  | { kind: 'cancel-subscription'; subscriptionId: string; reason: string }
  | { kind: 'reactivate-subscription'; subscriptionId: string; reason: string }
  | { kind: 'suspend-subscription'; subscriptionId: string; reason: string }
  | { kind: 'activate-plan'; planId: string; reason?: string }
  | { kind: 'deactivate-plan'; planId: string; reason: string };

interface BillingActionModalProps {
  modal: BillingActionModalState;
  tenants: PlatformTenantSummary[];
  activePlans: SubscriptionPlanRecord[];
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (payload: BillingActionModalPayload) => Promise<void>;
}

const MODAL_TITLES: Record<BillingActionModalState['kind'], string> = {
  'assign-subscription': 'Assign Manual Subscription',
  'change-plan': 'Change Subscription Plan (Manual)',
  'extend-subscription': 'Extend Subscription Period (Manual)',
  'cancel-subscription': 'Cancel Subscription (Manual)',
  'reactivate-subscription': 'Reactivate Subscription (Manual)',
  'suspend-subscription': 'Suspend Subscription (Manual)',
  'activate-plan': 'Activate Subscription Plan',
  'deactivate-plan': 'Deactivate Subscription Plan',
};

export function BillingActionModal({
  modal,
  tenants,
  activePlans,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: BillingActionModalProps) {
  const [businessId, setBusinessId] = useState(tenants[0]?.id ?? '');
  const [planId, setPlanId] = useState(
    modal.kind === 'change-plan'
      ? modal.subscription.planId
      : activePlans[0]?.id ?? '',
  );
  const [billingInterval, setBillingInterval] = useState<BillingInterval>(
    modal.kind === 'change-plan' ? modal.subscription.billingInterval : 'monthly',
  );
  const [trialDays, setTrialDays] = useState('0');
  const [extendDays, setExtendDays] = useState('30');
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

  const reasonRequired = modal.kind !== 'activate-plan';
  const isDanger =
    modal.kind === 'cancel-subscription' ||
    modal.kind === 'suspend-subscription' ||
    modal.kind === 'deactivate-plan';

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;

    const trimmedReason = reason.trim();
    if (reasonRequired && !trimmedReason) {
      setValidationError('An audit reason is required.');
      return;
    }

    if (modal.kind === 'assign-subscription') {
      if (!isValidUuid(businessId)) {
        setValidationError('Select a valid tenant business.');
        return;
      }
      if (!isValidUuid(planId)) {
        setValidationError('Select an active subscription plan.');
        return;
      }
      const parsedTrial = Number(trialDays);
      if (!Number.isInteger(parsedTrial) || parsedTrial < 0 || parsedTrial > 90) {
        setValidationError('Trial days must be an integer between 0 and 90.');
        return;
      }
      setValidationError(null);
      await onConfirm({
        kind: 'assign-subscription',
        businessId,
        planId,
        billingInterval,
        trialDays: parsedTrial,
        reason: trimmedReason,
      });
      return;
    }

    if (modal.kind === 'change-plan') {
      if (!isValidUuid(planId)) {
        setValidationError('Select an active subscription plan.');
        return;
      }
      setValidationError(null);
      await onConfirm({
        kind: 'change-plan',
        subscriptionId: modal.subscription.id,
        planId,
        billingInterval,
        reason: trimmedReason,
      });
      return;
    }

    if (modal.kind === 'extend-subscription') {
      const parsedExtend = Number(extendDays);
      if (!Number.isInteger(parsedExtend) || parsedExtend < 1 || parsedExtend > 365) {
        setValidationError('Extension days must be between 1 and 365.');
        return;
      }
      setValidationError(null);
      await onConfirm({
        kind: 'extend-subscription',
        subscriptionId: modal.subscription.id,
        extendDays: parsedExtend,
        reason: trimmedReason,
      });
      return;
    }

    setValidationError(null);
    if (modal.kind === 'cancel-subscription') {
      await onConfirm({
        kind: 'cancel-subscription',
        subscriptionId: modal.subscription.id,
        reason: trimmedReason,
      });
    } else if (modal.kind === 'reactivate-subscription') {
      await onConfirm({
        kind: 'reactivate-subscription',
        subscriptionId: modal.subscription.id,
        reason: trimmedReason,
      });
    } else if (modal.kind === 'suspend-subscription') {
      await onConfirm({
        kind: 'suspend-subscription',
        subscriptionId: modal.subscription.id,
        reason: trimmedReason,
      });
    } else if (modal.kind === 'activate-plan') {
      await onConfirm({
        kind: 'activate-plan',
        planId: modal.plan.id,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      });
    } else {
      await onConfirm({
        kind: 'deactivate-plan',
        planId: modal.plan.id,
        reason: trimmedReason,
      });
    }
  }

  const displayedError = validationError ?? apiError;

  return (
    <div
      className="sa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="billing-action-modal-title"
    >
      <div className="sa-modal">
        <h3 id="billing-action-modal-title" style={{ margin: '0 0 8px' }}>
          {MODAL_TITLES[modal.kind]}
        </h3>

        {(modal.kind === 'assign-subscription' ||
          modal.kind === 'change-plan' ||
          modal.kind === 'extend-subscription' ||
          modal.kind === 'cancel-subscription' ||
          modal.kind === 'reactivate-subscription' ||
          modal.kind === 'suspend-subscription') && (
          <div className="sa-alert info" style={{ marginBottom: 12 }}>
            Manual operation: no payment gateway is configured, so no external billing charge will
            be triggered.
          </div>
        )}

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {modal.kind === 'assign-subscription' && (
            <div className="sa-field">
              <label htmlFor="sub-business">Tenant Business</label>
              <select
                id="sub-business"
                className="sa-select"
                value={businessId}
                disabled={submitting}
                onChange={(e) => setBusinessId(e.target.value)}
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {(modal.kind === 'assign-subscription' || modal.kind === 'change-plan') && (
            <>
              <div className="sa-field">
                <label htmlFor="sub-plan">Active Plan</label>
                <select
                  id="sub-plan"
                  className="sa-select"
                  value={planId}
                  disabled={submitting}
                  onChange={(e) => setPlanId(e.target.value)}
                >
                  {activePlans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="sa-field">
                <label htmlFor="sub-interval">Billing Interval</label>
                <select
                  id="sub-interval"
                  className="sa-select"
                  value={billingInterval}
                  disabled={submitting}
                  onChange={(e) => setBillingInterval(e.target.value as BillingInterval)}
                >
                  <option value="monthly">monthly</option>
                  <option value="yearly">yearly</option>
                </select>
              </div>
            </>
          )}

          {modal.kind === 'assign-subscription' && (
            <div className="sa-field">
              <label htmlFor="sub-trial-days">Trial Days (0 = active immediately)</label>
              <input
                id="sub-trial-days"
                className="sa-input"
                type="number"
                min={0}
                max={90}
                value={trialDays}
                disabled={submitting}
                onChange={(e) => setTrialDays(e.target.value)}
              />
            </div>
          )}

          {modal.kind === 'extend-subscription' && (
            <div className="sa-field">
              <label htmlFor="sub-extend-days">Extend Period (days)</label>
              <input
                id="sub-extend-days"
                className="sa-input"
                type="number"
                min={1}
                max={365}
                value={extendDays}
                disabled={submitting}
                onChange={(e) => setExtendDays(e.target.value)}
              />
            </div>
          )}

          <div className="sa-field">
            <label htmlFor="billing-action-reason">
              Audit Reason {reasonRequired ? '(required)' : '(optional)'}
            </label>
            <textarea
              id="billing-action-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              required={reasonRequired}
              disabled={submitting}
              placeholder="Provide context for the platform audit log"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="sa-btn" onClick={onCancel} disabled={submitting}>
              Cancel
            </button>
            <button
              type="submit"
              className={`sa-btn ${isDanger ? 'danger' : 'primary'}`}
              disabled={submitting}
            >
              {submitting ? 'Applying...' : 'Confirm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

