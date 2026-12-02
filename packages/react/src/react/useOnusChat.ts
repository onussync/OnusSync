import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { OnusSyncClient } from '../client.js';
import { OnusSyncError } from '../errors.js';
import { generateUuid } from '../session-manager.js';
import type { Citation, Conversation, Message, MessageConsent, MessageRole } from '../types.js';
import { OnusSyncContext } from './context.js';
import { useOnusSync } from './useOnusSync.js';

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
  /** Automatically load the conversation history list when ready. Default false. */
  loadConversationList?: boolean;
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
  /** Conversation history list and pagination. */
  conversations: Conversation[];
  isLoadingConversations: boolean;
  hasMoreConversations: boolean;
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
  /** Open a specific conversation by ID and load its messages. */
  selectConversation: (conversationId: string) => Promise<void>;
  /** Load the first page of conversation history. */
  loadConversations: (limit?: number) => Promise<void>;
  /** Load the next page of conversation history. */
  loadMoreConversations: (limit?: number) => Promise<void>;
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

interface ConversationsListState {
  items: Conversation[];
  nextCursor: string | null;
  isLoading: boolean;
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

const INITIAL_CONVERSATIONS: ConversationsListState = {
  items: [],
  nextCursor: null,
  isLoading: false,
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

function mergeConversations(existing: Conversation[], incoming: Conversation[]): Conversation[] {
  const byId = new Map<string, Conversation>();
  for (const c of existing) byId.set(c.id, c);
  for (const c of incoming) byId.set(c.id, c);
  return [...byId.values()];
}

function modeOf(conversation: Conversation | null): ChatMode {
  if (!conversation || conversation.status === 'active') return 'ai';
  if (conversation.status === 'closed') return 'closed';
  return 'human';
}

function toSdkError(error: unknown): OnusSyncError {
  return error instanceof OnusSyncError ? error : new OnusSyncError('UNKNOWN', 'Unexpected error.', { cause: error });
}

/**
 * Headless conversation hook: manages conversation state, message sending, idempotent retries,
 * pagination, conversation history, and human handoff.
 */
export function useOnusChat(options: UseOnusChatOptions = {}): UseOnusChat {
  const context = useContext(OnusSyncContext);
  if (!context) throw new Error('useOnusChat must be used inside <OnusSyncProvider>.');

  const { isReady } = useOnusSync();
  const { client } = context;

  const {
    conversationId,
    resumeLatest = true,
    pageSize = 50,
    maxInitialMessages = 200,
    pollIntervalMs = 5_000,
    loadConversationList = false,
  } = options;

  const [state, setState] = useState<ChatState>(INITIAL);
  const [convList, setConvList] = useState<ConversationsListState>(INITIAL_CONVERSATIONS);

  const pendingRef = useRef(new Map<string, Pending>());
  const generationRef = useRef(0);
  const stateRef = useRef(state);
  const convListRef = useRef(convList);
  const activeCreateRef = useRef<Promise<Conversation> | null>(null);
  const localSeqRef = useRef(0);
  const mountedRef = useRef(true);

  stateRef.current = state;
  convListRef.current = convList;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setIfMounted = useCallback((updater: (prev: ChatState) => ChatState) => {
    if (mountedRef.current) setState(updater);
  }, []);

  const loadMessagesFrom = useCallback(
    async (c: OnusSyncClient, id: string, startAfter: number, cap: number, gen: number) => {
      let after = startAfter;
      let loaded = 0;

      for (;;) {
        const page = await c.conversations.listMessages(id, { afterSequence: after, limit: pageSize });
        if (generationRef.current !== gen || !mountedRef.current) return;

        const newest = page.messages.at(-1)?.sequenceNumber;
        loaded += page.messages.length;

        setIfMounted((prev) => ({
          ...prev,
          messages: upsert(prev.messages, page.messages),
          lastSequence: newest !== undefined ? Math.max(prev.lastSequence, newest) : prev.lastSequence,
          nextAfterSequence: page.hasMore ? page.nextAfterSequence : null,
        }));

        if (!page.hasMore || page.nextAfterSequence === null || loaded >= cap) return;
        after = page.nextAfterSequence;
      }
    },
    [pageSize, setIfMounted],
  );

  const loadConversationById = useCallback(
    async (id: string) => {
      if (!client || !isReady) return;
      const gen = ++generationRef.current;
      activeCreateRef.current = null;
      pendingRef.current.clear();

      setIfMounted(() => ({ ...INITIAL, isLoadingHistory: true }));

      try {
        const conversation = await client.conversations.get(id);
        if (generationRef.current !== gen || !mountedRef.current) return;

        setIfMounted((prev) => ({ ...prev, conversation }));
        await loadMessagesFrom(client, conversation.id, 0, maxInitialMessages, gen);
      } catch (error) {
        if (generationRef.current !== gen || !mountedRef.current) return;
        setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
      } finally {
        if (generationRef.current === gen) {
          setIfMounted((prev) => ({ ...prev, isLoadingHistory: false }));
        }
      }
    },
    [client, isReady, loadMessagesFrom, maxInitialMessages, setIfMounted],
  );

  const loadInitial = useCallback(async () => {
    if (!client || !isReady) return;
    const gen = ++generationRef.current;
    activeCreateRef.current = null;

    setIfMounted(() => ({ ...INITIAL, isLoadingHistory: true }));

    try {
      let conversation: Conversation | null = null;

      if (conversationId) {
        conversation = await client.conversations.get(conversationId);
      } else if (resumeLatest) {
        const page = await client.conversations.list({ limit: 1 });
        const latest = page.conversations[0];
        if (latest && latest.status !== 'closed') conversation = latest;
      }

      if (generationRef.current !== gen || !mountedRef.current) return;
      setIfMounted((prev) => ({ ...prev, conversation }));

      if (conversation) {
        await loadMessagesFrom(client, conversation.id, 0, maxInitialMessages, gen);
      }
    } catch (error) {
      if (generationRef.current !== gen || !mountedRef.current) return;
      setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
    } finally {
      if (generationRef.current === gen) {
        setIfMounted((prev) => ({ ...prev, isLoadingHistory: false }));
      }
    }
  }, [client, conversationId, isReady, loadMessagesFrom, maxInitialMessages, resumeLatest, setIfMounted]);

  const loadConversations = useCallback(
    async (limit = 20) => {
      if (!client || !isReady) return;
      setConvList((prev) => ({ ...prev, isLoading: true }));
      try {
        const page = await client.conversations.list({ limit });
        if (!mountedRef.current) return;
        setConvList({
          items: page.conversations,
          nextCursor: page.nextCursor,
          isLoading: false,
        });
      } catch (error) {
        if (!mountedRef.current) return;
        setConvList((prev) => ({ ...prev, isLoading: false }));
        setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
      }
    },
    [client, isReady, setIfMounted],
  );

  const loadMoreConversations = useCallback(
    async (limit = 20) => {
      if (!client || !isReady) return;
      const cursor = convListRef.current.nextCursor;
      if (!cursor || convListRef.current.isLoading) return;

      setConvList((prev) => ({ ...prev, isLoading: true }));
      try {
        const page = await client.conversations.list({ limit, cursor });
        if (!mountedRef.current) return;
        setConvList((prev) => ({
          items: mergeConversations(prev.items, page.conversations),
          nextCursor: page.nextCursor,
          isLoading: false,
        }));
      } catch (error) {
        if (!mountedRef.current) return;
        setConvList((prev) => ({ ...prev, isLoading: false }));
        setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
      }
    },
    [client, isReady, setIfMounted],
  );

  useEffect(() => {
    if (!isReady) {
      generationRef.current += 1;
      activeCreateRef.current = null;
      return;
    }
    void loadInitial();
    if (loadConversationList) {
      void loadConversations();
    }
  }, [isReady, loadConversationList, loadConversations, loadInitial]);

  useEffect(() => {
    const mode = modeOf(state.conversation);
    const id = state.conversation?.id;
    if (!client || !isReady || !id || mode !== 'human' || pollIntervalMs <= 0) return;

    const gen = generationRef.current;
    let cancelled = false;

    const poll = async () => {
      try {
        const updated = await client.conversations.get(id);
        if (cancelled || generationRef.current !== gen || !mountedRef.current) return;
        setIfMounted((prev) => (prev.conversation?.id === id ? { ...prev, conversation: updated } : prev));
        await loadMessagesFrom(client, id, stateRef.current.lastSequence, pageSize, gen);
      } catch {
        // Background polling stays silent on transient errors.
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, pollIntervalMs);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [client, isReady, loadMessagesFrom, pageSize, pollIntervalMs, setIfMounted, state.conversation]);

  const ensureConversation = useCallback(
    async (c: OnusSyncClient, gen: number): Promise<Conversation> => {
      if (stateRef.current.conversation) return stateRef.current.conversation;

      if (!activeCreateRef.current) {
        const createPromise = c.conversations.create().then((created) => {
          if (generationRef.current === gen) {
            setIfMounted((prev) => ({ ...prev, conversation: created }));
            setConvList((prev) => ({
              ...prev,
              items: mergeConversations([created], prev.items),
            }));
          }
          return created;
        });

        activeCreateRef.current = createPromise.finally(() => {
          if (activeCreateRef.current === createPromise) activeCreateRef.current = null;
        });
      }

      const conversation = await activeCreateRef.current;
      if (generationRef.current !== gen) {
        throw new OnusSyncError('NOT_INITIALIZED', 'Conversation changed before send completed.');
      }
      return conversation;
    },
    [setIfMounted],
  );

  const deliver = useCallback(
    async (localId: string, pending: Pending): Promise<boolean> => {
      if (!client) return false;
      const gen = generationRef.current;
      const expectsAi = modeOf(stateRef.current.conversation) === 'ai';

      setIfMounted((prev) => ({
        ...prev,
        sendingCount: prev.sendingCount + 1,
        typingCount: prev.typingCount + (expectsAi ? 1 : 0),
        error: null,
        messages: prev.messages.map((m) => (m.localId === localId ? { ...m, status: 'sending', error: undefined } : m)),
      }));

      try {
        const conversation = await ensureConversation(client, gen);
        const result = await client.conversations.sendMessage(conversation.id, pending.content, {
          idempotencyKey: pending.idempotencyKey,
          ...(pending.consent ? { consent: pending.consent } : {}),
        });

        pendingRef.current.delete(localId);
        if (generationRef.current !== gen || !mountedRef.current) return true;

        const returned: Message[] = [result.userMessage];
        if (result.assistantMessage) returned.push(result.assistantMessage);
        const newest = returned.at(-1)?.sequenceNumber ?? 0;

        setIfMounted((prev) => ({
          ...prev,
          messages: upsert(
            prev.messages.filter((m) => m.localId !== localId),
            returned,
          ),
          lastSequence: Math.max(prev.lastSequence, newest),
        }));
        return true;
      } catch (error) {
        const sdkError = toSdkError(error);
        if (generationRef.current !== gen || !mountedRef.current) return false;

        setIfMounted((prev) => ({
          ...prev,
          error: sdkError,
          messages: prev.messages.map((m) => (m.localId === localId ? { ...m, status: 'failed', error: sdkError } : m)),
        }));
        return false;
      } finally {
        if (mountedRef.current) {
          setIfMounted((prev) => ({
            ...prev,
            sendingCount: Math.max(0, prev.sendingCount - 1),
            typingCount: Math.max(0, prev.typingCount - (expectsAi ? 1 : 0)),
          }));
        }
      }
    },
    [client, ensureConversation, setIfMounted],
  );

  const send = useCallback(
    async (text: string, sendOptions?: { consent?: MessageConsent }): Promise<boolean> => {
      if (!client) {
        setIfMounted((prev) => ({ ...prev, error: new OnusSyncError('NOT_INITIALIZED', 'OnusSync is not configured.') }));
        return false;
      }
      if (!text.trim()) {
        setIfMounted((prev) => ({ ...prev, error: new OnusSyncError('VALIDATION_ERROR', 'Message content cannot be empty.') }));
        return false;
      }

      const localId = `local_${++localSeqRef.current}`;
      const pending: Pending = { idempotencyKey: generateUuid(), content: text, consent: sendOptions?.consent };
      pendingRef.current.set(localId, pending);

      const optimistic: ChatMessage = {
        localId,
        role: 'user',
        content: text,
        citations: [],
        createdAt: new Date().toISOString(),
        status: 'sending',
      };

      setIfMounted((prev) => ({ ...prev, messages: [...prev.messages, optimistic] }));
      return deliver(localId, pending);
    },
    [client, deliver, setIfMounted],
  );

  const retry = useCallback(
    async (localId: string): Promise<boolean> => {
      const pending = pendingRef.current.get(localId);
      if (!pending) return false;
      return deliver(localId, pending);
    },
    [deliver],
  );

  const loadMoreHistory = useCallback(async () => {
    const { conversation, nextAfterSequence, isLoadingMore } = stateRef.current;
    if (!client || !conversation || nextAfterSequence === null || isLoadingMore) return;

    const gen = generationRef.current;
    setIfMounted((prev) => ({ ...prev, isLoadingMore: true }));

    try {
      await loadMessagesFrom(client, conversation.id, nextAfterSequence, pageSize, gen);
    } catch (error) {
      if (generationRef.current === gen) {
        setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
      }
    } finally {
      if (generationRef.current === gen) {
        setIfMounted((prev) => ({ ...prev, isLoadingMore: false }));
      }
    }
  }, [client, loadMessagesFrom, pageSize, setIfMounted]);

  const requestHuman = useCallback(
    async (reason?: string): Promise<boolean> => {
      if (!client) return false;
      const gen = generationRef.current;
      try {
        const conversation = await ensureConversation(client, gen);
        const result = await client.conversations.requestHandoff(conversation.id, reason);
        if (generationRef.current !== gen) return true;
        setIfMounted((prev) => ({ ...prev, conversation: result.conversation, error: null }));
        setConvList((prev) => ({
          ...prev,
          items: mergeConversations(prev.items, [result.conversation]),
        }));
        return true;
      } catch (error) {
        setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
        return false;
      }
    },
    [client, ensureConversation, setIfMounted],
  );

  const returnToAi = useCallback(async (): Promise<boolean> => {
    const id = stateRef.current.conversation?.id;
    if (!client || !id) return false;

    const gen = generationRef.current;
    try {
      const conversation = await client.conversations.returnToAi(id);
      if (generationRef.current !== gen) return true;
      setIfMounted((prev) => ({ ...prev, conversation, error: null }));
      setConvList((prev) => ({
        ...prev,
        items: mergeConversations(prev.items, [conversation]),
      }));
      return true;
    } catch (error) {
      setIfMounted((prev) => ({ ...prev, error: toSdkError(error) }));
      return false;
    }
  }, [client, setIfMounted]);

  const startNewConversation = useCallback(() => {
    generationRef.current += 1;
    activeCreateRef.current = null;
    pendingRef.current.clear();
    setIfMounted(() => INITIAL);
  }, [setIfMounted]);

  const clearError = useCallback(() => {
    setIfMounted((prev) => ({ ...prev, error: null }));
  }, [setIfMounted]);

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
      conversations: convList.items,
      isLoadingConversations: convList.isLoading,
      hasMoreConversations: convList.nextCursor !== null,
      error: state.error,
      send,
      retry,
      loadMoreHistory,
      requestHuman,
      returnToAi,
      startNewConversation,
      selectConversation: loadConversationById,
      loadConversations,
      loadMoreConversations,
      reload: loadInitial,
      clearError,
    }),
    [
      clearError,
      convList.isLoading,
      convList.items,
      convList.nextCursor,
      loadConversationById,
      loadConversations,
      loadInitial,
      loadMoreConversations,
      loadMoreHistory,
      requestHuman,
      retry,
      returnToAi,
      send,
      startNewConversation,
      state,
    ],
  );
}
