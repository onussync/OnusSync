import { resolveConfig, type OnusSyncConfig, type ResolvedConfig } from './config';
import { OnusSyncError, SERVICE_UNAVAILABLE_CODES } from './errors';
import { defaultSleep, HttpTransport, type RequestOptions, type Sleep } from './http';
import {
  parseConversationEnvelope,
  parseConversationPage,
  parseHandoff,
  parseIdentityStatus,
  parseLinkResult,
  parseLogoutAll,
  parseMessagePage,
  parseNonce,
  parseRemoteUiConfig,
  parseSendResult,
  parseSessionList,
  parseUnlinkResult,
} from './api/schemas';
import { PushApi } from './push/push-api';
import { SessionManager } from './session-manager';
import type { DeviceSecurity } from './security/device-security';
import { createNativeDeviceSecurity } from './security/native-device-security';
import type {
  Conversation,
  ConversationPage,
  DeviceSessionInfo,
  HandoffResult,
  IdentityAssertionProvider,
  IdentityLinkResult,
  ListConversationsOptions,
  ListMessagesOptions,
  MessagePage,
  OnusSyncCallbacks,
  OnusSyncState,
  RemoteUiConfig,
  SendMessageOptions,
  SendMessageResult,
  SessionEndReason,
} from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_MESSAGE_LENGTH = 4000;
const MAX_HANDOFF_REASON_LENGTH = 500;

export interface ClientInternals {
  /** Test seams. */
  sleep?: Sleep;
  now?: () => number;
}

export interface LogoutOptions {
  /**
   * Unlink the verified customer from this device first (default true). Without it the device
   * would stay linked to the customer after the session ends. Only disable if the app unlinks
   * through `identity.unlink()` itself.
   */
  unlinkIdentity?: boolean;
  /** Clear local session state even if the server could not be reached. Default false. */
  force?: boolean;
}

function assertUuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new OnusSyncError('VALIDATION_ERROR', `${name} must be a conversation ID returned by the SDK.`);
  }
  return value;
}

/** The OnusSync client: one instance per app. Safe to share; all operations are concurrency-safe. */
export class OnusSyncClient {
  readonly conversations: ConversationsApi;
  readonly identity: IdentityApi;
  /** Android push notifications (Mobile 11). */
  readonly push: PushApi;

  private readonly config: ResolvedConfig;
  private readonly internals: ClientInternals;
  private transport: HttpTransport | null = null;
  private manager: SessionManager | null = null;
  private initializing: Promise<OnusSyncState> | null = null;
  private uiConfigFlight: Promise<RemoteUiConfig | null> | null = null;
  private readonly listeners = new Set<() => void>();
  private state: OnusSyncState = {
    status: 'uninitialized',
    deviceRegistered: false,
    hasSession: false,
    identified: null,
    uiConfig: null,
    error: null,
  };

  constructor(config: OnusSyncConfig, internals: ClientInternals = {}) {
    this.config = resolveConfig(config);
    this.internals = internals;
    this.conversations = new ConversationsApi(this);
    this.identity = new IdentityApi(this);
    this.push = new PushApi(this, this.config.pushMessaging, this.config.deepLinkScheme);
  }

  // ---- State -----------------------------------------------------------------------------------

  getState(): OnusSyncState {
    return this.state;
  }

  /** Subscribe to state changes. Returns an unsubscribe function. Compatible with `useSyncExternalStore`. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** @internal */
  setState(patch: Partial<OnusSyncState>): void {
    const next = { ...this.state, ...patch };
    const changed = (Object.keys(next) as Array<keyof OnusSyncState>).some((key) => next[key] !== this.state[key]);

    if (!changed) return;

    this.state = next;
    this.callback((cb) => cb.onStateChange?.(next));
    for (const listener of [...this.listeners]) listener();
  }

  /** @internal Invoke a host callback; a throwing callback never breaks the SDK. */
  callback(invoke: (callbacks: OnusSyncCallbacks) => void): void {
    try {
      invoke(this.config.callbacks);
    } catch {
      // ignored by design
    }
  }

  // ---- Lifecycle -------------------------------------------------------------------------------

