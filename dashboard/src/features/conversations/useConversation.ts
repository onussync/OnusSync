import { useEffect, useRef, useState } from 'react';
import type { UserMembershipSummary } from '../auth/types';
import { assistantRequest } from '../assistants/api';
import type { AssistantVersion } from '../assistants/types';
import { ApprovalsApi } from '../approvals/api';
import type { ApprovalRequest } from '../approvals/types';
import { ApiClientError } from '../../services/api/client.ts';
import { ConversationApi, formatConversationError } from './api';
import { describeTurnFailure, type TurnFailureKind } from './responseDetails';
import { logicalRequest, validateMessage } from './validation';
import type { Conversation, Message, TurnConsentPayload, TurnConsentScope } from './types';

export function useConversation(membership: UserMembershipSummary, id: string) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [version, setVersion] = useState<AssistantVersion | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRequest[]>([]);
  // false = the approvals request failed, so a pending approval can be neither confirmed nor ruled out.
  const [approvalsVerified, setApprovalsVerified] = useState(true);
  const [turnFailure, setTurnFailure] = useState<{ kind: TurnFailureKind; title: string } | null>(null);
  const [text, setText] = useState('');
  const [operatorText, setOperatorText] = useState('');
  const [grantLeadConsent, setGrantLeadConsent] = useState(false);
  const [grantBookingConsent, setGrantBookingConsent] = useState(false);
  const [consentText, setConsentText] = useState('Customer explicitly consented to this action.');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const active = useRef<{ api: ConversationApi; signal: AbortSignal } | null>(null);
  const locked = useRef(false);
  const pending = useRef<{ content: string; key: string } | null>(null);
  const pendingOperator = useRef<{ content: string; key: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const api = new ConversationApi(membership, controller.signal);
    const approvalsApi = new ApprovalsApi(membership, controller.signal);
    active.current = { api, signal: controller.signal };

    async function load() {
      try {
        const [c, m, approvalsRes] = await Promise.all([
          api.conversation(id),
          api.messages(id),
          approvalsApi.listApprovals({ status: 'pending', limit: 100 }).catch(() => null),
        ]);
        const history = await assistantRequest(membership, controller.signal, 'versions', c.assistantId);
        if (controller.signal.aborted) return;
        setConversation(c);
        setMessages(m);
        setPendingApprovals(approvalsRes ? approvalsRes.approvals.filter((a) => a.conversationId === id) : []);
        setApprovalsVerified(approvalsRes !== null);
        if ('versions' in history) {
          setVersion(history.versions.find((v) => v.id === c.assistantVersionId) ?? null);
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(formatConversationError(e));
      }
    }

    void load();
    return () => controller.abort();
  }, [membership, id, revision]);

  async function perform(operation: (api: ConversationApi) => Promise<void>, onFailure?: (error: unknown) => void) {
    const scope = active.current;
    if (!scope || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setTurnFailure(null);
    try {
      await operation(scope.api);
    } catch (e) {
      if (!scope.signal.aborted) {
        setError(formatConversationError(e));
        onFailure?.(e);
        // 403/409 mean the screen is out of date (status, ownership, or approval changed
        // elsewhere). Reload the conversation so it shows what the backend reports.
        if (e instanceof ApiClientError && (e.status === 409 || e.status === 403)) setRevision((n) => n + 1);
      }
    } finally {
      locked.current = false;
      if (!scope.signal.aborted) setBusy(false);
    }
  }

  async function send() {
    const issue = validateMessage(text);
    if (issue) { setError(issue); return; }
    const scopes: TurnConsentScope[] = [];
    if (grantLeadConsent) scopes.push('lead_capture');
    if (grantBookingConsent) scopes.push('appointment_booking');
    if (scopes.length > 0 && !consentText.trim()) {
      setError('Consent statement is required when customer consent is enabled.');
      return;
    }
    const consent: TurnConsentPayload | undefined = scopes.length > 0
      ? { granted: true, consentText: consentText.trim(), scope: scopes }
      : undefined;

    await perform(async (api) => {
      const logical = logicalRequest(pending.current, text.trim());
      pending.current = logical;
      const result = await api.turn(id, logical.content, logical.key, consent);
      setMessages((previous) => {
        const map = new Map(previous.map((m) => [m.id, m]));
        map.set(result.userMessage.id, result.userMessage);
        map.set(result.assistantMessage.id, result.assistantMessage);
        return [...map.values()].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
      });
      setText('');
      pending.current = null;
      setGrantLeadConsent(false);
      setGrantBookingConsent(false);
      setRevision((n) => n + 1);
    }, (e) => setTurnFailure(describeTurnFailure(e)));
  }

  async function sendOperatorReply() {
    const issue = validateMessage(operatorText);
    if (issue) { setError(issue); return; }

    await perform(async (api) => {
      const logical = logicalRequest(pendingOperator.current, operatorText.trim());
      pendingOperator.current = logical;
      const result = await api.sendOperatorMessage(id, logical.content, logical.key);
      setMessages((previous) => {
        const map = new Map(previous.map((m) => [m.id, m]));
        map.set(result.message.id, result.message);
        return [...map.values()].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
      });
      setOperatorText('');
      pendingOperator.current = null;
      setRevision((n) => n + 1);
    });
  }

  function retry() {
    setError('');
    setTurnFailure(null);
    setConversation(null);
    setRevision((n) => n + 1);
  }

  return {
    conversation,
    version,
    messages,
    pendingApprovals,
    approvalsVerified,
    turnFailure,
    text,
    setText,
    operatorText,
    setOperatorText,
    grantLeadConsent,
    setGrantLeadConsent,
    grantBookingConsent,
    setGrantBookingConsent,
    consentText,
    setConsentText,
    error,
    busy,
    send,
    sendOperatorReply,
    retry,
    perform,
    acceptHandoff: () =>
      perform(async (api) => {
        const res = await api.acceptHandoff(id);
        setConversation(res.conversation);
        setRevision((n) => n + 1);
      }),
    returnToAi: () =>
      perform(async (api) => {
        const updated = await api.returnToAi(id);
        setConversation(updated);
        setRevision((n) => n + 1);
      }),
    changeStatus: (status: Conversation['status']) =>
      perform(async (api) => setConversation(await api.status(id, status))),
  };
}
