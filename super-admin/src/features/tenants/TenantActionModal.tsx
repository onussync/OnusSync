import { useEffect, useState, type FormEvent } from 'react';
import type { PlatformTenantSummary } from '../../types/platform.ts';

interface TenantActionModalProps {
  tenant: PlatformTenantSummary;
  action: 'suspend' | 'activate';
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<void>;
}

export function TenantActionModal({
  tenant,
  action,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: TenantActionModalProps) {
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
    if (submitting) {
      return;
    }
    const trimmed = reason.trim();
    if (!trimmed) {
      setValidationError('A reason is required before confirming this action.');
      return;
    }
    if (trimmed.length > 500) {
      setValidationError('Reason must be at most 500 characters.');
      return;
    }
    setValidationError(null);
    await onConfirm(trimmed);
  }

  const isSuspend = action === 'suspend';
  const displayedError = validationError ?? apiError;

  return (
    <div className="sa-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="tenant-modal-title">
      <div className="sa-modal">
        <h3 id="tenant-modal-title" style={{ margin: '0 0 8px' }}>
          {isSuspend ? 'Suspend Tenant' : 'Activate Tenant'}
        </h3>
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--color-text-muted)' }}>
          Target: <strong>{tenant.name}</strong> (<span className="sa-mono">{tenant.id}</span>)
        </p>

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="sa-field">
            <label htmlFor="tenant-action-reason">Audit Reason (required)</label>
            <textarea
              id="tenant-action-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              required
              autoFocus
              aria-invalid={Boolean(displayedError)}
              disabled={submitting}
              placeholder={
                isSuspend
                  ? 'e.g., Abuse policy review or overdue billing'
                  : 'e.g., Billing issue resolved'
              }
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
              className={`sa-btn ${isSuspend ? 'danger' : 'primary'}`}
              disabled={submitting}
            >
              {submitting
                ? 'Submitting...'
                : isSuspend
                  ? 'Confirm Suspend'
                  : 'Confirm Activate'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
