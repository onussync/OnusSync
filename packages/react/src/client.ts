import {
  parseConversationEnvelope,
  parseConversationPage,
  parseCreatedConversation,
  parseHandoffResult,
  parseMessagePage,
  parseSendMessageResult,
  parseWebAppConfig,
} from './api/schemas.js';
import { resolveConfig, type OnusSyncConfig, type ResolvedConfig } from './config.js';
import { OnusSyncError } from './errors.js';
import { defaultSleep, HttpTransport, isNavigatorOnline, type RequestOptions, type Sleep } from './http.js';
import { generateUuid, WebSessionManager } from './session-manager.js';
import type {
  AssistantProfile,
  Conversation,
  ConversationPage,
  HandoffResult,
  ListConversationsOptions,
  ListMessagesOptions,
  MessagePage,
  OnusSyncState,
  OnusSyncStatus,
  RemoteUiConfig,
  SendMessageOptions,
  SendMessageResult,
} from './types.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface ClientInternals {
  sleep?: Sleep;
  now?: () => number;
}

type Listener = (state: OnusSyncState) => void;

const UNAVAILABLE_CODES = new Set(['APP_DISABLED', 'APP_NOT_FOUND', 'TENANT_SUSPENDED', 'SUBSCRIPTION_INACTIVE', 'ORIGIN_DENIED']);

export class OnusSyncClient {
  readonly conversations: ConversationsApi;

  private readonly config: ResolvedConfig;
  private readonly transport: HttpTransport;
  private readonly session: WebSessionManager;
  private readonly listeners = new Set<Listener>();
  private state: OnusSyncState;
  private initFlight: Promise<OnusSyncState> | null = null;
  private cleanupConnectivity: (() => void) | null = null;

  constructor(config: OnusSyncConfig, internals: ClientInternals = {}) {
    this.config = resolveConfig(config);
    const fetchImpl = this.config.fetch ?? globalThis.fetch?.bind(globalThis);
    if (typeof fetchImpl !== 'function') {
      throw new OnusSyncError('INVALID_CONFIG', 'No fetch implementation is available.');
    }

    const sleep = internals.sleep ?? defaultSleep;
    const now = internals.now ?? Date.now;

    this.transport = new HttpTransport(this.config, fetchImpl, sleep);

    this.state = {
      status: isNavigatorOnline() ? 'uninitialized' : 'offline',
      hasSession: false,
      sessionId: null,
      isOnline: isNavigatorOnline(),
      assistant: null,
      uiConfig: null,
      error: null,
    };

    this.session = new WebSessionManager(
      this.config,
      this.transport,
      {
        sessionStarted: ({ sessionId, assistant, ui }) => {
          this.update({
            hasSession: true,
            sessionId,
            assistant,
            uiConfig: ui,
          });
          this.notify(() => this.config.callbacks.onSessionStarted?.({ sessionId }));
        },
        sessionRefreshed: ({ sessionId }) => {
          this.update({ hasSession: true, sessionId });
          this.notify(() => this.config.callbacks.onSessionRefreshed?.({ sessionId }));
        },
        sessionExpired: (error) => {
          this.update({
            status: 'expired',
            hasSession: false,
            sessionId: null,
            error,
          });
          this.notify(() => this.config.callbacks.onSessionExpired?.(error));
        },
        sessionEnded: ({ sessionId }) => {
          this.update({
            status: 'uninitialized',
            hasSession: false,
            sessionId: null,
          });
          this.notify(() => this.config.callbacks.onSessionEnded?.({ sessionId }));
        },
      },
      now,
    );

    this.conversations = new ConversationsApi(
      this.config,
      this.session,
      (options) => this.authorizedRequest(options),
    );

    this.attachConnectivityListeners();
  }

  getState(): OnusSyncState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async initialize(): Promise<OnusSyncState> {
    if (this.initFlight) return this.initFlight;

    this.initFlight = this.runInitialize().finally(() => {
      this.initFlight = null;
    });

    return this.initFlight;
  }

  async refreshUiConfig(): Promise<RemoteUiConfig | null> {
    try {
      const appConfig = await this.transport.request({
        method: 'GET',
        path: '/config',
        query: { publicAppId: this.config.publicAppId },
        retry: 'safe',
        parse: parseWebAppConfig,
      });
      this.update({
        assistant: appConfig.assistant,
        uiConfig: appConfig.ui,
      });
      return appConfig.ui;
    } catch (error) {
      const sdkError = this.toSdkError(error);
      this.notify(() => this.config.callbacks.onError?.(sdkError));
      throw sdkError;
    }
  }

