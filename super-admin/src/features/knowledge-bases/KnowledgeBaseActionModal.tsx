import { useEffect, useState, type FormEvent } from 'react';
import type {
  PlatformKnowledgeBaseDocument,
  PlatformKnowledgeBaseSummary,
} from '../../types/platform.ts';

export type KnowledgeBaseModalState =
  | { kind: 'invalidate-cache'; knowledgeBase: PlatformKnowledgeBaseSummary }
  | { kind: 'retry-document'; document: PlatformKnowledgeBaseDocument };

interface KnowledgeBaseActionModalProps {
  modal: KnowledgeBaseModalState;
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<void>;
}

export function KnowledgeBaseActionModal({
  modal,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: KnowledgeBaseActionModalProps) {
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

  const isInvalidate = modal.kind === 'invalidate-cache';
  const displayedError = validationError ?? apiError;

  return (
    <div
      className="sa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kb-action-modal-title"
    >
      <div className="sa-modal">
        <h3 id="kb-action-modal-title" style={{ margin: '0 0 8px' }}>
          {isInvalidate ? 'Invalidate Knowledge Cache' : 'Retry Failed Document Ingestion'}
        </h3>
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--color-text-muted)' }}>
          {modal.kind === 'invalidate-cache' ? (
            <>
              Tenant: <strong>{modal.knowledgeBase.businessName}</strong> (Current epoch:{' '}
              {modal.knowledgeBase.knowledgeEpoch})
            </>
          ) : (
            <>
              Document: <strong>{modal.document.title}</strong> (v
              {modal.document.currentVersionNumber})
            </>
          )}
        </p>

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="sa-field">
            <label htmlFor="kb-action-reason">Audit Reason (required)</label>
            <textarea
              id="kb-action-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              required
              autoFocus
              aria-invalid={Boolean(displayedError)}
              disabled={submitting}
              placeholder={
                isInvalidate
                  ? 'e.g., Stale retrieval cache reported after vector cleanup'
                  : 'e.g., Upstream embedding outage resolved; re-queue ingestion'
              }
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="sa-btn" onClick={onCancel} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="sa-btn primary" disabled={submitting}>
              {submitting
                ? 'Applying...'
                : isInvalidate
                  ? 'Confirm Cache Invalidation'
                  : 'Confirm Retry'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

