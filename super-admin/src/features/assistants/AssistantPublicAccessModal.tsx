import { useEffect, useState, type FormEvent } from 'react';
import type { PlatformAssistantSummary } from '../../types/platform.ts';

interface AssistantPublicAccessModalProps {
  assistant: PlatformAssistantSummary;
  action: 'disable' | 'enable';
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (reason: string | null) => Promise<void>;
}

export function AssistantPublicAccessModal({
  assistant,
  action,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: AssistantPublicAccessModalProps) {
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
      setValidationError('A reason is required before disabling public widget access.');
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
      aria-labelledby="assistant-access-modal-title"
    >
      <div className="sa-modal">
        <h3 id="assistant-access-modal-title" style={{ margin: '0 0 8px' }}>
          {isDisable ? 'Disable Public Widget Access' : 'Enable Public Widget Access'}
        </h3>
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--color-text-muted)' }}>
          Assistant: <strong>{assistant.displayName}</strong> ({assistant.businessName}) &middot;{' '}
          <span className="sa-mono">{assistant.id}</span>
        </p>

        {isDisable && (
          <div className="sa-alert info" style={{ marginBottom: 12 }}>
            Disabling public access will deactivate {assistant.activeWidgetCount} active widget
            installation(s) and revoke their active visitor sessions.
          </div>
        )}

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="sa-field">
            <label htmlFor="assistant-access-reason">
              Audit Reason {isDisable ? '(required)' : '(optional)'}
            </label>
            <textarea
              id="assistant-access-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              required={isDisable}
              autoFocus
              aria-invalid={Boolean(displayedError)}
              disabled={submitting}
              placeholder={
                isDisable
                  ? 'e.g., High tool failure rate or abuse mitigation'
                  : 'e.g., Configuration verified and ready for traffic'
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

