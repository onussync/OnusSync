import { Fragment, type ReactNode } from 'react';
import type { AssistantProfile } from '../api/types.ts';
import { describeAction } from '../chat/copy.ts';
import type { ChatMessage } from '../chat/controller.ts';
import { parseMarkdown, type Inline } from './markdown.ts';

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

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function formatTime(iso: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : timeFormat.format(date);
}

function renderInline(nodes: Inline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text': return <Fragment key={index}>{node.text}</Fragment>;
      case 'strong': return <strong key={index}>{renderInline(node.children)}</strong>;
      case 'em': return <em key={index}>{renderInline(node.children)}</em>;
      case 'code': return <code key={index}>{node.text}</code>;
      case 'link':
        return (
          <a key={index} href={node.href} target="_blank" rel="noopener noreferrer nofollow">
            {renderInline(node.children)}
          </a>
        );
    }
  });
}

/**
 * Assistant and team replies support a small Markdown subset; every string still ends up as a
 * React text node, never as HTML, so markup in a message is shown literally and cannot execute.
 * Visitor messages are shown exactly as typed.
 */
function MessageBody({ content, markdown }: { content: string; markdown: boolean }) {
  if (!markdown) return <p className="osw-text">{content}</p>;

  return (
    <div className="osw-text osw-rich">
      {parseMarkdown(content).map((block, index) => {
        if (block.type === 'heading') return <p key={index}><strong>{renderInline(block.children)}</strong></p>;
        if (block.type === 'paragraph') return <p key={index}>{renderInline(block.children)}</p>;
        const items = block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>);
        return block.ordered
          ? <ol key={index} start={block.start === 1 ? undefined : block.start}>{items}</ol>
          : <ul key={index}>{items}</ul>;
      })}
    </div>
  );
}

export function MessageList({ assistant, messages, typing }: MessageListProps) {
  const assistantName = assistant?.displayName ?? 'Assistant';

  return (
    <div className="osw-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
      {assistant && (
        <div className="osw-message osw-message--assistant">
          <span className="osw-author">{assistantName}</span>
          <MessageBody content={assistant.welcomeMessage} markdown />
        </div>
      )}
      {messages.map((message) => {
        const time = formatTime(message.createdAt);
        return (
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
            <MessageBody content={message.content} markdown={message.role !== 'user'} />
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
            {time && <time className="osw-time" dateTime={message.createdAt}>{time}</time>}
          </div>
        );
      })}
      {typing && (
        <div className="osw-typing" role="status">
          <span className="osw-dots" aria-hidden="true"><i /><i /><i /></span>
          <span>{`${assistantName} is typing…`}</span>
        </div>
      )}
    </div>
  );
}
