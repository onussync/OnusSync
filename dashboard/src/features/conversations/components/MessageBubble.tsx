import { Badge } from '../../../components/ui/Badge';
import type { Message, ToolExecutionSummary } from '../types';
import {
  classifyAssistantResponse,
  parseCitations,
  parseToolExecutions,
  traceReference,
} from '../responseDetails';
import './MessageBubble.css';

// Only these metadata keys are shown under "Response details"; everything else stays hidden.
const DETAIL_KEYS = ['mode', 'model', 'promptVersion', 'aiStatus', 'grounded', 'cacheLayer', 'inputTokens', 'outputTokens', 'totalTokens', 'latencyMs'] as const;

function executionBadgeTone(item: ToolExecutionSummary) {
  if (item.status === 'rejected' || item.status === 'failed') return 'danger';
  if (item.bookingStatus === 'pending_approval') return 'warning';
  if (item.status === 'recorded') return 'neutral';
  return 'success';
}

function executionBadgeLabel(item: ToolExecutionSummary): string {
  if (item.bookingStatus === 'pending_approval') return 'Pending Approval';
  if (item.resourceType === 'human_handoff') return 'Human Handoff Proposed';
  if (item.status === 'replayed') return 'Replayed';
  return item.status;
}

function authorLabel(role: Message['role']): string {
  if (role === 'user') return 'You';
  if (role === 'assistant') return 'Assistant';
  if (role === 'operator') return 'Operator';
  return 'System';
}

function AssistantSources({ message }: { message: Message }) {
  const classification = classifyAssistantResponse(message.metadata);
  const { citations, unreadable, malformed } = parseCitations(message.metadata.citationsJson);
  const sourcesUnavailable = malformed || unreadable > 0 || (classification.state === 'grounded' && citations.length === 0);

  return <>
    {citations.length > 0 && (
      <div className="message-sources">
        <p className="message-sources__title">Sources ({citations.length})</p>
        <ol className="message-sources__list" aria-label="Sources">
          {citations.map((cit) => (
            <li key={cit.chunkId}>
              <span className="message-sources__name">{cit.title}</span>
              <code title={`Document ${cit.sourceId} · chunk ${cit.chunkId}`}>chunk {cit.chunkId.slice(0, 8)}</code>
            </li>
          ))}
        </ol>
      </div>
    )}
    {sourcesUnavailable && (
      <p className="message-sources__unavailable" role="note">
        {citations.length > 0
          ? `${unreadable} source reference${unreadable === 1 ? '' : 's'} could not be displayed.`
          : 'Sources unavailable for this response.'}
      </p>
    )}
  </>;
}

export function MessageBubble({ message }: { message: Message }) {
  const isAssistant = message.role === 'assistant';
  const classification = isAssistant ? classifyAssistantResponse(message.metadata) : null;
  const executions = isAssistant ? parseToolExecutions(message.metadata.toolExecutionsJson) : [];
  const trace = isAssistant ? traceReference(message.metadata) : null;

  return (
    <article className={`conversation-bubble conversation-bubble--${message.role}`} data-response-state={classification?.state}>
      <header>
        <strong>{authorLabel(message.role)}</strong>
        {classification && <Badge tone={classification.tone} title={classification.description}>{classification.label}</Badge>}
        <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      </header>
      <p>{message.content}</p>
      {classification?.state === 'abstained' && <p className="message-state-note">{classification.description}</p>}
      {isAssistant && <AssistantSources message={message} />}
      {executions.length > 0 && (
        <div className="message-tools" aria-label="Tool execution results">
          {executions.map((ex, idx) => (
            <div key={`${ex.toolName}-${idx}`}>
              <Badge tone={executionBadgeTone(ex)}>{executionBadgeLabel(ex)}</Badge>{' '}
              <small><strong>{ex.toolName}</strong>{ex.code ? ` (${ex.code})` : ''}: {ex.message}</small>
            </div>
          ))}
        </div>
      )}
      {isAssistant && (
        <details className="conversation-metadata">
          <summary>Response details</summary>
          <dl className="message-details">
            <div>
              <dt>Trace reference</dt>
              <dd>{trace ? <code>{trace}</code> : 'Unavailable'}</dd>
            </div>
            {DETAIL_KEYS.filter((k) => message.metadata[k] !== undefined && message.metadata[k] !== null).map((k) => (
              <div key={k}><dt>{k}</dt><dd>{String(message.metadata[k])}</dd></div>
            ))}
          </dl>
          <small>The trace reference is the request ID recorded in redacted AI traces. Trace contents are not loaded in the dashboard.</small>
        </details>
      )}
    </article>
  );
}
