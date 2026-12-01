import { useEffect, useState, type FormEvent } from 'react';
import type { PlatformWidgetSummary } from '../../types/platform.ts';

interface WidgetActionModalProps {
  widget: PlatformWidgetSummary;
  action: 'disable' | 'enable';
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (reason: string | null) => Promise<void>;
}

export function WidgetActionModal({
  widget,
  action,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: WidgetActionModalProps) {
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

  const isDisable = action === 'disable';

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const trimmed = reason.trim();
    if (isDisable && !trimmed) {
      setValidationError('A reason is required before disabling this widget installation.');
      return;
    }
    if (trimmed.length > 500) {
      setValidationError('Reason must be at most 500 characters.');
      return;
    }

    setValidationError(null);
    await onConfirm(trimmed || null);
  }

  const displayedError = validationError ?? apiError;

  return (
    <div
      className="sa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="widget-action-modal-title"
    >
      <div className="sa-modal">
        <h3 id="widget-action-modal-title" style={{ margin: '0 0 8px' }}>
          {isDisable ? 'Disable Widget Installation' : 'Enable Widget Installation'}
        </h3>
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--color-text-muted)' }}>
          Widget: <strong>{widget.name}</strong> ({widget.businessName}) &middot;{' '}
          <span className="sa-mono">{widget.id}</span>
        </p>

        {isDisable && (
          <div className="sa-alert info" style={{ marginBottom: 12 }}>
            Disabling this widget immediately revokes {widget.activeSessionsCount} active visitor
            session(s) and blocks new visitor sessions.
          </div>
        )}

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="sa-field">
            <label htmlFor="widget-action-reason">
              Audit Reason {isDisable ? '(required)' : '(optional)'}
            </label>
            <textarea
              id="widget-action-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              required={isDisable}
              autoFocus
              aria-invalid={Boolean(displayedError)}
              disabled={submitting}
              placeholder={
                isDisable
                  ? 'e.g., Suspicious origin traffic or tenant request'
                  : 'e.g., Origin allowlist verified and ready for visitor traffic'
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
              className={`sa-btn ${isDisable ? 'danger' : 'primary'}`}
              disabled={submitting}
            >
              {submitting
                ? 'Applying...'
                : isDisable
                  ? 'Confirm Disable'
                  : 'Confirm Enable'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