  async logout(): Promise<void> {
    await this.session.logout();
  }

  destroy(): void {
    this.cleanupConnectivity?.();
    this.cleanupConnectivity = null;
    this.listeners.clear();
  }

  private async runInitialize(): Promise<OnusSyncState> {
    this.update({ status: 'initializing', error: null });

    try {
      await this.session.load();
      const hadSession = this.session.hasSession;
      await this.session.startSession();

      // If we resumed an existing stored session, also fetch latest config if not yet loaded.
      if (hadSession && (!this.state.uiConfig || !this.state.assistant)) {
        try {
          await this.refreshUiConfig();
        } catch {
          // Non-fatal if config refresh fails while a valid session exists.
        }
      }

      this.update({
        status: 'ready',
        hasSession: this.session.hasSession,
        sessionId: this.session.sessionId,
        isOnline: isNavigatorOnline(),
        error: null,
      });
      return this.state;
    } catch (error) {
      const sdkError = this.toSdkError(error);
      const nextStatus = this.statusForError(sdkError);
      this.update({
        status: nextStatus,
        hasSession: this.session.hasSession,
        sessionId: this.session.sessionId,
        isOnline: sdkError.code === 'OFFLINE' ? false : isNavigatorOnline(),
        error: sdkError,
      });
      this.notify(() => this.config.callbacks.onError?.(sdkError));
      throw sdkError;
    }
  }

  private async authorizedRequest<T>(options: Omit<RequestOptions<T>, 'accessToken'>): Promise<T> {
    let token: string;
    try {
      token = await this.session.getAccessToken();
    } catch (error) {
      const sdkError = this.toSdkError(error);
      this.handleTransportError(sdkError);
      throw sdkError;
    }

    try {
      const result = await this.transport.request({ ...options, accessToken: token });
      if (this.state.status === 'offline' || this.state.status === 'expired') {
        this.update({ status: 'ready', isOnline: true, error: null });
      }
      return result;
    } catch (error) {
      const sdkError = this.toSdkError(error);

      if (sdkError.code === 'SESSION_EXPIRED') {
        try {
          const freshToken = await this.session.getAccessToken(token);
          const retried = await this.transport.request({ ...options, accessToken: freshToken });
          this.update({ status: 'ready', isOnline: true, error: null });
          return retried;
        } catch (retryError) {
          const retrySdkError = this.toSdkError(retryError);
          this.handleTransportError(retrySdkError);
          throw retrySdkError;
        }
      }

      this.handleTransportError(sdkError);
      throw sdkError;
    }
  }

  private handleTransportError(error: OnusSyncError): void {
    if (error.code === 'OFFLINE') {
      this.update({ status: 'offline', isOnline: false, error });
    } else if (UNAVAILABLE_CODES.has(error.code)) {
      this.update({ status: 'unavailable', error });
    } else if (error.code === 'SESSION_EXPIRED') {
      this.update({ status: 'expired', hasSession: false, sessionId: null, error });
    }
    this.notify(() => this.config.callbacks.onError?.(error));
  }

  private statusForError(error: OnusSyncError): OnusSyncStatus {
    if (error.code === 'OFFLINE') return 'offline';
    if (error.code === 'SESSION_EXPIRED') return 'expired';
    if (UNAVAILABLE_CODES.has(error.code)) return 'unavailable';
    return 'error';
  }

  private toSdkError(error: unknown): OnusSyncError {
    return error instanceof OnusSyncError
      ? error
      : new OnusSyncError('UNKNOWN', 'Unexpected SDK error.', { cause: error });
  }

  private attachConnectivityListeners(): void {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const handleOffline = () => {
      this.update({
        isOnline: false,
        ...(this.state.status === 'ready' || this.state.status === 'uninitialized'
          ? { status: 'offline' as const }
          : {}),
      });
    };

    const handleOnline = () => {
      this.update({
        isOnline: true,
        ...(this.state.status === 'offline'
          ? { status: this.state.hasSession ? ('ready' as const) : ('uninitialized' as const), error: null }
          : {}),
      });
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    this.cleanupConnectivity = () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }

  private update(patch: Partial<OnusSyncState>): void {
    const next: OnusSyncState = { ...this.state, ...patch };
    const changed =
      next.status !== this.state.status ||
      next.hasSession !== this.state.hasSession ||
      next.sessionId !== this.state.sessionId ||
      next.isOnline !== this.state.isOnline ||
      next.assistant !== this.state.assistant ||
      next.uiConfig !== this.state.uiConfig ||
      next.error !== this.state.error;

    if (!changed) return;
    this.state = next;

    for (const listener of this.listeners) {
      this.notify(() => listener(this.state));
    }
    this.notify(() => this.config.callbacks.onStateChange?.(this.state));
  }

  private notify(fn: () => void): void {
    try {
      fn();
    } catch {
      // Host listeners/callbacks must never break SDK state updates.
    }
  }
}

export class ConversationsApi {
  constructor(
    private readonly config: ResolvedConfig,
    private readonly session: WebSessionManager,
    private readonly authorized: <T>(options: Omit<RequestOptions<T>, 'accessToken'>) => Promise<T>,
  ) {}

