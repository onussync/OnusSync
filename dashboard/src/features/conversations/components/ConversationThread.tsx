import { ActionMenu } from '../../../components/ui/ActionMenu';
import { Icon } from '../../../components/ui/Icons';
import { useEffect, useRef, useState } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { SelectField } from '../../../components/ui/SelectField';
import { Spinner } from '../../../components/ui/Spinner';
import { TextareaField } from '../../../components/ui/TextareaField';
import type { UserMembershipSummary } from '../../auth/types';
import { STATUSES, type ConversationStatus, type ToolExecutionSummary } from '../types';
import { useConversation } from '../useConversation';

interface StoredCitation {
  sourceId: string;
  chunkId: string;
  title: string;
}

function parseToolExecutions(raw: unknown): ToolExecutionSummary[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ToolExecutionSummary =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.toolName === 'string' &&
        typeof item.status === 'string' &&
        typeof item.message === 'string',
    );
  } catch {
    return [];
  }
}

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

function parseCitations(raw: unknown): StoredCitation[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredCitation =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.sourceId === 'string' &&
        typeof item.chunkId === 'string' &&
        typeof item.title === 'string',
    );
  } catch {
    return [];
  }
}

export function ConversationThread({ membership, id, onRemoved }: { membership: UserMembershipSummary; id: string; onRemoved: (id: string, purged: boolean) => void }) {
  const thread = useConversation(membership, id);
  const [destructive, setDestructive] = useState<'delete' | 'purge' | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { const history = end.current?.parentElement; if (history) history.scrollTop = history.scrollHeight; }, [thread.messages.length]);
  const c = thread.conversation;
  return <Card className="conversation-thread">
    {thread.error && <CardBody><Alert tone="danger" title="Conversation request failed">{thread.error}{!c && <Button onClick={thread.retry}>Retry history</Button>}</Alert></CardBody>}
    {!c ? !thread.error && <CardBody><Spinner label="Loading conversation" /></CardBody> : <>
      <CardHeader title={thread.version?.displayName ?? 'Conversation'} subtitle={thread.version ? `Assistant v${thread.version.versionNumber} · ${c.channel}` : `Bound version ${c.assistantVersionId} · ${c.channel}`} actions={<><Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{c.status.replaceAll('_', ' ')}</Badge>{membership.role === 'owner' && <ActionMenu disabled={thread.busy} items={[{label:'Delete',onSelect:()=>setDestructive('delete')},{label:'Purge permanently',danger:true,onSelect:()=>setDestructive('purge')}]} />}</>} />
      <CardBody className="conversation-controls">
        <SelectField id="conversation-status" label="Conversation status" disabled={thread.busy} value={c.status} onChange={e => void thread.changeStatus(e.target.value as ConversationStatus)}>{STATUSES.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</SelectField>

      </CardBody>
      <div className="conversation-messages" role="log" aria-label="Conversation messages" aria-live="polite">
        {!thread.messages.length && <div className="conversation-empty">No messages yet. Send a question to test this assistant.</div>}
        {thread.messages.map(m => {
          const citations = m.role === 'assistant' ? parseCitations(m.metadata.citationsJson) : [];
          const executions = m.role === 'assistant' ? parseToolExecutions(m.metadata.toolExecutionsJson) : [];
          const isAbstained = m.role === 'assistant' && m.metadata.aiStatus === 'abstained';
          const isGrounded = m.role === 'assistant' && m.metadata.grounded === true;
          return <article key={m.id} className={`conversation-bubble conversation-bubble--${m.role}`}><header><strong>{m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Assistant' : m.role}</strong>{isGrounded && <Badge tone="success">Grounded</Badge>}{isAbstained && <Badge tone="warning">Abstained</Badge>}<time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></header><p>{m.content}</p>{citations.length > 0 && <div className="conversation-citations"><small><strong>Sources:</strong> {citations.map(cit => `${cit.title} (${cit.chunkId.slice(0, 8)})`).join(' · ')}</small></div>}{executions.length > 0 && <div className="conversation-citations" aria-label="Tool execution results">{executions.map((ex, idx) => <div key={`${ex.toolName}-${idx}`}><Badge tone={executionBadgeTone(ex)}>{executionBadgeLabel(ex)}</Badge> <small><strong>{ex.toolName}</strong>{ex.code ? ` (${ex.code})` : ''}: {ex.message}</small></div>)}</div>}{m.role === 'assistant' && <details className="conversation-metadata"><summary>Response details</summary><small>{['mode', 'model', 'promptVersion', 'aiStatus', 'grounded', 'inputTokens', 'outputTokens', 'totalTokens', 'latencyMs'].filter(k => m.metadata[k] !== undefined).map(k => `${k}: ${String(m.metadata[k])}`).join(' · ')}</small></details>}</article>;
        })}
        {thread.busy && <p role="status" className="conversation-generating"><Spinner size="sm" />Working… waiting for the complete response.</p>}<div ref={end} />
      </div>
      <CardBody className="conversation-composer"><form onSubmit={e => { e.preventDefault(); void thread.send(); }}>
        <div className="conversation-consent" style={{ display: 'grid', gap: '0.4rem', marginBottom: '0.6rem', fontSize: '0.85rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <input type="checkbox" checked={thread.grantLeadConsent} disabled={thread.busy} onChange={e => thread.setGrantLeadConsent(e.target.checked)} />
              <span>Explicit consent: Lead capture</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <input type="checkbox" checked={thread.grantBookingConsent} disabled={thread.busy} onChange={e => thread.setGrantBookingConsent(e.target.checked)} />
              <span>Explicit consent: Pending booking request</span>
            </label>
          </div>
          {(thread.grantLeadConsent || thread.grantBookingConsent) && (
            <input
              type="text"
              aria-label="Consent statement"
              value={thread.consentText}
              disabled={thread.busy}
              onChange={e => thread.setConsentText(e.target.value)}
              placeholder="Explicit customer consent statement"
              style={{ padding: '0.35rem 0.5rem', borderRadius: '0.375rem', border: '1px solid var(--border-subtle, #cbd5e1)' }}
            />
          )}
        </div>
        <TextareaField id="playground-message" label="Message to assistant" rows={2} maxLength={4000} value={thread.text} disabled={thread.busy || c.channel !== 'playground' || c.status !== 'active'} onChange={e => thread.setText(e.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!thread.busy && thread.text.trim() && c.status === 'active' && c.channel === 'playground') void thread.send();
          }
        }} hint="Enter to send · Shift+Enter for a new line." />
        <Button type="submit" loading={thread.busy} disabled={!thread.text.trim() || c.status !== 'active' || c.channel !== 'playground'} aria-label="Send message"><Icon name="send" size={18} /><span className="sr-only">Send message</span></Button>
        {c.status !== 'active' && <p>AI replies are paused. Set the status to active to continue testing.</p>}
      </form></CardBody>
    </>}
    <ConfirmDialog open={Boolean(destructive)} title={destructive === 'purge' ? 'Permanently purge conversation?' : 'Delete conversation?'} description={destructive === 'purge' ? 'This permanently removes this conversation and all its messages. This cannot be undone.' : 'This removes the conversation from active listings. Its stored records remain until purged.'} confirmLabel={destructive === 'purge' ? 'Purge permanently' : 'Delete conversation'} loading={thread.busy} errorMessage={thread.error} onCancel={() => setDestructive(null)} onConfirm={() => void thread.perform(async api => { await api.remove(id, destructive === 'purge'); onRemoved(id, destructive === 'purge'); })} />
  </Card>;
}
