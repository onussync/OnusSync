import { useEffect, useRef } from 'react';
import type { PendingConsent } from '../chat/controller.ts';

interface ConsentPromptProps {
  consent: PendingConsent;
  disabled: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

const HEADINGS: Record<PendingConsent['scope'], string> = {
  lead_capture: 'Share your contact details?',
  appointment_booking: 'Request this appointment?',
};

/**
 * Shows the exact consent statement before anything is sent. Accepting sends this same text as
 * `consentText`; nothing is submitted until the visitor chooses. Focus moves here so screen
 * reader and keyboard users meet the question immediately.
 */
export function ConsentPrompt({ consent, disabled, onAccept, onDecline }: ConsentPromptProps) {
  const regionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    regionRef.current?.focus();
  }, [consent]);

  return (
    <div ref={regionRef} className="osw-consent" role="group" aria-labelledby="osw-consent-title" tabIndex={-1}>
      <h3 id="osw-consent-title">{HEADINGS[consent.scope]}</h3>
      <p data-testid="consent-text">{consent.text}</p>
      <div className="osw-row">
        <button type="button" className="osw-button" onClick={onAccept} disabled={disabled}>
          I agree
        </button>
        <button type="button" className="osw-button osw-button--secondary" onClick={onDecline} disabled={disabled}>
          No thanks
        </button>
      </div>
    </div>
  );
}
