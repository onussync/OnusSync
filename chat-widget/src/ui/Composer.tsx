import { useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';

interface ComposerProps {
  /** Input unavailable (not connected, or conversation closed). */
  disabled: boolean;
  /** A message is in flight: typing stays possible (keeps focus), sending waits. */
  busy: boolean;
  placeholder: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (content: string) => void;
}

const MAX_LENGTH = 4000;

/** Message input. Enter sends, Shift+Enter adds a new line. */
export function Composer({ disabled, busy, placeholder, textareaRef, onSend }: ComposerProps) {
  const [draft, setDraft] = useState('');

  const submit = () => {
    const content = draft.trim();
    if (!content || disabled || busy) return;
    onSend(content);
    setDraft('');
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form className="osw-composer" onSubmit={onSubmit}>
      <label className="osw-visually-hidden" htmlFor="osw-input">Message</label>
      <textarea
        id="osw-input"
        ref={textareaRef}
        value={draft}
        maxLength={MAX_LENGTH}
        rows={1}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <button type="submit" className="osw-send" disabled={disabled || busy || !draft.trim()}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M3.4 20.4 21 12 3.4 3.6 3.4 10.2 15 12 3.4 13.8z" fill="currentColor" />
        </svg>
        <span className="osw-visually-hidden">Send</span>
      </button>
    </form>
  );
}
