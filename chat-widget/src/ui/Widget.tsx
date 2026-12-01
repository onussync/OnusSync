import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { branding } from '../branding.ts';
import { isHandoffStatus, type ChatController, type ChatState } from '../chat/controller.ts';
import { Composer } from './Composer.tsx';
import { ConsentPrompt } from './ConsentPrompt.tsx';
import { MessageList } from './MessageList.tsx';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

function formatBusinessHours(state: ChatState): string | null {
  const hours = state.businessHours?.openingHours;
  if (!hours) return null;

  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
  const groups: { start: number; end: number; schedule: string }[] = [];
  for (const [index, day] of days.entries()) {
    const value = hours[day];
    const schedule = value.closed ? 'closed' : `${value.open}–${value.close}`;
    const previous = groups.at(-1);
    if (previous?.schedule === schedule) previous.end = index;
    else groups.push({ start: index, end: index, schedule });
  }

  const summary = groups.map(({ start, end, schedule }) =>
    `${WEEKDAY_LABELS[start]}${end > start ? `–${WEEKDAY_LABELS[end]}` : ''} ${schedule}`,
  ).join(' · ');
  const timezone = state.businessHours?.timezone;
  return `Business hours${timezone ? ` (${timezone})` : ''}: ${summary}.`;
}

function statusBanner(state: ChatState): string | null {
  if (state.conversationStatus === 'pending_human') {
    const hours = formatBusinessHours(state);
    return `Waiting for a team member. You can keep writing. ${hours ?? 'The team will reply here when available.'}`;
  }
  if (state.conversationStatus === 'human_active') return 'You are chatting with a team member.';
  if (state.conversationStatus === 'closed') return 'This conversation has ended.';
  if (state.awaitingBookingDecision) return 'Your booking request is waiting for staff review.';
  return null;
}

/**
 * Launcher button plus a non-modal chat panel. Keyboard: the launcher toggles the panel, focus
 * moves to the message box on open, Escape closes and returns focus to the launcher.
 */
export function Widget({ controller }: { controller: ChatController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const [open, setOpen] = useState(false);
  const [systemPrefersLight, setSystemPrefersLight] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
      : false,
  );
  const launcherRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hadConsent = useRef(false);
  // Set on open; cleared once the message box has received focus (it is disabled until ready).
  const focusInputWhenReady = useRef(false);

  useEffect(() => {
    controller.setOpen(open);
    focusInputWhenReady.current = open;
  }, [controller, open]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const preference = window.matchMedia('(prefers-color-scheme: light)');
    const updatePreference = (event: MediaQueryListEvent) => setSystemPrefersLight(event.matches);
    setSystemPrefersLight(preference.matches);
    preference.addEventListener('change', updatePreference);
    return () => preference.removeEventListener('change', updatePreference);
  }, []);

  useEffect(() => {
    if (open && focusInputWhenReady.current && state.status === 'ready' && !state.pendingConsent) {
      focusInputWhenReady.current = false;
      textareaRef.current?.focus();
    }
  }, [open, state.status, state.pendingConsent]);

  // After the consent prompt closes, return focus to the message box.
  useEffect(() => {
    if (state.pendingConsent) hadConsent.current = true;
    else if (hadConsent.current) {
      hadConsent.current = false;
      textareaRef.current?.focus();
    }
  }, [state.pendingConsent]);

  const close = () => {
    setOpen(false);
    launcherRef.current?.focus();
  };

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };

  const assistantName = state.assistant?.displayName ?? 'Chat';
  const banner = statusBanner(state);
  const inHandoff = isHandoffStatus(state.conversationStatus);
  const closed = state.conversationStatus === 'closed';
  const ready = state.status === 'ready';
  const visualTemplate = state.template === 'system'
    ? systemPrefersLight ? 'professional-light' : 'professional-dark'
    : state.template;

  return (
    <div className={`osw-template osw-template--${visualTemplate}`}>
      <button
        ref={launcherRef}
        type="button"
        className="osw-launcher"
        aria-expanded={open}
        aria-controls="osw-panel"
        onClick={() => (open ? close() : setOpen(true))}
      >
        {open ? 'Hide chat' : `Chat with ${assistantName === 'Chat' ? 'us' : assistantName}`}
        {!open && state.unreadCount > 0 && (
          <span className="osw-badge">
            {state.unreadCount}
            <span className="osw-visually-hidden"> new messages</span>
          </span>
        )}
      </button>

      {open && (
        <div
          id="osw-panel"
          className="osw-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby="osw-title"
          onKeyDown={onPanelKeyDown}
        >
          <div className="osw-header">
            <h2 id="osw-title" className="osw-title">{assistantName}</h2>
            <button type="button" className="osw-close" aria-label="Close chat" onClick={close}>{'\u00d7'}</button>
          </div>

          {banner && (
            <div className="osw-status" role="status">
              {banner}
              {closed && (
                <>
                  {' '}
                  <button type="button" className="osw-button osw-button--secondary" onClick={() => controller.startNewConversation()}>
                    Start a new conversation
                  </button>
                </>
              )}
            </div>
          )}

          {state.status === 'starting' && <p className="osw-notice" role="status">{'Connecting\u2026'}</p>}

          <MessageList
            assistant={state.assistant}
            messages={state.messages}
            typing={state.sending && !inHandoff}
          />

          {state.notice && <p className="osw-notice" role="status">{state.notice}</p>}

          {state.error && (
            <div className="osw-alert" role="alert">
              <p className="osw-text">{state.error.message}</p>
              {state.error.retryable && (
                <div className="osw-row">
                  <button type="button" className="osw-button" onClick={() => void controller.retry()} disabled={state.sending}>
                    Retry
                  </button>
                </div>
              )}
            </div>
          )}

          {state.pendingConsent && (
            <ConsentPrompt
              consent={state.pendingConsent}
              disabled={state.sending}
              onAccept={() => void controller.acceptConsent()}
              onDecline={() => controller.declineConsent()}
            />
          )}

          <Composer
            disabled={!ready || closed}
            busy={state.sending}
            placeholder={inHandoff ? 'Write to the team\u2026' : 'Ask a question\u2026'}
            textareaRef={textareaRef}
            onSend={(content) => void controller.send(content)}
          />

          <div className="osw-tools">
            {ready && state.conversationStatus === 'pending_human' ? (
              <button
                type="button"
                className="osw-button osw-button--secondary"
                onClick={() => void controller.continueWithAi()}
                disabled={state.returningToAi}
              >
                {state.returningToAi ? 'Returning to AI…' : 'Continue with AI'}
              </button>
            ) : ready && !inHandoff && !closed ? (
              <button
                type="button"
                className="osw-button osw-button--secondary"
                onClick={() => void controller.requestHandoff()}
                disabled={state.requestingHandoff}
              >
                {state.requestingHandoff ? 'Contacting the team\u2026' : 'Talk to a person'}
              </button>
            ) : <span />}
            <span className="osw-footer">{branding.attributionText}</span>
          </div>
        </div>
      )}
    </div>
  );
}
