import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { OnusSyncClient } from '../client';
import { OnusSyncError } from '../errors';
import type { Citation, Conversation, Message, MessageConsent, MessageRole } from '../types';
import { OnusSyncContext } from './context';

export interface ChatMessage {
  /** Stable key for lists: the server ID once known, a local ID while sending/failed. */
  localId: string;
  /** Server message ID; absent until the server has stored the message. */
  id?: string;
  sequenceNumber?: number;
  role: MessageRole;
  content: string;
  citations: Citation[];
  createdAt: string;
  status: 'sent' | 'sending' | 'failed';
  error?: OnusSyncError;
}

export type ChatMode = 'ai' | 'human' | 'closed';

export interface UseOnusChatOptions {
  /** Open this conversation instead of resuming the latest open one. */
  conversationId?: string;
  /** Resume the newest non-closed conversation on load. Default true. */
  resumeLatest?: boolean;
  /** Messages fetched per request while loading history (1-100). Default 50. */
  pageSize?: number;
  /** Stop auto-loading history after this many messages; use `loadMoreHistory` for the rest. Default 200. */
  maxInitialMessages?: number;
  /** While a human is involved, check for new messages this often. 0 disables. Default 5000 ms. */
  pollIntervalMs?: number;
}

export interface UseOnusChat {
  conversation: Conversation | null;
  messages: ChatMessage[];
  /** `ai`: the assistant answers. `human`: a team member is (or will be) replying. `closed`: finished. */
  mode: ChatMode;
  /** Loading the conversation and its history. */
  isLoadingHistory: boolean;
  /** A message is being sent. */
  isSending: boolean;
  /** The assistant is composing an answer to a sent message (typing indicator). */
  isAssistantTyping: boolean;
  hasMoreHistory: boolean;
  isLoadingMore: boolean;
  /** Last error from loading or an action. Failed sends are also marked on the message itself. */
  error: OnusSyncError | null;
  /** Resolves true when the message was stored; false when it failed (it stays in `messages` as `failed`). */
  send: (text: string, options?: { consent?: MessageConsent }) => Promise<boolean>;
  /** Re-send a failed message with its original idempotency key. */
  retry: (localId: string) => Promise<boolean>;
  loadMoreHistory: () => Promise<void>;
  /** Hand the conversation to a human. */
  requestHuman: (reason?: string) => Promise<boolean>;
  /** Give the conversation back to the assistant. */
  returnToAi: () => Promise<boolean>;
  /** Forget the current conversation locally; the next `send` starts a new one. */
  startNewConversation: () => void;
  reload: () => Promise<void>;
  clearError: () => void;
}

interface Pending {
  idempotencyKey: string;
  content: string;
  consent: MessageConsent | undefined;
}

interface ChatState {
  conversation: Conversation | null;
  messages: ChatMessage[];
  lastSequence: number;
  nextAfterSequence: number | null;
  isLoadingHistory: boolean;
  isLoadingMore: boolean;
  sendingCount: number;
  typingCount: number;
  error: OnusSyncError | null;
}

const INITIAL: ChatState = {
  conversation: null,
  messages: [],
  lastSequence: 0,
  nextAfterSequence: null,
  isLoadingHistory: false,
  isLoadingMore: false,
  sendingCount: 0,
  typingCount: 0,
  error: null,
};

const toChatMessage = (message: Message): ChatMessage => ({
  localId: message.id,
  id: message.id,
  sequenceNumber: message.sequenceNumber,
  role: message.role,
  content: message.content,
  citations: message.citations,
  createdAt: message.createdAt,
  status: 'sent',
});

