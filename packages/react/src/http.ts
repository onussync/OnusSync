import { errorFromResponse, OnusSyncError } from './errors.js';
import type { ResolvedConfig } from './config.js';

export interface RequestOptions<T> {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path below `/api/v1/web`, for example `/sessions`. */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  accessToken?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /**
   * `safe`: transient failures may be retried automatically (reads, and writes protected by an
   * idempotency key or refreshOperationId). `none`: never retry automatically.
   */
  retry: 'safe' | 'none';
  parse: (raw: unknown) => T;
}

const API_PREFIX = '/api/v1/web';
const MAX_RESPONSE_CHARS = 2_000_000;
const RETRYABLE_CODES = new Set([
  'NETWORK_ERROR',
  'TIMEOUT',
  'RATE_LIMITED',
  'SERVER_ERROR',
  'MAINTENANCE',
  'REQUEST_IN_PROGRESS',
]);

export type Sleep = (ms: number) => Promise<void>;

export const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean' ? true : navigator.onLine;
}

export class HttpTransport {
  constructor(
    private readonly config: ResolvedConfig,
    private readonly fetchImpl: typeof fetch,
    private readonly sleep: Sleep = defaultSleep,
    private readonly isOnline: () => boolean = isNavigatorOnline,
  ) {}

  async request<T>(options: RequestOptions<T>): Promise<T> {
    const maxRetries = options.retry === 'safe' ? this.config.retry.maxRetries : 0;
    let attempt = 0;

    for (;;) {
      if (!this.isOnline()) {
        throw new OnusSyncError('OFFLINE', 'The browser is currently offline.', { retryable: true });
      }

      try {
        return await this.attempt(options);
      } catch (error) {
        const failure =
          error instanceof OnusSyncError
            ? error
            : new OnusSyncError('UNKNOWN', 'Unexpected SDK failure.', { cause: error });

        if (attempt >= maxRetries || !failure.retryable || !RETRYABLE_CODES.has(failure.code)) {
          throw failure;
        }

        attempt += 1;
        const delayMs = this.backoff(attempt, failure);
        this.notify(() => this.config.callbacks.onRetry?.({ attempt, delayMs, error: failure }));
        await this.sleep(delayMs);
      }
    }
  }

  private backoff(attempt: number, error: OnusSyncError): number {
    const { baseDelayMs, maxDelayMs } = this.config.retry;

    if (error.retryAfterSeconds !== undefined) {
      return Math.min(error.retryAfterSeconds * 1000, maxDelayMs);
    }

    return Math.floor(Math.random() * Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1)));
  }

  private notify(callback: () => void): void {
    try {
      callback();
    } catch {
      // Host callbacks must never break the SDK.
    }
  }

  private buildUrl(options: RequestOptions<unknown>): string {
    const url = new URL(`${this.config.baseUrl}${API_PREFIX}${options.path}`);

    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    return url.toString();
  }

  private async attempt<T>(options: RequestOptions<T>): Promise<T> {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };

    if (options.accessToken) headers.Authorization = `Bearer ${options.accessToken}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    let response: Response;

    try {
      response = await this.fetchImpl(this.buildUrl(options), {
        method: options.method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: controller.signal,
      });
    } catch (cause) {
      clearTimeout(timer);
      if (!this.isOnline()) {
        throw new OnusSyncError('OFFLINE', 'The browser is currently offline.', { retryable: true, cause });
      }
      throw controller.signal.aborted
        ? new OnusSyncError('TIMEOUT', 'The request timed out.', { retryable: true, cause })
        : new OnusSyncError('NETWORK_ERROR', 'The network request failed.', { retryable: true, cause });
    }

    try {
      return await this.handle(response, options);
    } catch (error) {
      if (controller.signal.aborted && !(error instanceof OnusSyncError && error.status !== undefined)) {
        throw new OnusSyncError('TIMEOUT', 'The request timed out.', { retryable: true, cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async handle<T>(response: Response, options: RequestOptions<T>): Promise<T> {
    const retryAfter = parseRetryAfter(response.headers.get('retry-after'));

    if (response.status === 204) {
      return options.parse(undefined);
    }

    const text = await response.text();
    let json: unknown;

    if (text.length > MAX_RESPONSE_CHARS) {
      throw new OnusSyncError('INVALID_RESPONSE', 'The server response was too large.', { status: response.status });
    }

    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        if (response.ok) {
          throw new OnusSyncError('INVALID_RESPONSE', 'The server response was not valid JSON.', {
            status: response.status,
          });
        }
      }
    }

    if (!response.ok) {
      throw errorFromResponse(response.status, json, retryAfter);
    }

    try {
      return options.parse(json);
    } catch (error) {
      throw error instanceof OnusSyncError
        ? error
        : new OnusSyncError('INVALID_RESPONSE', 'The server response was not valid.', { cause: error });
    }
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  return Number.isInteger(seconds) ? seconds : undefined;
}
