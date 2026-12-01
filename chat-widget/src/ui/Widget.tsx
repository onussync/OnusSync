import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { accentVariables, type WidgetAppearance } from '../appearance.ts';
import { branding } from '../branding.ts';
import { isHandoffStatus, type ChatController, type ChatState } from '../chat/controller.ts';
import { Composer } from './Composer.tsx';
import { ConsentPrompt } from './ConsentPrompt.tsx';
import { MessageList } from './MessageList.tsx';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const DEFAULT_APPEARANCE: WidgetAppearance = { accentColor: null, quickReplies: [] };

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
    return `Waiting for a team member to join. You can keep writing. ${hours ?? 'The team will reply here when available.'}`;
  }
  if (state.conversationStatus === 'human_active') return 'You are chatting with a team member.';
  if (state.conversationStatus === 'closed') return 'This conversation has ended.';
  if (state.awaitingBookingDecision) return 'Your booking request is waiting for staff review.';
  return null;
}

/** Header presence line under the assistant name. */
function presence(state: ChatState): { label: string; tone: 'online' | 'waiting' | 'offline' } {
  if (state.status === 'starting' || state.status === 'idle') return { label: 'Connecting…', tone: 'waiting' };
  if (state.status === 'failed') return { label: 'Offline', tone: 'offline' };
  if (state.conversationStatus === 'pending_human') return { label: 'Waiting for the team', tone: 'waiting' };
  if (state.conversationStatus === 'human_active') return { label: 'Team member online', tone: 'online' };
  if (state.conversationStatus === 'closed') return { label: 'Conversation ended', tone: 'offline' };
  return { label: 'Online · replies instantly', tone: 'online' };
}

function initials(name: string): string {
  const letters = name.trim().split(/\s+/).slice(0, 2).map((word) => [...word][0] ?? '').join('');
  return letters.toUpperCase() || '?';
}

function defaultQuickReplies(state: ChatState): string[] {
  const replies = ['What can you help me with?'];
  if (state.businessHours?.openingHours) replies.push('What are your opening hours?');
  return replies;
}

function ChatIcon() {
  return (
    <svg className="osw-launcher-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6A.5.5 0 0 1 5 19.2V16a2.5 2.5 0 0 1-1-2V5.5Z" fill="currentColor" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg className="osw-launcher-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Launcher button plus a non-modal chat panel. Keyboard: the launcher toggles the panel, focus
 * moves to the message box on open, Escape closes and returns focus to the launcher.
 */
export function Widget({ controller, appearance = DEFAULT_APPEARANCE }: { controller: ChatController; appearance?: WidgetAppearance }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const [open, setOpen] = useState(false);
  // The launcher bounces for attention until the visitor opens the chat once in this page visit.
  const [hasOpened, setHasOpened] = useState(false);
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
  // Set on close; the launcher is hidden while a full-screen panel is open, so it is focused after render.
  const focusLauncherAfterClose = useRef(false);

  useEffect(() => {
    controller.setOpen(open);
    focusInputWhenReady.current = open;
    if (!open && focusLauncherAfterClose.current) {
      focusLauncherAfterClose.current = false;
      launcherRef.current?.focus();
    }
  }, [controller, open]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const preference = window.matchMedia('(prefers-color-scheme: light)');
    const updatePreference = (event: MediaQueryListEvent) => setSystemPrefersLight(event.matches);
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
    focusLauncherAfterClose.current = true;
    setOpen(false);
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
  const status = presence(state);
  const quickReplies = appearance.quickReplies.length ? appearance.quickReplies : defaultQuickReplies(state);
  const showQuickReplies = ready && !inHandoff && !closed && !state.sending && !state.pendingConsent && state.messages.length === 0;
  const accentStyle = appearance.accentColor ? (accentVariables(appearance.accentColor) as CSSProperties) : undefined;

  return (
    <div className={`osw-template osw-template--${visualTemplate}${open ? ' osw-template--open' : ''}`} style={accentStyle}>
      <button
        ref={launcherRef}
        type="button"
        className={`osw-launcher${!open && !hasOpened ? ' osw-launcher--attention' : ''}`}
        aria-expanded={open}
        aria-controls="osw-panel"
        onClick={() => {
          if (open) return close();
          setHasOpened(true);
          setOpen(true);
        }}
      >
        {open ? <ChevronIcon /> : <ChatIcon />}
        {/* Icon-only round launcher; the label stays for screen readers. */}
        <span className="osw-visually-hidden">{open ? 'Hide chat' : `Chat with ${assistantName === 'Chat' ? 'us' : assistantName}`}</span>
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
            <div className="osw-identity">
              <span className="osw-avatar" aria-hidden="true">
                {initials(state.assistant?.displayName ?? 'Chat')}
                <span className={`osw-presence-dot osw-presence-dot--${status.tone}`} />
              </span>
              <div className="osw-identity-text">
                <h2 id="osw-title" className="osw-title">{assistantName}</h2>
                <span className="osw-presence">{status.label}</span>
              </div>
            </div>
            <button type="button" className="osw-close" aria-label="Close chat" onClick={close}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
                <path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </button>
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

          {state.status === 'starting' && <p className="osw-notice" role="status">{'Connecting…'}</p>}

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

          {showQuickReplies && (
            <div className="osw-chips" role="group" aria-label="Suggested questions">
              {quickReplies.map((reply) => (
                <button key={reply} type="button" className="osw-chip" onClick={() => void controller.send(reply)}>
                  {reply}
                </button>
              ))}
            </div>
          )}

          <Composer
            disabled={!ready || closed}
            busy={state.sending}
            placeholder={inHandoff ? 'Write to the team…' : 'Ask a question…'}
            textareaRef={textareaRef}
            onSend={(content) => void controller.send(content)}
          />

          <div className="osw-tools">
            {ready && state.conversationStatus === 'pending_human' ? (
              <button
                type="button"
                className="osw-link-button"
                onClick={() => void controller.continueWithAi()}
                disabled={state.returningToAi}
              >
                {state.returningToAi ? 'Returning to AI…' : 'Continue with AI'}
              </button>
            ) : ready && !inHandoff && !closed ? (
              <button
                type="button"
                className="osw-link-button"
                onClick={() => void controller.requestHandoff()}
                disabled={state.requestingHandoff}
              >
                {state.requestingHandoff ? 'Contacting the team…' : 'Talk to a person'}
              </button>
            ) : <span />}
            <span className="osw-footer">{branding.attributionText}</span>
          </div>
        </div>
      )}
    </div>
  );
}
