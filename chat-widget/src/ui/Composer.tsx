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
      <button type="submit" className="osw-button" disabled={disabled || busy || !draft.trim()}>
        Send
      </button>
    </form>
  );
}
