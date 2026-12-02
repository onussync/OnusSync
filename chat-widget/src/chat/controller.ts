import { isServiceBlockedError, isSessionError, WidgetApiError, type WidgetApi } from '../api/client.ts';
import type {
  AssistantProfile,
  BusinessHoursInfo,
  ConsentInput,
  ConsentScope,
  ConversationStatus,
  VisitorAction,
  VisitorMessage,
} from '../api/types.ts';
import { CONSENT_TEXT, consentScopeFor, describeError, type FriendlyError } from './copy.ts';
import type { StoredSession } from './storage.ts';

export interface ChatMessage extends VisitorMessage {
  actions: VisitorAction[];
  /** Optimistic local copy of a message that is being sent or failed to send. */
  local?: 'sending' | 'failed';
}

export interface PendingConsent {
  scope: ConsentScope;
  text: string;
  content: string;
}

export interface ChatState {
  status: 'idle' | 'starting' | 'ready' | 'failed';
  assistant: AssistantProfile | null;
  businessHours: BusinessHoursInfo | null;
  template: 'system' | 'professional-dark' | 'professional-light' | 'minimal';
  /** Null until the first message creates a conversation. */
  conversationStatus: ConversationStatus | null;
  messages: ChatMessage[];
  sending: boolean;
  requestingHandoff: boolean;
  returningToAi: boolean;
  pendingConsent: PendingConsent | null;
  awaitingBookingDecision: boolean;
  error: (FriendlyError & { operation: 'start' | 'send' | 'handoff' | 'return-to-ai' }) | null;
  notice: string | null;
  unreadCount: number;
}