  /**
   * Prepare the SDK: load stored identity, register this installation if needed (Play Integrity
   * when required), and make sure a session exists. Safe to call repeatedly and concurrently.
   * Throws an `OnusSyncError` and leaves the client in `error`, `unavailable`, or `revoked`.
   */
  initialize(): Promise<OnusSyncState> {
    if (this.state.status === 'ready') return Promise.resolve(this.state);

    this.initializing ??= this.runInitialize().finally(() => {
      this.initializing = null;
    });
    return this.initializing;
  }

  private async runInitialize(): Promise<OnusSyncState> {
    this.setState({ status: 'initializing', error: null });

    try {
      const manager = this.getManager();
      await manager.load();
      await manager.getAccessToken();
      this.sync({ status: 'ready', error: null });
    } catch (error) {
      throw this.fail(error, true);
    }

    // Best effort: lets the UI show "signed in" and remote UI config immediately. Failure here is not an init failure.
    await Promise.all([
      this.identity.getStatus().catch(() => undefined),
      this.refreshUiConfig().catch(() => null),
    ]);

    return this.state;
  }

  /**
   * Fetch the latest remote UI configuration for this `publicAppId`. Safe to call anytime;
   * concurrent calls share one request. Returns `null` and preserves existing/local defaults if unavailable.
   */
  async refreshUiConfig(): Promise<RemoteUiConfig | null> {
    if (this.uiConfigFlight) return this.uiConfigFlight;

    this.uiConfigFlight = (async () => {
      try {
        const uiConfig = await this.requireTransport().request({
          method: 'GET',
          path: '/config',
          query: { publicAppId: this.config.publicAppId },
          retry: 'safe',
          parse: parseRemoteUiConfig,
        });
        this.setState({ uiConfig });
        return uiConfig;
      } catch {
        return this.state.uiConfig;
      } finally {
        this.uiConfigFlight = null;
      }
    })();

    return this.uiConfigFlight;
  }

  /** @internal */
  getManager(): SessionManager {
    if (this.manager) return this.manager;

    const security: DeviceSecurity = this.config.security ?? createNativeDeviceSecurity();
    const fetchImpl = this.config.fetch ?? (typeof fetch === 'function' ? fetch : undefined);

    if (!fetchImpl) {
      throw new OnusSyncError('INVALID_CONFIG', 'No fetch implementation is available. Provide config.fetch.');
    }

    this.transport = new HttpTransport(this.config, fetchImpl, this.internals.sleep ?? defaultSleep);
    this.manager = new SessionManager(
      this.config,
      this.transport,
      security,
      {
        deviceRegistered: (info) => {
          this.sync({});
          this.callback((cb) => cb.onDeviceRegistered?.(info));
        },
        sessionStarted: (info) => {
          this.sync({});
          this.callback((cb) => cb.onSessionStarted?.(info));
          this.push.handleSessionStarted();
        },
        sessionRefreshed: (info) => this.callback((cb) => cb.onSessionRefreshed?.(info)),
        deviceInvalid: (error) => {
          this.sync({ status: 'revoked', error });
          this.callback((cb) => cb.onSessionEnded?.({ reason: 'device_revoked' }));
          void this.push.handleSessionEnded();
        },
        storageProblem: (error) => this.callback((cb) => cb.onError?.(error)),
      },
      this.internals.now,
    );

    return this.manager;
  }

  /** Refresh derived state flags from the session manager. */
  private sync(patch: Partial<OnusSyncState>): void {
    this.setState({
      deviceRegistered: this.manager?.deviceRegistered ?? false,
      hasSession: this.manager?.hasSession ?? false,
      ...patch,
    });
  }

  // ---- Error handling --------------------------------------------------------------------------

  /** Normalize, record and report an error, updating state for terminal conditions. */
  private fail(error: unknown, duringInitialize = false): OnusSyncError {
    const failure = error instanceof OnusSyncError ? error : new OnusSyncError('UNKNOWN', 'Unexpected SDK failure.', { cause: error });

    if (failure.code === 'DEVICE_REVOKED' || failure.code === 'DEVICE_NOT_AUTHORIZED') {
      this.sync({ status: 'revoked', error: failure });
    } else if (SERVICE_UNAVAILABLE_CODES.includes(failure.code)) {
      this.sync({ status: 'unavailable', error: failure });
    } else if (duringInitialize) {
      this.sync({ status: 'error', error: failure });
    }

    this.callback((cb) => cb.onError?.(failure));
    return failure;
  }