/** Merge server messages by ID, keep unsent local messages last, and order sent ones by sequence. */
function upsert(existing: ChatMessage[], incoming: Message[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  const locals: ChatMessage[] = [];

  for (const message of existing) {
    if (message.id) byId.set(message.id, message);
    else locals.push(message);
  }

  for (const message of incoming) byId.set(message.id, toChatMessage(message));

  const sent = [...byId.values()].sort((a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0));
  return [...sent, ...locals];
}

const maxSequence = (messages: Message[], current: number) => messages.reduce((max, m) => Math.max(max, m.sequenceNumber), current);

const toError = (error: unknown): OnusSyncError =>
  error instanceof OnusSyncError ? error : new OnusSyncError('UNKNOWN', 'Unexpected failure.', { cause: error });

function modeOf(conversation: Conversation | null): ChatMode {
  if (!conversation) return 'ai';
  if (conversation.status === 'closed') return 'closed';
  return conversation.status === 'active' ? 'ai' : 'human';
}

/**
 * Chat state for one conversation: history, optimistic sending with idempotent retries, typing
 * and loading indicators, handoff to a human and back, and polling while a human is involved.
 * Must be used inside `OnusSyncProvider`.
 */
export function useOnusChat(options: UseOnusChatOptions = {}): UseOnusChat {
  const context = useContext(OnusSyncContext);

  if (!context) {
    throw new Error('useOnusChat must be used inside <OnusSyncProvider>.');
  }

  const { client, configError } = context;
  const { conversationId, resumeLatest = true, pageSize = 50, maxInitialMessages = 200, pollIntervalMs = 5000 } = options;
  const [state, setState] = useState<ChatState>(INITIAL);
  const stateRef = useRef(state);
  const pending = useRef(new Map<string, Pending>());
  const sendChain = useRef<Promise<unknown>>(Promise.resolve());
  const generation = useRef(0);
  const localCounter = useRef(0);
  const mounted = useRef(true);
  const [clientState, setClientState] = useState(() => client?.getState() ?? null);

  const update = useCallback((patch: (current: ChatState) => ChatState) => {
    setState((current) => {
      const next = patch(current);
      stateRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Follow client state without re-rendering for unrelated changes.
  useEffect(() => {
    if (!client) return undefined;
    setClientState(client.getState());
    return client.subscribe(() => setClientState(client.getState()));
  }, [client]);

  const isReady = clientState?.status === 'ready';
  const hasSession = clientState?.hasSession === true;
  const identified = clientState?.identified ?? null;

  const requireClient = useCallback((): OnusSyncClient => {
    if (!client) throw configError ?? new OnusSyncError('INVALID_CONFIG', 'OnusSync is not configured.');
    return client;
  }, [client, configError]);

  // ---- History -----------------------------------------------------------------------------------

  const fetchHistory = useCallback(
    async (target: Conversation, token: number): Promise<void> => {
      const api = requireClient().conversations;
      let messages: Message[] = [];
      let after = 0;
      let next: number | null = null;

      for (;;) {
        const page = await api.listMessages(target.id, { afterSequence: after, limit: pageSize });
        if (token !== generation.current) return;
        messages = messages.concat(page.messages);
        next = page.nextAfterSequence;
        if (!page.hasMore || next === null || messages.length >= maxInitialMessages) break;
        after = next;
      }

      if (!mounted.current || token !== generation.current) return;
      update((current) => ({
        ...current,
        conversation: target,
        messages: upsert([], messages),
        lastSequence: maxSequence(messages, 0),
        nextAfterSequence: next,
      }));
    },
    [maxInitialMessages, pageSize, requireClient, update],
  );

  const load = useCallback(async (): Promise<void> => {
    const token = ++generation.current;
    update((current) => ({ ...current, isLoadingHistory: true, error: null }));

    try {
      const api = requireClient().conversations;
      let target: Conversation | null = null;

      if (conversationId) {
        target = await api.get(conversationId);
      } else if (resumeLatest) {
        let cursor: string | undefined;

        do {
          const page = await api.list({ limit: 10, cursor });
          if (token !== generation.current) return;
          target = page.conversations.find((c) => c.status !== 'closed') ?? null;
          cursor = target ? undefined : page.nextCursor ?? undefined;
        } while (!target && cursor);
      }

      if (token !== generation.current) return;

      if (target) {
        await fetchHistory(target, token);
      } else {
        update((current) => ({ ...INITIAL, isLoadingHistory: current.isLoadingHistory }));
      }
    } catch (error) {
      if (mounted.current && token === generation.current) update((current) => ({ ...current, error: toError(error) }));
    } finally {
      if (mounted.current && token === generation.current) update((current) => ({ ...current, isLoadingHistory: false }));
    }
  }, [conversationId, fetchHistory, requireClient, resumeLatest, update]);

  // Load when the client becomes ready, the requested conversation changes, or the customer
  // identity changes (linking moves history to the customer; unlinking starts a new anonymous one).
  useEffect(() => {
    if (!isReady || !hasSession) return;
    void load();
  }, [isReady, hasSession, identified, load]);

  // Signing out clears everything that belongs to the previous session.
  useEffect(() => {
    if (clientState && !clientState.hasSession && clientState.status !== 'initializing') {
      generation.current += 1;
      pending.current.clear();
      update(() => INITIAL);
    }
  }, [clientState, update]);

  const loadMoreHistory = useCallback(async (): Promise<void> => {
    const { conversation, nextAfterSequence, isLoadingMore } = stateRef.current;
    if (!conversation || nextAfterSequence === null || isLoadingMore) return;

    const token = generation.current;
    update((current) => ({ ...current, isLoadingMore: true }));

    try {
      const page = await requireClient().conversations.listMessages(conversation.id, { afterSequence: nextAfterSequence, limit: pageSize });
      if (!mounted.current || token !== generation.current) return;
      update((current) => ({
        ...current,
        messages: upsert(current.messages, page.messages),
        lastSequence: maxSequence(page.messages, current.lastSequence),
        nextAfterSequence: page.hasMore ? page.nextAfterSequence : null,
      }));
    } catch (error) {
      if (mounted.current) update((current) => ({ ...current, error: toError(error) }));
    } finally {
      if (mounted.current) update((current) => ({ ...current, isLoadingMore: false }));
    }
  }, [pageSize, requireClient, update]);

  // ---- Sending -----------------------------------------------------------------------------------

  const deliver = useCallback(
    async (localId: string): Promise<boolean> => {
      const request = pending.current.get(localId);
      if (!request) return false;

      const token = generation.current;
      const api = requireClient();
      const conversationBefore = stateRef.current.conversation;
      const aiMode = modeOf(conversationBefore) !== 'human';

      update((current) => ({
        ...current,
        error: null,
        sendingCount: current.sendingCount + 1,
        typingCount: current.typingCount + (aiMode ? 1 : 0),
        messages: current.messages.map((m) => (m.localId === localId ? { ...m, status: 'sending' as const, error: undefined } : m)),
      }));

      try {
        await api.initialize();
        let conversation = stateRef.current.conversation;

        if (!conversation) {
          conversation = await api.conversations.create();
          if (mounted.current && token === generation.current) update((current) => ({ ...current, conversation }));
        }

        const result = await api.conversations.sendMessage(conversation.id, request.content, {
          idempotencyKey: request.idempotencyKey,
          ...(request.consent ? { consent: request.consent } : {}),
        });

        pending.current.delete(localId);
        if (!mounted.current || token !== generation.current) return true;

        const stored = [result.userMessage, ...(result.assistantMessage ? [result.assistantMessage] : [])];
        update((current) => ({
          ...current,
          messages: upsert(
            current.messages.filter((m) => m.localId !== localId),
            stored,
          ),
          lastSequence: maxSequence(stored, current.lastSequence),
          // Keep the cursor for older pages; new messages are already merged by ID.
          conversation:
            current.conversation && result.mode === 'human' && current.conversation.status === 'active'
              ? { ...current.conversation, status: 'pending_human' }
              : current.conversation,
        }));
        return true;
      } catch (error) {
        const failure = toError(error);

        if (mounted.current && token === generation.current) {
          update((current) => ({
            ...current,
            error: failure,
            conversation:
              failure.code === 'CONVERSATION_CLOSED' && current.conversation
                ? { ...current.conversation, status: 'closed' }
                : current.conversation,
            messages: current.messages.map((m) => (m.localId === localId ? { ...m, status: 'failed' as const, error: failure } : m)),
          }));
        }
        return false;
      } finally {
        if (mounted.current && token === generation.current) {
          update((current) => ({
            ...current,
            sendingCount: Math.max(0, current.sendingCount - 1),
            typingCount: Math.max(0, current.typingCount - (aiMode ? 1 : 0)),
          }));
        }
      }
    },
    [requireClient, update],
  );

  // Sends are serialized so replies keep their order even when the user sends quickly.
  const enqueue = useCallback(
    (localId: string): Promise<boolean> => {
      const run = sendChain.current.then(() => deliver(localId));
      sendChain.current = run.catch(() => undefined);
      return run;
    },
    [deliver],
  );

  const send = useCallback(
    async (text: string, sendOptions: { consent?: MessageConsent } = {}): Promise<boolean> => {
      const content = typeof text === 'string' ? text.trim() : '';

      if (content.length === 0) return false;

      let idempotencyKey: string;

      try {
        idempotencyKey = await requireClient().createIdempotencyKey();
      } catch (error) {
        update((current) => ({ ...current, error: toError(error) }));
        return false;
      }

      const localId = `local-${++localCounter.current}`;
      pending.current.set(localId, { idempotencyKey, content, consent: sendOptions.consent });
      update((current) => ({
        ...current,
        messages: [
          ...current.messages,
          { localId, role: 'user', content, citations: [], createdAt: new Date().toISOString(), status: 'sending' },
        ],
      }));

      return enqueue(localId);
    },
    [enqueue, requireClient, update],
  );

  const retry = useCallback(
    async (localId: string): Promise<boolean> => {
      const message = stateRef.current.messages.find((m) => m.localId === localId);
      if (!message || message.status !== 'failed') return false;
      return enqueue(localId);
    },
    [enqueue],
  );

  // ---- Handoff -----------------------------------------------------------------------------------

  const runAction = useCallback(
    async (action: (api: OnusSyncClient, conversation: Conversation) => Promise<Conversation>): Promise<boolean> => {
      const conversation = stateRef.current.conversation;
      const token = generation.current;

      if (!conversation) {
        update((current) => ({ ...current, error: new OnusSyncError('NOT_FOUND', 'There is no conversation yet. Send a message first.') }));
        return false;
      }

      try {
        const updated = await action(requireClient(), conversation);
        if (mounted.current && token === generation.current) update((current) => ({ ...current, error: null, conversation: updated }));
        return true;
      } catch (error) {
        if (mounted.current && token === generation.current) update((current) => ({ ...current, error: toError(error) }));
        return false;
      }
    },
    [requireClient, update],
  );

  const requestHuman = useCallback(
    (reason?: string) => runAction(async (api, c) => (await api.conversations.requestHandoff(c.id, reason)).conversation),
    [runAction],
  );

  const returnToAi = useCallback(
    () => runAction((api, c) => api.conversations.returnToAi(c.id)),
    [runAction],
  );

  const startNewConversation = useCallback(() => {
    generation.current += 1;
    pending.current.clear();
    update(() => INITIAL);
  }, [update]);

  // ---- Polling while a human is involved -----------------------------------------------------------

  const watchingId = state.conversation && modeOf(state.conversation) === 'human' ? state.conversation.id : null;

  useEffect(() => {
    if (!watchingId || pollIntervalMs <= 0 || !client) return undefined;

    let running = false;
    const timer = setInterval(() => {
      if (running || stateRef.current.sendingCount > 0) return;
      running = true;
      const token = generation.current;

      void (async () => {
        try {
          const [page, conversation] = await Promise.all([
            client.conversations.listMessages(watchingId, { afterSequence: stateRef.current.lastSequence, limit: pageSize }),
            client.conversations.get(watchingId),
          ]);
          if (!mounted.current || token !== generation.current) return;
          update((current) => ({
            ...current,
            conversation,
            messages: upsert(current.messages, page.messages),
            lastSequence: maxSequence(page.messages, current.lastSequence),
          }));
        } catch {
          // Transient polling failures are retried on the next tick; a persistent problem
          // surfaces through the next user action.
        } finally {
          running = false;
        }
      })();
    }, pollIntervalMs);

    return () => clearInterval(timer);
  }, [client, pageSize, pollIntervalMs, update, watchingId]);

  const clearError = useCallback(() => update((current) => ({ ...current, error: null })), [update]);

  return useMemo<UseOnusChat>(
    () => ({
      conversation: state.conversation,
      messages: state.messages,
      mode: modeOf(state.conversation),
      isLoadingHistory: state.isLoadingHistory,
      isSending: state.sendingCount > 0,
      isAssistantTyping: state.typingCount > 0,
      hasMoreHistory: state.nextAfterSequence !== null,
      isLoadingMore: state.isLoadingMore,
      error: state.error ?? (client ? null : configError),
      send,
      retry,
      loadMoreHistory,
      requestHuman,
      returnToAi,
      startNewConversation,
      reload: load,
      clearError,
    }),
    [state, client, configError, send, retry, loadMoreHistory, requestHuman, returnToAi, startNewConversation, load, clearError],
  );
}
