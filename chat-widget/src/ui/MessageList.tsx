import type { AssistantProfile } from '../api/types.ts';
import { describeAction } from '../chat/copy.ts';
import type { ChatMessage } from '../chat/controller.ts';

interface MessageListProps {
  assistant: AssistantProfile | null;
  messages: ChatMessage[];
  typing: boolean;
}

function authorLabel(message: ChatMessage, assistantName: string): string {
  if (message.role === 'user') return 'You';
  if (message.role === 'operator') return 'Team member';
  return assistantName;
}

/**
 * Conversation transcript. Every server-provided string (answers, operator replies, citation
 * titles) is rendered as a React text node, never as HTML, so markup in a message is shown as
 * literal text and cannot execute.
 */
export function MessageList({ assistant, messages, typing }: MessageListProps) {
  const assistantName = assistant?.displayName ?? 'Assistant';

  return (
    <div className="osw-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
      {assistant && (
        <div className="osw-message osw-message--assistant">
          <span className="osw-author">{assistantName}</span>
          <p className="osw-text">{assistant.welcomeMessage}</p>
        </div>
      )}
      {messages.map((message) => (
        <div
          key={message.id}
          className={[
            'osw-message',
            `osw-message--${message.role}`,
            message.local === 'failed' ? 'osw-message--failed' : '',
          ].join(' ').trim()}
          data-role={message.role}
          aria-busy={message.local === 'sending' || undefined}
        >
          <span className="osw-author">{authorLabel(message, assistantName)}</span>
          <p className="osw-text">{message.content}</p>
          {message.local === 'failed' && <p className="osw-action">Not sent.</p>}
          {message.citations.length > 0 && (
            <ul className="osw-sources" aria-label="Sources">
              {message.citations.map((citation) => (
                <li key={citation.sourceId}>{citation.title}</li>
              ))}
            </ul>
          )}
          {message.actions.map((action, index) => {
            const text = describeAction(action);
            return text ? <p key={`${action.toolName}-${index}`} className="osw-action">{text}</p> : null;
          })}
        </div>
      ))}
      {typing && <p className="osw-typing" role="status">{`${assistantName} is typing\u2026`}</p>}
    </div>
  );
}
