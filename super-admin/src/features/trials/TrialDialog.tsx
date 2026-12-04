import { useEffect, type ReactNode } from 'react';

interface TrialDialogProps {
  titleId: string;
  title: string;
  busy: boolean;
  onCancel: () => void;
  children: ReactNode;
}

/** Modal frame shared by the trial dialogs. Escape closes it unless a request is in flight. */
export function TrialDialog({ titleId, title, busy, onCancel, children }: TrialDialogProps) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) onCancel();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onCancel]);

  return (
    <div className="sa-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="sa-modal">
        <h3 id={titleId} style={{ margin: '0 0 12px' }}>
          {title}
        </h3>
        {children}
      </div>
    </div>
  );
}
