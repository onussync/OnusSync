import { Link } from 'react-router-dom';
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
import { ROUTES } from '../../../config/routes';
import { useAuth } from '../../auth/useAuth';
import type { UserMembershipSummary } from '../../auth/types';
import type { ConversationStatus } from '../types';
import { aiAvailability, selectableStatuses } from '../responseDetails';
import { useConversation } from '../useConversation';
import { MessageBubble } from './MessageBubble';

function statusBadgeTone(status: ConversationStatus) {
  if (status === 'active') return 'success';
  if (status === 'pending_human') return 'warning';
  if (status === 'closed') return 'danger';
  return 'neutral';
}

export function ConversationThread({ membership, id, onRemoved }: { membership: UserMembershipSummary; id: string; onRemoved: (id: string, purged: boolean) => void }) {
  const { user } = useAuth();
  const thread = useConversation(membership, id);
  const [destructive, setDestructive] = useState<'delete' | 'purge' | null>(null);
  const [confirmReturnAi, setConfirmReturnAi] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { const history = end.current?.parentElement; if (history) history.scrollTop = history.scrollHeight; }, [thread.messages.length]);
  const c = thread.conversation;
  const hasSuspendedWorkflow = thread.pendingApprovals.length > 0;
  const isHumanHandoff = c?.status === 'pending_human' || c?.status === 'human_active';
  const isAssignedToOther = Boolean(
    c?.assignedOperatorUserId && c.assignedOperatorUserId !== user?.id && membership.role !== 'owner',
  );
  const ai = c ? aiAvailability(c, thread.pendingApprovals.length) : null;
  const canSubmitAi = Boolean(ai?.canSubmit);

  return <Card className="conversation-thread">
    {thread.error && <CardBody><Alert tone="danger" title="Conversation request failed">
      {thread.turnFailure && <><strong>{thread.turnFailure.title}.</strong>{' '}</>}
      <span>{thread.error}</span>
      {thread.turnFailure && <span> Nothing was saved for this turn; your message is kept, and sending again reuses the same request key.</span>}
      {!c && <Button onClick={thread.retry}>Retry history</Button>}
    </Alert></CardBody>}
    {!c || !ai ? !thread.error && <CardBody><Spinner label="Loading conversation" /></CardBody> : <>
      <CardHeader title={thread.version?.displayName ?? 'Conversation'} subtitle={thread.version ? `Assistant v${thread.version.versionNumber} · ${c.channel}` : `Bound version ${c.assistantVersionId} · ${c.channel}`} actions={<><Badge tone={statusBadgeTone(c.status)}>{c.status.replaceAll('_', ' ')}</Badge>{membership.role === 'owner' && <ActionMenu disabled={thread.busy} items={[{label:'Delete',onSelect:()=>setDestructive('delete')},{label:'Purge permanently',danger:true,onSelect:()=>setDestructive('purge')}]} />}</>} />
      <CardBody className="conversation-controls">
        <SelectField id="conversation-status" label="Conversation status" disabled={thread.busy || (c.status === 'human_active' && isAssignedToOther)} value={c.status} onChange={e => void thread.changeStatus(e.target.value as ConversationStatus)}>{selectableStatuses(c.status).map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</SelectField>
        <p className="conversation-ai-state" data-ai-state={ai.state}>
          <Badge tone={ai.state === 'active' || ai.state === 'not_playground' ? 'success' : 'warning'}>{ai.label}</Badge>
          {ai.reason && <span>{ai.reason}</span>}
        </p>
        {!thread.approvalsVerified && (
          <Alert tone="warning" title="Approval status could not be verified">
            Pending booking approvals for this conversation could not be loaded. The server still blocks AI turns while an approval is pending. <Button variant="secondary" size="sm" disabled={thread.busy} onClick={thread.retry}>Reload conversation</Button>
          </Alert>
        )}
        {hasSuspendedWorkflow && (
          <Alert tone="warning" title="AI workflow suspended awaiting approval">
            {thread.pendingApprovals.map((pa) => (
              <div key={pa.id}>
                Pending booking approval ({pa.status}) ·{' '}
                <Link to={`${ROUTES.approvals}?approval=${encodeURIComponent(pa.id)}`}>
                  Review & decide approval
                </Link>
              </div>
            ))}
          </Alert>
        )}
        {isHumanHandoff && (
          <Alert tone={c.status === 'pending_human' ? 'warning' : 'info'} title={c.status === 'pending_human' ? 'Human handoff requested' : 'Human operator active'}>
            <div>
              {c.handoffReason ? `Reason: ${c.handoffReason}. ` : ''}
              {c.assignedOperatorUserId
                ? `Assigned operator: ${c.assignedOperatorUserId === user?.id ? 'You' : c.assignedOperatorUserId}`
                : 'Unassigned — accept handoff to take ownership.'}
            </div>
            <div className="conversation-handoff-actions">
              {c.status === 'pending_human' && (
                <Button variant="secondary" disabled={thread.busy} onClick={() => void thread.acceptHandoff()}>
                  Accept Handoff
                </Button>
              )}
              <Button
                variant="secondary"
                disabled={thread.busy || isAssignedToOther}
                onClick={() => setConfirmReturnAi(true)}
              >
                Return to AI
              </Button>
            </div>
            {isAssignedToOther && (
              <p>
                Only the assigned operator or an owner can send operator replies, close this conversation, or return it to AI.
              </p>
            )}
          </Alert>
        )}
      </CardBody>
      <div className="conversation-messages" role="log" aria-label="Conversation messages" aria-live="polite">
        {!thread.messages.length && <div className="conversation-empty">No messages yet. Send a question to test this assistant.</div>}
        {thread.messages.map(m => <MessageBubble key={m.id} message={m} />)}
        {thread.busy && <p role="status" className="conversation-generating"><Spinner size="sm" />Working… waiting for the complete response.</p>}<div ref={end} />
      </div>
      <CardBody className="conversation-composer">
        {isHumanHandoff && (
          <form
            onSubmit={e => { e.preventDefault(); void thread.sendOperatorReply(); }}
            style={{ marginBottom: '0.85rem', display: 'grid', gap: '0.5rem' }}
          >
            <TextareaField
              id="operator-reply-message"
              label="Operator message"
              rows={2}
              maxLength={4000}
              value={thread.operatorText}
              disabled={thread.busy || isAssignedToOther}
              onChange={e => thread.setOperatorText(e.target.value)}
              placeholder="Send a reply as the assigned human operator..."
            />
            <Button type="submit" variant="secondary" loading={thread.busy} disabled={!thread.operatorText.trim() || isAssignedToOther}>
              Send Operator Message
            </Button>
          </form>
        )}
        <form onSubmit={e => { e.preventDefault(); if (canSubmitAi) void thread.send(); }}>
        <div className="conversation-consent" style={{ display: 'grid', gap: '0.4rem', marginBottom: '0.6rem', fontSize: '0.85rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <input type="checkbox" checked={thread.grantLeadConsent} disabled={thread.busy || !canSubmitAi} onChange={e => thread.setGrantLeadConsent(e.target.checked)} />
              <span>Explicit consent: Lead capture</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <input type="checkbox" checked={thread.grantBookingConsent} disabled={thread.busy || !canSubmitAi} onChange={e => thread.setGrantBookingConsent(e.target.checked)} />
              <span>Explicit consent: Pending booking request</span>
            </label>
          </div>
          {(thread.grantLeadConsent || thread.grantBookingConsent) && (
            <input
              type="text"
              aria-label="Consent statement"
              value={thread.consentText}
              disabled={thread.busy || !canSubmitAi}
              onChange={e => thread.setConsentText(e.target.value)}
              placeholder="Explicit customer consent statement"
              style={{ padding: '0.35rem 0.5rem', borderRadius: '0.375rem', border: '1px solid var(--border-subtle, #cbd5e1)' }}
            />
          )}
        </div>
        <TextareaField id="playground-message" label="Message to assistant" rows={2} maxLength={4000} value={thread.text} disabled={thread.busy || !canSubmitAi} onChange={e => thread.setText(e.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!thread.busy && thread.text.trim() && canSubmitAi) void thread.send();
          }
        }} hint="Enter to send · Shift+Enter for a new line." />
        <Button type="submit" loading={thread.busy} disabled={!thread.text.trim() || !canSubmitAi} aria-label="Send message"><Icon name="send" size={18} /><span className="sr-only">Send message</span></Button>
        {!canSubmitAi && <p>{ai.reason}</p>}
      </form></CardBody>
    </>}
    <ConfirmDialog open={confirmReturnAi} title="Return conversation to AI?" description="This resolves the active human handoff and sets the conversation status back to active so AI turns can resume." confirmLabel="Return to AI" loading={thread.busy} errorMessage={thread.error} onCancel={() => setConfirmReturnAi(false)} onConfirm={() => { setConfirmReturnAi(false); void thread.returnToAi(); }} />
    <ConfirmDialog open={Boolean(destructive)} title={destructive === 'purge' ? 'Permanently purge conversation?' : 'Delete conversation?'} description={destructive === 'purge' ? 'This permanently removes this conversation and all its messages. This cannot be undone.' : 'This removes the conversation from active listings. Its stored records remain until purged.'} confirmLabel={destructive === 'purge' ? 'Purge permanently' : 'Delete conversation'} loading={thread.busy} errorMessage={thread.error} onCancel={() => setDestructive(null)} onConfirm={() => void thread.perform(async api => { await api.remove(id, destructive === 'purge'); onRemoved(id, destructive === 'purge'); })} />
  </Card>;
}