export interface ChatControllerDeps {
  installationId: string;
  api: WidgetApi;
  storage: {
    load(now: number): StoredSession | null;
    save(session: StoredSession): void;
    clear(): void;
  };
  now?: () => number;
  randomId?: () => string;
  setInterval?: (callback: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  isPageVisible?: () => boolean;
  handoffPollMs?: number;
  bookingPollMs?: number;
}

interface Outgoing {
  content: string;
  idempotencyKey: string;
  consent?: ConsentInput;
}

const RENEWAL_MARGIN_MS = 15_000;
const MAX_HISTORY_PAGES = 10;
const SESSION_RENEWED_NOTICE = 'Your previous chat session expired, so a new conversation has started.';
const SESSION_ENDED_NOTICE = 'Your chat session expired. Send a message to start a new conversation.';
const HANDOFF_STATUSES: readonly ConversationStatus[] = ['pending_human', 'human_active'];

/**
 * UUID v4 for Idempotency-Keys. `crypto.randomUUID` exists only in secure contexts (HTTPS or
 * localhost); customer pages served over plain HTTP still have `crypto.getRandomValues`.
 */
export function randomUuid(
  cryptoImpl: Pick<Crypto, 'getRandomValues'> & { randomUUID?: () => string } = globalThis.crypto,
): string {
  if (typeof cryptoImpl.randomUUID === 'function') return cryptoImpl.randomUUID();
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const isHandoffStatus = (status: ConversationStatus | null): boolean =>
  status !== null && HANDOFF_STATUSES.includes(status);

/**
 * Framework-independent chat logic. React renders `getState()` through `subscribe()`; tests
 * drive the same object with a fake API and fake timers.
 */
export class ChatController {
  private state: ChatState = {
    status: 'idle',
    assistant: null,
    businessHours: null,
    template: 'system',
    conversationStatus: null,
    messages: [],
    sending: false,
    requestingHandoff: false,
    returningToAi: false,
    pendingConsent: null,
    awaitingBookingDecision: false,
    error: null,
    notice: null,
    unreadCount: 0,
  };

  private readonly listeners = new Set<() => void>();
  private readonly deps: Required<Omit<ChatControllerDeps, 'installationId'>> & { installationId: string };
  private session: StoredSession | null = null;
  private failedSend: Outgoing | null = null;
  private pollHandle: unknown = null;
  private pollIntervalMs = 0;
  private pollInFlight = false;
  /** Set when the business cannot serve chat; polling stays off until the next start(). */
  private serviceBlocked = false;
  private open = false;
  private disposed = false;
  private starting: Promise<void> | null = null;
  private conversationEpoch = 0;

  constructor(deps: ChatControllerDeps) {
    this.deps = {
      now: () => Date.now(),
      randomId: () => randomUuid(),
      setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
      clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>),
      isPageVisible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
      handoffPollMs: 4000,
      bookingPollMs: 10_000,
      ...deps,
    };
  }

  // ------------------------------------------------------------------------------------------
  // Store interface
  // ------------------------------------------------------------------------------------------

  getState = (): ChatState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<ChatState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  // ------------------------------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------------------------------

  /** Restore a session left by an earlier page in this tab, without creating a new one. */
  resumeIfStored(): void {
    if (this.deps.storage.load(this.deps.now())) void this.start();
  }

  setOpen(open: boolean): void {
    this.open = open;
    if (open) {
      this.update({ unreadCount: 0 });
      if (this.state.status === 'idle') void this.start();
    }
  }

  dispose(): void {
    this.stopPolling();
    this.disposed = true;
    this.listeners.clear();
  }

  /** Bootstrap a visitor session (or restore the stored one) and load any existing history. */
  start(): Promise<void> {
    this.starting ??= this.runStart().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async runStart(): Promise<void> {
    this.serviceBlocked = false;
    const noticeBefore = this.state.notice;
    this.update({ status: 'starting', error: null });

    try {
      const stored = this.deps.storage.load(this.deps.now());

      if (stored) {
        this.session = stored;
        this.update({ assistant: stored.assistant, businessHours: stored.businessHours ?? null, template: stored.template ?? 'system' });
        if (stored.conversationId) await this.restoreConversation(stored.conversationId);
      } else {
        await this.ensureSession();
      }

      this.update({
        status: 'ready',
        ...(noticeBefore !== null && this.state.notice === noticeBefore ? { notice: null } : {}),
      });
    } catch (error) {
      this.update({ status: 'failed', error: { ...this.friendly(error), operation: 'start' } });
    }
  }

  private async restoreConversation(conversationId: string): Promise<void> {
    const epoch = this.conversationEpoch;
    try {
      await this.withSession(async (token) => {
        if (epoch !== this.conversationEpoch) return;
        const conversation = await this.deps.api.getConversation(token, conversationId);
        if (epoch !== this.conversationEpoch) return;
        const messages: VisitorMessage[] = [];
        let after = 0;
        for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
          const result = await this.deps.api.listMessages(token, conversationId, after);
          if (epoch !== this.conversationEpoch) return;
          messages.push(...result.messages);
          after = messages.at(-1)?.sequenceNumber ?? after;
          if (!result.hasMore) break;
        }
        this.update({ conversationStatus: conversation.status });
        this.mergeMessages(messages);
      });
    } catch (error) {
      if (epoch !== this.conversationEpoch) return;
      // The stored conversation is gone (deleted, or never ours): continue with a fresh one.
      if (error instanceof WidgetApiError && error.status === 404) {
        this.setConversation(null);
        return;
      }
      throw error;
    }
    if (epoch === this.conversationEpoch) this.updatePolling();
  }

  // ------------------------------------------------------------------------------------------
  // Session and conversation
  // ------------------------------------------------------------------------------------------

  private async ensureSession(): Promise<string> {
    const now = this.deps.now();

    if (this.session && Date.parse(this.session.expiresAt) - RENEWAL_MARGIN_MS > now) {
      return this.session.token;
    }

    if (this.session) this.resetSession(SESSION_RENEWED_NOTICE);

    const created = await this.deps.api.createSession(this.deps.installationId);
    this.session = {
      token: created.token,
      expiresAt: created.expiresAt,
      conversationId: null,
      assistant: created.assistant,
      businessHours: created.businessHours ?? null,
      template: created.template ?? 'system',
    };
    this.deps.storage.save(this.session);
    this.update({ assistant: created.assistant, businessHours: created.businessHours ?? null, template: created.template ?? 'system' });
    return created.token;
  }

  /**
   * Run an API operation with a valid token. If the server says the session is gone (expired,
   * revoked, installation disabled), start a new session once and repeat the operation. The new
   * session cannot see the old conversation, so the visitor is told a new one has started.
   */
  private async withSession<T>(operation: (token: string) => Promise<T>): Promise<T> {
    const token = await this.ensureSession();
    try {
      return await operation(token);
    } catch (error) {
      if (!isSessionError(error)) throw error;
      this.resetSession(SESSION_RENEWED_NOTICE);
      return operation(await this.ensureSession());
    }
  }

  private resetSession(notice: string): void {
    this.session = null;
    this.deps.storage.clear();
    this.stopPolling();
    this.update({
      // Keep only the optimistic copy of a message that is still being sent.
      messages: this.state.messages.filter((message) => message.local === 'sending'),
      conversationStatus: null,
      awaitingBookingDecision: false,
      pendingConsent: null,
      notice,
    });
  }

  private async ensureConversation(token: string, expectedEpoch = this.conversationEpoch): Promise<string | null> {
    if (expectedEpoch !== this.conversationEpoch) return null;
    if (this.session?.conversationId) return this.session.conversationId;
    const conversation = await this.deps.api.createConversation(token);
    if (expectedEpoch !== this.conversationEpoch) return null;
    this.setConversation(conversation.id);
    this.update({ conversationStatus: conversation.status });
    return conversation.id;
  }

  private setConversation(conversationId: string | null): void {
    if (!this.session) return;
    this.session = { ...this.session, conversationId };
    this.deps.storage.save(this.session);
  }

  /** After a conversation is closed by staff, the next message starts a new one. */
  startNewConversation(): void {
    this.conversationEpoch += 1;
    this.failedSend = null;
    this.setConversation(null);
    this.stopPolling();
    this.update({
      conversationStatus: null,
      messages: [],
      sending: false,
      requestingHandoff: false,
      returningToAi: false,
      pendingConsent: null,
      awaitingBookingDecision: false,
      error: null,
      notice: null,
    });
  }

  // ------------------------------------------------------------------------------------------
  // Sending
  // ------------------------------------------------------------------------------------------

  async send(rawContent: string): Promise<void> {
    const content = rawContent.trim();
    if (!content || this.state.sending) return;
    this.update({ pendingConsent: null });
    await this.deliver({ content, idempotencyKey: this.deps.randomId() });
  }

  /** Repeat the failed operation. A failed send reuses its Idempotency-Key, so it is never stored twice. */
  async retry(): Promise<void> {
    const operation = this.state.error?.operation;
    if (operation === 'start') return this.start();
    if (operation === 'handoff') return this.requestHandoff();
    if (operation === 'return-to-ai') return this.continueWithAi();
    if (operation === 'send' && this.failedSend && !this.state.sending) return this.deliver(this.failedSend);
  }

  acceptConsent(): Promise<void> {
    const pending = this.state.pendingConsent;
    if (!pending || this.state.sending) return Promise.resolve();
    this.update({ pendingConsent: null });
    return this.deliver({
      content: pending.content,
      idempotencyKey: this.deps.randomId(),
      consent: { granted: true, consentText: pending.text, scope: [pending.scope] },
    });
  }

  declineConsent(): void {
    this.update({ pendingConsent: null });
  }

  private async deliver(outgoing: Outgoing, statusRefreshed = false): Promise<void> {
    const epoch = this.conversationEpoch;
    const localId = `local-${outgoing.idempotencyKey}`;
    const noticeBefore = this.state.notice;
    this.failedSend = null;
    this.update({
      sending: true,
      error: null,
      messages: this.withLocal(localId, outgoing.content, 'sending'),
    });

    try {
      await this.withSession(async (token) => {
        const conversationId = await this.ensureConversation(token, epoch);
        if (!conversationId || epoch !== this.conversationEpoch) return;

        if (isHandoffStatus(this.state.conversationStatus)) {
          const message = await this.deps.api.sendHandoffMessage(token, conversationId, outgoing.content, outgoing.idempotencyKey);
          if (epoch !== this.conversationEpoch) return;
          this.removeLocal(localId);
          this.mergeMessages([message]);
          return;
        }

        const turn = await this.deps.api.sendTurn(
          token,
          conversationId,
          outgoing.consent ? { content: outgoing.content, consent: outgoing.consent } : { content: outgoing.content },
          outgoing.idempotencyKey,
        );
        if (epoch !== this.conversationEpoch) return;
        this.removeLocal(localId);
        this.mergeMessages([turn.userMessage, { ...turn.assistantMessage, actions: turn.actions }]);
        this.applyActions(turn.actions, outgoing.content);
      });
      if (epoch !== this.conversationEpoch) return;
      this.update({
        sending: false,
        ...(noticeBefore !== null && this.state.notice === noticeBefore ? { notice: null } : {}),
      });
    } catch (error) {
      if (epoch !== this.conversationEpoch) return;
      const conflict =
        error instanceof WidgetApiError && error.status === 409 &&
        (error.code === 'CONVERSATION_NOT_ACTIVE' || error.code === 'CONVERSATION_NOT_IN_HANDOFF');

      // The conversation changed mode (a staff member took over or handed back): refresh the
      // status once and resend through the right endpoint with the same Idempotency-Key.
      if (conflict && !statusRefreshed && (await this.refreshStatus(epoch)) && this.state.conversationStatus !== 'closed') {
        if (epoch !== this.conversationEpoch) return;
        this.removeLocal(localId);
        return this.deliver(outgoing, true);
      }
      if (epoch !== this.conversationEpoch) return;

      const closed = this.state.conversationStatus === 'closed';
      this.failedSend = closed ? null : outgoing;
      this.update({
        sending: false,
        messages: this.withLocal(localId, outgoing.content, 'failed'),
        error: closed
          ? { message: 'This conversation has ended. Start a new conversation to continue.', retryable: false, operation: 'send' }
          : { ...this.friendly(error), operation: 'send' },
      });
    } finally {
      if (epoch === this.conversationEpoch) this.updatePolling();
    }
  }

  private applyActions(actions: VisitorAction[], content: string): void {
    for (const action of actions) {
      const scope = consentScopeFor(action);
      if (scope) {
        this.update({ pendingConsent: { scope, text: CONSENT_TEXT[scope], content } });
      }
      if (
        action.toolName === 'request_appointment_booking' &&
        (action.status === 'executed' || action.status === 'replayed') &&
        action.bookingStatus === 'pending_approval'
      ) {
        this.update({ awaitingBookingDecision: true });
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // Human handoff and polling
  // ------------------------------------------------------------------------------------------

  async requestHandoff(): Promise<void> {
    if (this.state.requestingHandoff) return;
    const epoch = this.conversationEpoch;
    const noticeBefore = this.state.notice;
    this.update({ requestingHandoff: true, error: null });

    try {
      await this.withSession(async (token) => {
        const conversationId = await this.ensureConversation(token, epoch);
        if (!conversationId || epoch !== this.conversationEpoch) return;
        const conversation = await this.deps.api.requestHandoff(token, conversationId);
        if (epoch !== this.conversationEpoch) return;
        this.update({ conversationStatus: conversation.status });
      });
      if (epoch !== this.conversationEpoch) return;
      this.update({
        requestingHandoff: false,
        ...(noticeBefore !== null && this.state.notice === noticeBefore ? { notice: null } : {}),
      });
    } catch (error) {
      if (epoch !== this.conversationEpoch) return;
      this.update({ requestingHandoff: false, error: { ...this.friendly(error), operation: 'handoff' } });
    } finally {
      if (epoch === this.conversationEpoch) this.updatePolling();
    }
  }

  /** Let a visitor return to AI while the requested human handoff is still pending. */
  async continueWithAi(): Promise<void> {
    if (this.state.returningToAi || this.state.conversationStatus !== 'pending_human') return;
    const epoch = this.conversationEpoch;
    this.update({ returningToAi: true, error: null });

    try {
      await this.withSession(async (token) => {
        if (epoch !== this.conversationEpoch) return;
        const conversationId = this.session?.conversationId;
        if (!conversationId) throw new Error('The pending conversation is unavailable.');
        const conversation = await this.deps.api.returnToAi(token, conversationId);
        if (epoch !== this.conversationEpoch) return;
        this.update({
          conversationStatus: conversation.status,
          notice: 'You are back with the AI assistant. Your next message will receive an AI reply.',
        });
      });
    } catch (error) {
      if (epoch !== this.conversationEpoch) return;
      if (error instanceof WidgetApiError && error.status === 409 && error.code === 'HANDOFF_ALREADY_ACCEPTED') {
        await this.refreshStatus(epoch);
      } else {
        this.update({ error: { ...this.friendly(error), operation: 'return-to-ai' } });
      }
    } finally {
      if (epoch === this.conversationEpoch) {
        this.update({ returningToAi: false });
        this.updatePolling();
      }
    }
  }

  /** Refresh the conversation status; returns true when it changed. */
  private async refreshStatus(expectedEpoch = this.conversationEpoch): Promise<boolean> {
    const conversationId = this.session?.conversationId;
    if (!this.session || !conversationId || expectedEpoch !== this.conversationEpoch) return false;
    try {
      const conversation = await this.deps.api.getConversation(this.session.token, conversationId);
      if (expectedEpoch !== this.conversationEpoch) return false;
      const changed = conversation.status !== this.state.conversationStatus;
      this.update({ conversationStatus: conversation.status });
      return changed;
    } catch {
      return false;
    }
  }

  private updatePolling(): void {
    const handoff = isHandoffStatus(this.state.conversationStatus);
    const shouldPoll = Boolean(this.session?.conversationId) && (handoff || this.state.awaitingBookingDecision);
    const interval = handoff ? this.deps.handoffPollMs : this.deps.bookingPollMs;

    if (!shouldPoll || this.disposed || this.serviceBlocked) {
      this.stopPolling();
      return;
    }
    if (this.pollHandle !== null && this.pollIntervalMs === interval) return;

    this.stopPolling();
    this.pollIntervalMs = interval;
    this.pollHandle = this.deps.setInterval(() => void this.poll(), interval);
  }

  private stopPolling(): void {
    if (this.pollHandle !== null) this.deps.clearInterval(this.pollHandle);
    this.pollHandle = null;
    this.pollIntervalMs = 0;
  }

  /** One polling tick: new messages after the last known sequence, and the current status. */
  async poll(): Promise<void> {
    const epoch = this.conversationEpoch;
    const session = this.session;
    const conversationId = session?.conversationId;
    if (this.pollInFlight || this.disposed || !session || !conversationId || !this.deps.isPageVisible()) return;

    // Polling never creates a session; an expired one stops polling until the visitor writes.
    if (Date.parse(session.expiresAt) <= this.deps.now()) {
      this.resetSession(SESSION_ENDED_NOTICE);
      return;
    }

    this.pollInFlight = true;
    try {
      const conversation = await this.deps.api.getConversation(session.token, conversationId);
      if (epoch !== this.conversationEpoch) return;
      const page = await this.deps.api.listMessages(session.token, conversationId, this.lastSequence());
      if (epoch !== this.conversationEpoch) return;
      const known = new Set(this.state.messages.map((message) => message.id));
      const fresh = page.messages.filter((message) => !known.has(message.id));
      this.mergeMessages(fresh);

      const replies = fresh.filter((message) => message.role !== 'user').length;
      this.update({
        conversationStatus: conversation.status,
        unreadCount: this.open ? 0 : this.state.unreadCount + replies,
        // The approval outcome arrives as a new assistant message.
        awaitingBookingDecision: this.state.awaitingBookingDecision && !fresh.some((message) => message.role === 'assistant'),
      });
    } catch (error) {
      if (epoch !== this.conversationEpoch) return;
      if (isSessionError(error)) {
        this.resetSession(SESSION_ENDED_NOTICE);
      } else if (isServiceBlockedError(error)) {
        // Suspended tenant or inactive subscription: stop polling instead of retrying every
        // tick, and tell the visitor once.
        this.serviceBlocked = true;
        this.update({ error: { ...this.friendly(error), operation: 'send' } });
      }
      // Other polling failures are transient: the next tick tries again.
    } finally {
      this.pollInFlight = false;
      if (epoch === this.conversationEpoch) this.updatePolling();
    }
  }

  // ------------------------------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------------------------------

  private lastSequence(): number {
    return this.state.messages.reduce((max, message) => (message.local ? max : Math.max(max, message.sequenceNumber)), 0);
  }

  private mergeMessages(incoming: Array<VisitorMessage & { actions?: VisitorAction[] }>): void {
    const byId = new Map(this.state.messages.map((message) => [message.id, message]));
    for (const message of incoming) {
      byId.set(message.id, { ...message, actions: message.actions ?? byId.get(message.id)?.actions ?? [] });
    }
    const merged = [...byId.values()].sort((a, b) => {
      if (a.local !== b.local) return a.local ? 1 : -1;
      return a.sequenceNumber - b.sequenceNumber;
    });
    this.update({ messages: merged });
  }

  private withLocal(localId: string, content: string, local: 'sending' | 'failed'): ChatMessage[] {
    const others = this.state.messages.filter((message) => message.id !== localId);
    return [
      ...others,
      { id: localId, sequenceNumber: Number.MAX_SAFE_INTEGER, role: 'user', content, citations: [], createdAt: '', actions: [], local },
    ];
  }

  private removeLocal(localId: string): void {
    this.update({ messages: this.state.messages.filter((message) => message.id !== localId) });
  }

  private friendly(error: unknown): FriendlyError {
    return error instanceof WidgetApiError
      ? describeError(error)
      : { message: 'Something went wrong. Please try again.', retryable: true };
  }
}