  private recover(): void {
    if (this.state.status === 'unavailable') this.sync({ status: 'ready', error: null });
  }

  // ---- Authenticated requests ------------------------------------------------------------------

  /** @internal Perform a request with a session token, refreshing once if the server rejects it. */
  async authed<T>(options: Omit<RequestOptions<T>, 'accessToken'>): Promise<T> {
    try {
      const manager = this.getManager();
      const transport = this.transport as HttpTransport;
      let token = await manager.getAccessToken();
      let result: T;

      try {
        result = await transport.request({ ...options, accessToken: token });
      } catch (error) {
        if (!(error instanceof OnusSyncError) || error.code !== 'SESSION_EXPIRED') throw error;

        // The session was revoked or the token expired early (clock skew): refresh once, then retry.
        token = await manager.getAccessToken(token);
        result = await transport.request({ ...options, accessToken: token });
      }

      this.sync({});
      this.recover();
      return result;
    } catch (error) {
      throw this.fail(error);
    }
  }

  // ---- Session ending --------------------------------------------------------------------------

  /**
   * End the current session: unlink the verified customer (so the next person to use this phone
   * does not inherit them), revoke the session on the server, and delete local tokens. The device
   * stays registered; the next call starts a fresh anonymous session.
   */
  async logout(options: LogoutOptions = {}): Promise<void> {
    await this.endSession('logout', options, async (token) => {
      await this.requireTransport().request({
        method: 'POST',
        path: '/auth/logout',
        body: {},
        accessToken: token,
        retry: 'safe',
        parse: () => undefined,
      });
    });
  }

  /** Revoke every session this device holds, then clear local tokens. Returns how many were revoked. */
  async logoutAll(options: LogoutOptions = {}): Promise<number> {
    let revoked = 0;
    await this.endSession('logout_all', options, async (token) => {
      revoked = (
        await this.requireTransport().request({
          method: 'POST',
          path: '/auth/logout-all',
          body: {},
          accessToken: token,
          retry: 'safe',
          parse: parseLogoutAll,
        })
      ).revokedSessions;
    });
    return revoked;
  }

  private async endSession(reason: SessionEndReason, options: LogoutOptions, revoke: (token: string) => Promise<void>): Promise<void> {
    const manager = this.getManager();
    await manager.load();

    try {
      // A device the server already rejected has nothing left to revoke remotely.
      if (manager.hasSession && this.state.status !== 'revoked') {
        if (options.unlinkIdentity !== false && this.state.identified !== false) {
          await this.identity.unlink();
        }

        const token = await manager.getAccessToken();

        try {
          await revoke(token);
        } catch (error) {
          // An already-dead session is the outcome logout wants.
          if (!(error instanceof OnusSyncError) || error.code !== 'SESSION_EXPIRED') throw error;
        }
      }
    } catch (error) {
      if (!options.force) {
        throw this.fail(
          new OnusSyncError('LOGOUT_INCOMPLETE', 'Logout could not be completed on the server. Your session is still active; try again.', {
            retryable: true,
            cause: error,
          }),
        );
      }
    }

    await manager.discardSession();
    // The server removed this device's push token with the session; drop the local FCM token too.
    await this.push.handleSessionEnded();
    const wasIdentified = this.state.identified === true;
    this.sync({ hasSession: false, identified: false });
    this.callback((cb) => cb.onSessionEnded?.({ reason }));
    if (wasIdentified) this.callback((cb) => cb.onIdentityChanged?.({ identified: false }));
  }

  /** List this device's live sessions (current one flagged). */
  listSessions(): Promise<DeviceSessionInfo[]> {
    return this.authed({ method: 'GET', path: '/auth/sessions', retry: 'safe', parse: parseSessionList });
  }

