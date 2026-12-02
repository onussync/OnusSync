import { OnusSyncError } from './errors.js';
import { createDefaultStorage } from './storage.js';
import type { OnusSyncCallbacks, WebStorageAdapter } from './types.js';

export interface RetryConfig {
  /** Automatic retries for transient failures (network, timeout, 429, 502-504). Default 2. */
  maxRetries?: number;
  /** First backoff delay; doubles per attempt with jitter. Default 500 ms. */
  baseDelayMs?: number;
  /** Cap for a single backoff or `Retry-After` wait. Default 8000 ms. */
  maxDelayMs?: number;
}

export interface OnusSyncConfig {
  /** The Web SDK app's public app ID (`wa_...`) from the OnusSync dashboard. */
  publicAppId: string;
  /** Origin of the OnusSync API, for example `https://api.example.com`. HTTPS is required in production. */
  baseUrl: string;
  /** Per-request timeout. Default 15000 ms. */
  timeoutMs?: number;
  /** Timeout for sending a message, which waits for the AI answer. Default 60000 ms. */
  sendTimeoutMs?: number;
  retry?: RetryConfig;
  callbacks?: OnusSyncCallbacks;
  /**
   * Automatically create a new anonymous web session if refresh fails with `SESSION_EXPIRED`.
   * Set to `false` to transition to `status: 'expired'` until `initialize()` is called. Default `true`.
   */
  autoReauthenticate?: boolean;
  /** Custom storage adapter for persisting session tokens. Defaults to `localStorage` with memory fallback. */
  storage?: WebStorageAdapter;
  /** Development only: permit `http://` (for example `http://localhost:4000`). */
  allowInsecureHttp?: boolean;
  /** Advanced/testing: replace `fetch`. */
  fetch?: typeof fetch;
}

export interface ResolvedConfig {
  publicAppId: string;
  baseUrl: string;
  timeoutMs: number;
  sendTimeoutMs: number;
  retry: Required<RetryConfig>;
  callbacks: OnusSyncCallbacks;
  autoReauthenticate: boolean;
  storage: WebStorageAdapter;
  fetch: typeof fetch | undefined;
}

const WEB_PUBLIC_APP_ID_PATTERN = /^wa_[A-Za-z0-9_-]{13,61}$/;

function invalid(message: string): never {
  throw new OnusSyncError('INVALID_CONFIG', message);
}

function boundedNumber(value: number | undefined, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    invalid(`${name} must be a number between ${min} and ${max}.`);
  }
  return value;
}

/** Validate configuration eagerly so mistakes surface at construction, not on the first request. */
export function resolveConfig(config: OnusSyncConfig): ResolvedConfig {
  if (typeof config !== 'object' || config === null) invalid('Configuration is required.');

  if (typeof config.publicAppId !== 'string' || !WEB_PUBLIC_APP_ID_PATTERN.test(config.publicAppId)) {
    invalid('publicAppId must be a valid Web SDK public app ID (wa_...).');
  }

  let url: URL;
  try {
    url = new URL(config.baseUrl);
  } catch {
    return invalid('baseUrl must be an absolute URL such as https://api.example.com.');
  }

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && config.allowInsecureHttp === true)) {
    invalid('baseUrl must use https. Set allowInsecureHttp only for local development.');
  }

  if (url.username || url.password || url.search || url.hash) {
    invalid('baseUrl must not contain credentials, a query string, or a fragment.');
  }

  const retry = config.retry ?? {};

  return {
    publicAppId: config.publicAppId,
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
    timeoutMs: boundedNumber(config.timeoutMs, 'timeoutMs', 15_000, 1_000, 120_000),
    sendTimeoutMs: boundedNumber(config.sendTimeoutMs, 'sendTimeoutMs', 60_000, 1_000, 180_000),
    retry: {
      maxRetries: boundedNumber(retry.maxRetries, 'retry.maxRetries', 2, 0, 5),
      baseDelayMs: boundedNumber(retry.baseDelayMs, 'retry.baseDelayMs', 500, 0, 30_000),
      maxDelayMs: boundedNumber(retry.maxDelayMs, 'retry.maxDelayMs', 8_000, 0, 60_000),
    },
    callbacks: config.callbacks ?? {},
    autoReauthenticate: config.autoReauthenticate ?? true,
    storage: config.storage ?? createDefaultStorage(),
    fetch: config.fetch,
  };
}