  async create(): Promise<Conversation> {
    const idempotencyKey = await this.session.pendingConversationCreateKey();
    const result = await this.authorized({
      method: 'POST',
      path: '/conversations',
      body: {},
      headers: { 'Idempotency-Key': idempotencyKey },
      retry: 'safe',
      parse: parseCreatedConversation,
    });
    await this.session.clearPendingConversationCreateKey();
    return result.conversation;
  }

  async list(options: ListConversationsOptions = {}): Promise<ConversationPage> {
    const limit = boundedInt(options.limit, 'limit', 20, 1, 50);
    if (options.cursor !== undefined && !CURSOR_PATTERN.test(options.cursor)) {
      throw new OnusSyncError('VALIDATION_ERROR', 'cursor is not valid.');
    }

    return this.authorized({
      method: 'GET',
      path: '/conversations',
      query: {
        limit,
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      },
      retry: 'safe',
      parse: parseConversationPage,
    });
  }

  async get(conversationId: string): Promise<Conversation> {
    assertUuid(conversationId, 'conversationId');
    return this.authorized({
      method: 'GET',
      path: `/conversations/${conversationId}`,
      retry: 'safe',
      parse: parseConversationEnvelope,
    });
  }

  async listMessages(conversationId: string, options: ListMessagesOptions = {}): Promise<MessagePage> {
    assertUuid(conversationId, 'conversationId');
    const afterSequence = boundedInt(options.afterSequence, 'afterSequence', 0, 0, 2_000_000_000);
    const limit = boundedInt(options.limit, 'limit', 50, 1, 100);

    return this.authorized({
      method: 'GET',
      path: `/conversations/${conversationId}/messages`,
      query: { afterSequence, limit },
      retry: 'safe',
      parse: parseMessagePage,
    });
  }

  async sendMessage(
    conversationId: string,
    content: string,
    options: SendMessageOptions = {},
  ): Promise<SendMessageResult> {
    assertUuid(conversationId, 'conversationId');

    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new OnusSyncError('VALIDATION_ERROR', 'Message content cannot be empty.');
    }

    const idempotencyKey = options.idempotencyKey ?? generateUuid();
    if (!IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
      throw new OnusSyncError('VALIDATION_ERROR', 'idempotencyKey is not valid.');
    }

    return this.authorized({
      method: 'POST',
      path: `/conversations/${conversationId}/messages`,
      body: {
        content,
        ...(options.consent !== undefined ? { consent: options.consent } : {}),
      },
      headers: { 'Idempotency-Key': idempotencyKey },
      timeoutMs: this.config.sendTimeoutMs,
      retry: 'safe',
      parse: (raw) => parseSendMessageResult(raw, idempotencyKey),
    });
  }

  async requestHandoff(conversationId: string, reason?: string): Promise<HandoffResult> {
    assertUuid(conversationId, 'conversationId');
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length === 0 || reason.trim().length > 500)) {
      throw new OnusSyncError('VALIDATION_ERROR', 'reason must be between 1 and 500 characters.');
    }

    return this.authorized({
      method: 'POST',
      path: `/conversations/${conversationId}/handoff`,
      body: reason !== undefined ? { reason: reason.trim() } : {},
      retry: 'safe',
      parse: parseHandoffResult,
    });
  }

  async returnToAi(conversationId: string): Promise<Conversation> {
    assertUuid(conversationId, 'conversationId');
    return this.authorized({
      method: 'POST',
      path: `/conversations/${conversationId}/handoff/return-to-ai`,
      body: {},
      retry: 'safe',
      parse: parseConversationEnvelope,
    });
  }
}

function assertUuid(value: string, name: string): void {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new OnusSyncError('VALIDATION_ERROR', `${name} must be a valid UUID.`);
  }
}

function boundedInt(value: number | undefined, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new OnusSyncError('VALIDATION_ERROR', `${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export type { AssistantProfile };
