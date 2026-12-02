import {
  InvalidResponseError,
  parseConversation,
  parseHandoff,
  parseMessagePage,
  parseSentMessage,
  parseSession,
  parseTurn,
} from './parse.ts';
import type {
  ConsentInput,
  ConversationInfo,
  MessagePage,
  SessionInfo,
  TurnResult,
  VisitorMessage,
} from './types.ts';

export type WidgetApiErrorKind = 'http' | 'network' | 'timeout' | 'invalid_response';

/** A failed widget API call. `code` is the backend error code when one was returned. */
export class WidgetApiError extends Error {
  readonly kind: WidgetApiErrorKind;
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;

  constructor(kind: WidgetApiErrorKind, status: number, code: string, retryAfterSeconds: number | null = null) {
    super(`Widget API request failed (${code}).`);
    this.name = 'WidgetApiError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const SESSION_ERROR_CODES = new Set(['VISITOR_SESSION_REQUIRED', 'VISITOR_SESSION_INVALID', 'VISITOR_SESSION_EXPIRED']);

/** True when the visitor token is missing, revoked, or expired and a new session is needed. */
export function isSessionError(error: unknown): boolean {
  return error instanceof WidgetApiError && error.status === 401 && SESSION_ERROR_CODES.has(error.code);
}

const SERVICE_BLOCKED_CODES = new Set(['TENANT_SUSPENDED', 'SUBSCRIPTION_INACTIVE']);

/**
 * True when the business cannot serve chat at all (suspended tenant or inactive subscription).
 * Every call will fail the same way until staff act, so background work such as polling stops.
 */
export function isServiceBlockedError(error: unknown): boolean {
  return error instanceof WidgetApiError && error.status === 403 && SERVICE_BLOCKED_CODES.has(error.code);
}

export interface WidgetApiOptions {
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
  /** Default request timeout in milliseconds (defaults to 20,000 ms). */
  timeoutMs?: number;
  /** Timeout for session creation requests in milliseconds (defaults to 60,000 ms, or `timeoutMs` if set). */
  sessionTimeoutMs?: number;
  /** Timeout for AI chat turn requests in milliseconds (defaults to 60,000 ms, or `timeoutMs` if set). */
  chatTimeoutMs?: number;
}

export interface WidgetApi {
  createSession(installationId: string): Promise<SessionInfo>;
  createConversation(token: string): Promise<ConversationInfo>;
  getConversation(token: string, conversationId: string): Promise<ConversationInfo>;
  listMessages(token: string, conversationId: string, afterSequence: number): Promise<MessagePage>;
  sendTurn(
    token: string,
    conversationId: string,
    input: { content: string; consent?: ConsentInput },
    idempotencyKey: string,
  ): Promise<TurnResult>;
  sendHandoffMessage(token: string, conversationId: string, content: string, idempotencyKey: string): Promise<VisitorMessage>;
  requestHandoff(token: string, conversationId: string): Promise<ConversationInfo>;
  returnToAi(token: string, conversationId: string): Promise<ConversationInfo>;
}

/**
 * Typed client for `/api/v1/widget`. The visitor token travels only in the Authorization
 * header (never in a URL), requests never send cookies, and nothing is logged.
 */
export function createWidgetApi(options: WidgetApiOptions): WidgetApi {
  const base = `${options.apiBaseUrl}/api/v1/widget`;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const sessionTimeoutMs = options.sessionTimeoutMs ?? options.timeoutMs ?? 60_000;
  const chatTimeoutMs = options.chatTimeoutMs ?? options.timeoutMs ?? 60_000;
  const fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function request<T>(
    method: 'GET' | 'POST',
    path: string,
    parse: (body: unknown) => T,
    extra: { token?: string; body?: unknown; idempotencyKey?: string; timeoutMs?: number } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (extra.body !== undefined) headers['content-type'] = 'application/json';
    if (extra.token !== undefined) headers.authorization = `Bearer ${extra.token}`;
    if (extra.idempotencyKey !== undefined) headers['idempotency-key'] = extra.idempotencyKey;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), extra.timeoutMs ?? timeoutMs);
    let response: Response;

    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: extra.body === undefined ? undefined : JSON.stringify(extra.body),
        credentials: 'omit',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch {
      throw controller.signal.aborted
        ? new WidgetApiError('timeout', 0, 'TIMEOUT')
        : new WidgetApiError('network', 0, 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }

    let body: unknown;
    try {
      const text = await response.text();
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }

    if (!response.ok) {
      const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
      const retryAfter = Number(response.headers.get('retry-after'));
      throw new WidgetApiError(
        'http',
        response.status,
        typeof code === 'string' ? code : `HTTP_${response.status}`,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      );
    }

    try {
      return parse(body);
    } catch (error) {
      if (error instanceof InvalidResponseError) {
        throw new WidgetApiError('invalid_response', response.status, 'INVALID_RESPONSE');
      }
      throw error;
    }
  }

  const conversationPath = (id: string) => `/conversations/${encodeURIComponent(id)}`;

  return {
    createSession: (installationId) =>
      request('POST', '/sessions', parseSession, { body: { installationId }, timeoutMs: sessionTimeoutMs }),
    createConversation: (token) => request('POST', '/conversations', parseConversation, { token }),
    getConversation: (token, id) => request('GET', conversationPath(id), parseConversation, { token }),
    listMessages: (token, id, afterSequence) =>
      request('GET', `${conversationPath(id)}/messages?afterSequence=${afterSequence}&limit=100`, parseMessagePage, { token }),
    sendTurn: (token, id, input, idempotencyKey) =>
      request('POST', `${conversationPath(id)}/turns`, parseTurn, {
        token,
        idempotencyKey,
        timeoutMs: chatTimeoutMs,
        body: input.consent ? { content: input.content, consent: input.consent } : { content: input.content },
      }),
    sendHandoffMessage: (token, id, content, idempotencyKey) =>
      request('POST', `${conversationPath(id)}/messages`, parseSentMessage, { token, idempotencyKey, body: { content } }),
    requestHandoff: (token, id) => request('POST', `${conversationPath(id)}/handoff`, parseHandoff, { token, body: {} }),
    returnToAi: (token, id) => request('POST', `${conversationPath(id)}/handoff/return-to-ai`, parseConversation, { token, body: {} }),
  };
}