  /** Revoke one of this device's other sessions (or the current one, which also clears local tokens). */
  async revokeSession(sessionId: string): Promise<void> {
    assertUuid(sessionId, 'sessionId');
    await this.authed({ method: 'DELETE', path: `/auth/sessions/${sessionId}`, retry: 'safe', parse: () => undefined });

    if (this.manager?.sessionId === sessionId) {
      await this.manager.discardSession();
      await this.push.handleSessionEnded();
      this.sync({ hasSession: false, identified: false });
      this.callback((cb) => cb.onSessionEnded?.({ reason: 'session_revoked' }));
    }
  }

  /**
   * Forget this installation's identity locally: best-effort logout, then delete tokens, the
   * registration, and the Keystore key. The next `initialize()` registers a new device. Use this to
   * recover from `revoked`. The old device record remains on the server until staff revoke it.
   */
  async resetDevice(): Promise<void> {
    const manager = this.getManager();
    await manager.load();

    if (manager.hasSession && this.state.status !== 'revoked') {
      try {
        await this.logout({ force: true });
      } catch {
        // best effort
      }
    }

    await manager.resetDevice();
    await this.push.handleSessionEnded();
    this.setState({ status: 'uninitialized', deviceRegistered: false, hasSession: false, identified: null, error: null });
    this.callback((cb) => cb.onSessionEnded?.({ reason: 'reset' }));
  }

  /** A fresh idempotency key for one logical message send. Reuse it when retrying that same send. */
  async createIdempotencyKey(): Promise<string> {
    return `m_${await this.getManager().randomId()}`;
  }

  /** @internal */
  requireTransport(): HttpTransport {
    this.getManager();
    return this.transport as HttpTransport;
  }

  /** @internal */
  get sendTimeoutMs(): number {
    return this.config.sendTimeoutMs;
  }
}

// ---- Conversations (Mobile 07) -----------------------------------------------------------------

export class ConversationsApi {
  constructor(private readonly client: OnusSyncClient) {}

  /** Start a new conversation owned by this customer/device. The tenant comes from the session. */
  async create(): Promise<Conversation> {
    const manager = this.client.getManager();
    const idempotencyKey = await manager.getOrCreateConversationCreateKey();
    const conversation = await this.client.authed({
      method: 'POST',
      path: '/conversations',
      body: {},
      headers: { 'Idempotency-Key': idempotencyKey },
      retry: 'safe',
      parse: parseConversationEnvelope,
    });
    await manager.clearConversationCreateKey();
    return conversation;
  }

  /** Newest first. Pass `nextCursor` back as `cursor` for the next page. */
  async list(options: ListConversationsOptions = {}): Promise<ConversationPage> {
    return this.client.authed({
      method: 'GET',
      path: '/conversations',
      query: { limit: options.limit, cursor: options.cursor },
      retry: 'safe',
      parse: parseConversationPage,
    });
  }

  async get(conversationId: string): Promise<Conversation> {
    assertUuid(conversationId, 'conversationId');
    return this.client.authed({ method: 'GET', path: `/conversations/${conversationId}`, retry: 'safe', parse: parseConversationEnvelope });
  }

  /** Oldest first; page forward with `nextAfterSequence`. */
  async listMessages(conversationId: string, options: ListMessagesOptions = {}): Promise<MessagePage> {
    assertUuid(conversationId, 'conversationId');
    return this.client.authed({
      method: 'GET',
      path: `/conversations/${conversationId}/messages`,
      query: { afterSequence: options.afterSequence, limit: options.limit },
      retry: 'safe',
      parse: (raw) => parseMessagePage(raw, conversationId),
    });
  }

  /**
   * Send a customer message and wait for the answer. Every send carries an idempotency key, so a
   * retry (automatic, or by you with the same `idempotencyKey`) can never process it twice.
   */
  async sendMessage(conversationId: string, content: string, options: SendMessageOptions = {}): Promise<SendMessageResult> {
    assertUuid(conversationId, 'conversationId');

    const text = typeof content === 'string' ? content.trim() : '';

    if (text.length < 1 || text.length > MAX_MESSAGE_LENGTH) {
      throw new OnusSyncError('VALIDATION_ERROR', `Message must be between 1 and ${MAX_MESSAGE_LENGTH} characters.`);
    }

    const idempotencyKey = options.idempotencyKey ?? (await this.client.createIdempotencyKey());

    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new OnusSyncError('VALIDATION_ERROR', 'idempotencyKey must be 1-128 characters of A-Z, a-z, 0-9, ".", "_", ":" or "-".');
    }

