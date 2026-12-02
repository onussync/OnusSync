import type { ResolvedConfig } from './config.js';
import { OnusSyncError } from './errors.js';
import type { HttpTransport } from './http.js';
import {
  parseIssuedWebSession,
  parseLogoutResponse,
  parseRefreshedWebSession,
  WEB_ACCESS_TOKEN_PATTERN,
  WEB_REFRESH_TOKEN_PATTERN,
} from './api/schemas.js';
import type { AssistantProfile, RemoteUiConfig } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFRESH_SKEW_MS = 30_000;

interface StoredSession {
  baseUrl: string;
  sessionId: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  refreshOperationId: string;
}

export interface SessionEvents {
  sessionStarted(info: { sessionId: string; assistant: AssistantProfile; ui: RemoteUiConfig }): void;
  sessionRefreshed(info: { sessionId: string }): void;
  sessionExpired(error: OnusSyncError): void;
  sessionEnded(info: { sessionId: string | null }): void;
}

function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class WebSessionManager {
  private session: StoredSession | null = null;
  private loaded = false;
  private readonly flights = new Map<string, Promise<unknown>>();
  private readonly sessionStorageKey: string;
  private readonly conversationCreateStorageKey: string;

  constructor(
    private readonly config: ResolvedConfig,
    private readonly transport: HttpTransport,
    private readonly events: SessionEvents,
    private readonly now: () => number = Date.now,
  ) {
    const namespace = `onussync.web.${config.publicAppId}`;
    this.sessionStorageKey = `${namespace}.session`;
    this.conversationCreateStorageKey = `${namespace}.conversation-create`;
  }

  get hasSession(): boolean {
    return this.session !== null;
  }

  get sessionId(): string | null {
    return this.session?.sessionId ?? null;
  }

  async load(): Promise<void> {
    if (this.loaded) return;

    await this.singleFlight('load', async () => {
      if (this.loaded) return;

      const raw = await this.safelyGet(this.sessionStorageKey);
      const parsed = parseStoredSession(raw);

      if (parsed && parsed.baseUrl === this.config.baseUrl) {
        this.session = parsed;
      } else if (raw !== null) {
        await this.safelyRemove(this.sessionStorageKey);
      }

      this.loaded = true;
    });
  }

  /**
   * Return a usable access token, creating or refreshing the session as needed.
   * Concurrent callers share one operation.
   */
  getAccessToken(rejected?: string): Promise<string> {
    return this.singleFlight('session', async () => {
      await this.load();

      const current = this.session;

      if (
        current &&
        current.accessToken !== rejected &&
        current.accessTokenExpiresAt - REFRESH_SKEW_MS > this.now()
      ) {
        return current.accessToken;
      }

      if (current && current.refreshTokenExpiresAt > this.now()) {
        try {
          return (await this.refresh(current)).accessToken;
        } catch (error) {
          if (!(error instanceof OnusSyncError) || error.code !== 'SESSION_EXPIRED') {
            throw error;
          }
          await this.discardSession();
          if (!this.config.autoReauthenticate) {
            this.events.sessionExpired(error);
            throw error;
          }
        }
      } else if (current && !this.config.autoReauthenticate) {
        await this.discardSession();
        const expired = new OnusSyncError('SESSION_EXPIRED', 'The Web SDK session has expired.');
        this.events.sessionExpired(expired);
        throw expired;
      }

      return (await this.createSession()).accessToken;
    });
  }

  /** Explicitly start a fresh session (used by `initialize()` even after expiration). */
  startSession(): Promise<string> {
    return this.singleFlight('session', async () => {
      await this.load();
      if (this.session && this.session.accessTokenExpiresAt - REFRESH_SKEW_MS > this.now()) {
        return this.session.accessToken;
      }
      if (this.session && this.session.refreshTokenExpiresAt > this.now()) {
        try {
          return (await this.refresh(this.session)).accessToken;
        } catch (error) {
          if (!(error instanceof OnusSyncError) || error.code !== 'SESSION_EXPIRED') {
            throw error;
          }
          await this.discardSession();
        }
      }
      return (await this.createSession()).accessToken;
    });
  }

  async logout(): Promise<void> {
    await this.singleFlight('session', async () => {
      await this.load();
      const current = this.session;
      const previousId = current?.sessionId ?? null;

      if (current) {
        try {
          await this.transport.request({
            method: 'POST',
            path: '/logout',
            accessToken: current.accessToken,
            retry: 'none',
            parse: parseLogoutResponse,
          });
        } catch (error) {
          // If the token was already expired/invalid on the server, still clear local state.
          if (!(error instanceof OnusSyncError) || error.code !== 'SESSION_EXPIRED') {
            await this.discardSession();
            await this.clearPendingConversationCreateKey();
            this.events.sessionEnded({ sessionId: previousId });
            throw error;
          }
        }
      }

      await this.discardSession();
      await this.clearPendingConversationCreateKey();
      this.events.sessionEnded({ sessionId: previousId });
    });
  }

  async discardSession(): Promise<void> {
    this.session = null;
    await this.safelyRemove(this.sessionStorageKey);
  }

  async pendingConversationCreateKey(): Promise<string> {
    const existing = await this.safelyGet(this.conversationCreateStorageKey);
    if (existing && /^[A-Za-z0-9_.:-]{1,128}$/.test(existing)) return existing;
    const key = `conv_${generateUuid()}`;
    await this.safelySet(this.conversationCreateStorageKey, key);
    return key;
  }

  async clearPendingConversationCreateKey(): Promise<void> {
    await this.safelyRemove(this.conversationCreateStorageKey);
  }

  private async createSession(): Promise<StoredSession> {
    const issued = await this.transport.request({
      method: 'POST',
      path: '/sessions',
      body: { publicAppId: this.config.publicAppId },
      retry: 'safe',
      parse: parseIssuedWebSession,
    });

    const stored: StoredSession = {
      baseUrl: this.config.baseUrl,
      sessionId: issued.sessionId,
      accessToken: issued.accessToken,
      accessTokenExpiresAt: issued.accessTokenExpiresAt,
      refreshToken: issued.refreshToken,
      refreshTokenExpiresAt: issued.refreshTokenExpiresAt,
      refreshOperationId: issued.refreshOperationId,
    };

    this.session = stored;
    await this.safelySet(this.sessionStorageKey, JSON.stringify(stored));
    this.events.sessionStarted({
      sessionId: stored.sessionId,
      assistant: issued.assistant,
      ui: issued.ui,
    });
    return stored;
  }

  private async refresh(current: StoredSession): Promise<StoredSession> {
    const refreshed = await this.transport.request({
      method: 'POST',
      path: '/sessions/refresh',
      body: {
        publicAppId: this.config.publicAppId,
        refreshToken: current.refreshToken,
      },
      headers: {
        'X-Refresh-Operation-Id': current.refreshOperationId,
      },
      // Safe to retry with the same X-Refresh-Operation-Id: backend replays the encrypted rotation result.
      retry: 'safe',
      parse: parseRefreshedWebSession,
    });

    const updated: StoredSession = {
      baseUrl: this.config.baseUrl,
      sessionId: refreshed.sessionId,
      accessToken: refreshed.accessToken,
      accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
      refreshToken: refreshed.refreshToken,
      refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt,
      refreshOperationId: refreshed.refreshOperationId,
    };

    this.session = updated;
    await this.safelySet(this.sessionStorageKey, JSON.stringify(updated));
    this.events.sessionRefreshed({ sessionId: updated.sessionId });
    return updated;
  }

  private async singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.flights.get(key) as Promise<T> | undefined;
    if (existing) return existing;

    const promise = fn().finally(() => {
      if (this.flights.get(key) === promise) {
        this.flights.delete(key);
      }
    });
    this.flights.set(key, promise);
    return promise;
  }

  private async safelyGet(key: string): Promise<string | null> {
    try {
      return await this.config.storage.getItem(key);
    } catch {
      return null;
    }
  }

  private async safelySet(key: string, value: string): Promise<void> {
    try {
      await this.config.storage.setItem(key, value);
    } catch {
      // Storage failure should not crash an active in-memory session.
    }
  }

  private async safelyRemove(key: string): Promise<void> {
    try {
      await this.config.storage.removeItem(key);
    } catch {
      // Ignore storage cleanup errors.
    }
  }
}

function parseStoredSession(raw: string | null): StoredSession | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof v !== 'object' ||
      v === null ||
      typeof v.baseUrl !== 'string' ||
      typeof v.sessionId !== 'string' ||
      !UUID.test(v.sessionId) ||
      typeof v.accessToken !== 'string' ||
      !WEB_ACCESS_TOKEN_PATTERN.test(v.accessToken) ||
      typeof v.accessTokenExpiresAt !== 'number' ||
      typeof v.refreshToken !== 'string' ||
      !WEB_REFRESH_TOKEN_PATTERN.test(v.refreshToken) ||
      typeof v.refreshTokenExpiresAt !== 'number' ||
      typeof v.refreshOperationId !== 'string' ||
      !UUID.test(v.refreshOperationId)
    ) {
      return null;
    }
    return {
      baseUrl: v.baseUrl,
      sessionId: v.sessionId,
      accessToken: v.accessToken,
      accessTokenExpiresAt: v.accessTokenExpiresAt,
      refreshToken: v.refreshToken,
      refreshTokenExpiresAt: v.refreshTokenExpiresAt,
      refreshOperationId: v.refreshOperationId,
    };
  } catch {
    return null;
  }
}

export { generateUuid };