    const result = await this.client.authed({
      method: 'POST',
      path: `/conversations/${conversationId}/messages`,
      body: { content: text, ...(options.consent ? { consent: options.consent } : {}) },
      headers: { 'Idempotency-Key': idempotencyKey },
      timeoutMs: this.client.sendTimeoutMs,
      retry: 'safe',
      parse: (raw) => parseSendResult(raw, conversationId),
    });

    return { ...result, idempotencyKey };
  }

  /** Ask for a human. Idempotent while a handoff is already open. */
  async requestHandoff(conversationId: string, reason?: string): Promise<HandoffResult> {
    assertUuid(conversationId, 'conversationId');

    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length < 1 || reason.trim().length > MAX_HANDOFF_REASON_LENGTH)) {
      throw new OnusSyncError('VALIDATION_ERROR', `reason must be 1-${MAX_HANDOFF_REASON_LENGTH} characters.`);
    }

    return this.client.authed({
      method: 'POST',
      path: `/conversations/${conversationId}/handoff`,
      body: reason !== undefined ? { reason: reason.trim() } : {},
      retry: 'safe',
      parse: parseHandoff,
    });
  }

  /** Give the conversation back to the AI assistant. */
  async returnToAi(conversationId: string): Promise<Conversation> {
    assertUuid(conversationId, 'conversationId');
    return this.client.authed({
      method: 'POST',
      path: `/conversations/${conversationId}/handoff/return-to-ai`,
      body: {},
      retry: 'safe',
      parse: parseConversationEnvelope,
    });
  }
}

// ---- Identity (Mobile 08) ----------------------------------------------------------------------

export class IdentityApi {
  constructor(private readonly client: OnusSyncClient) {}

  /** Whether this device is currently linked to a verified customer. */
  async getStatus(): Promise<{ identified: boolean }> {
    const status = await this.client.authed({ method: 'GET', path: '/identity', retry: 'safe', parse: parseIdentityStatus });
    this.client.setState({ identified: status.identified });
    return status;
  }

  /**
   * Link this device to a customer your backend has authenticated. The SDK fetches a single-use
   * nonce, hands it to `provider` (which asks YOUR backend for a signed assertion), and sends the
   * assertion to OnusSync, which verifies it. The SDK never handles customer credentials and
   * never asserts a customer ID itself.
   */
  async link(provider: IdentityAssertionProvider): Promise<IdentityLinkResult> {
    const { nonce } = await this.client.authed({ method: 'POST', path: '/identity/nonces', body: {}, retry: 'none', parse: parseNonce });

    let assertion: unknown;

    try {
      assertion = await provider({ nonce });
    } catch (cause) {
      throw new OnusSyncError('IDENTITY_PROVIDER_FAILED', 'Your identity provider could not produce an assertion.', { cause });
    }

    if (typeof assertion !== 'string' || assertion.length < 20) {
      throw new OnusSyncError('IDENTITY_PROVIDER_FAILED', 'Your identity provider returned an invalid assertion.');
    }

    const result = await this.client.authed({
      method: 'POST',
      path: '/identity/link',
      body: { assertion },
      retry: 'none',
      parse: parseLinkResult,
    });

    this.client.setState({ identified: true });
    this.client.callback((cb) => cb.onIdentityChanged?.({ identified: true }));
    return result;
  }

  /** Detach the customer. The device continues as a new anonymous user; history stays with the customer. */
  async unlink(): Promise<{ unlinked: boolean }> {
    const result = await this.client.authed({ method: 'POST', path: '/identity/unlink', body: {}, retry: 'safe', parse: parseUnlinkResult });
    const was = this.client.getState().identified === true;
    this.client.setState({ identified: false });
    if (was || result.unlinked) this.client.callback((cb) => cb.onIdentityChanged?.({ identified: false }));
    return result;
  }
}
