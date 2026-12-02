import { OnusSyncError } from './errors';
import { isValidDeepLinkScheme } from './push/notification';
import type { PushMessaging } from './push/types';
import type { DeviceSecurity } from './security/device-security';
import type { OnusSyncCallbacks } from './types';

export interface RetryConfig {
  /** Automatic retries for transient failures (network, timeout, 429, 502-504). Default 2. */
  maxRetries?: number;
  /** First backoff delay; doubles per attempt with jitter. Default 500 ms. */
  baseDelayMs?: number;
  /** Cap for a single backoff or `Retry-After` wait. Default 8000 ms. */
  maxDelayMs?: number;
}

export interface OnusSyncConfig {
  /** The mobile app's public app ID from the OnusSync dashboard. Public, not a secret. */
  publicAppId: string;
  /** Origin of the OnusSync API, for example `https://api.example.com`. HTTPS is required. */
  baseUrl: string;
  /**
   * Google Cloud project number linked to your Play Console app. Required for Play Integrity;
   * without it the SDK cannot register against apps that require device integrity.
   */
  playIntegrityCloudProjectNumber?: string;
  /** Per-request timeout. Default 15000 ms. */
  timeoutMs?: number;
  /** Timeout for sending a message, which waits for the AI answer. Default 60000 ms. */
  sendTimeoutMs?: number;
  retry?: RetryConfig;
  callbacks?: OnusSyncCallbacks;
  /**
   * URL scheme your app registers for notification deep links, for example `myshop`. Notifications
   * then carry `myshop://conversations/<id>`. Omit to receive only the conversation ID.
   */
  deepLinkScheme?: string;
  /** Advanced/testing: replace the FCM bridge (default wraps @react-native-firebase/messaging). */
  pushMessaging?: PushMessaging;
  /** Development only: permit `http://` (for example an emulator reaching `10.0.2.2`). */
  allowInsecureHttp?: boolean;

  /** Advanced/testing: replace `fetch`. */
  fetch?: typeof fetch;
  /** Advanced/testing: replace the native Keystore/Play Integrity bridge. */
  security?: DeviceSecurity;
}

export interface ResolvedConfig {
  publicAppId: string;
  baseUrl: string;
  playIntegrityCloudProjectNumber: string | null;
  timeoutMs: number;
  sendTimeoutMs: number;
  retry: Required<RetryConfig>;
  callbacks: OnusSyncCallbacks;
  fetch: typeof fetch | undefined;
  security: DeviceSecurity | undefined;
  deepLinkScheme: string | null;
  pushMessaging: PushMessaging | undefined;
}

const PUBLIC_APP_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const PROJECT_NUMBER_PATTERN = /^\d{4,20}$/;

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

  if (typeof config.publicAppId !== 'string' || !PUBLIC_APP_ID_PATTERN.test(config.publicAppId)) {
    invalid('publicAppId must be the 16-64 character public app ID from the OnusSync dashboard.');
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

  if (
    config.playIntegrityCloudProjectNumber !== undefined &&
    !PROJECT_NUMBER_PATTERN.test(config.playIntegrityCloudProjectNumber)
  ) {
    invalid('playIntegrityCloudProjectNumber must be the numeric Google Cloud project number.');
  }

  if (config.deepLinkScheme !== undefined && !isValidDeepLinkScheme(config.deepLinkScheme)) {
    invalid('deepLinkScheme must be a custom URL scheme such as "myshop" (not http, https, or another system scheme).');
  }

  const retry = config.retry ?? {};

  return {
    publicAppId: config.publicAppId,
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
    playIntegrityCloudProjectNumber: config.playIntegrityCloudProjectNumber ?? null,
    timeoutMs: boundedNumber(config.timeoutMs, 'timeoutMs', 15_000, 1_000, 120_000),
    sendTimeoutMs: boundedNumber(config.sendTimeoutMs, 'sendTimeoutMs', 60_000, 1_000, 180_000),
    retry: {
      maxRetries: boundedNumber(retry.maxRetries, 'retry.maxRetries', 2, 0, 5),
      baseDelayMs: boundedNumber(retry.baseDelayMs, 'retry.baseDelayMs', 500, 0, 30_000),
      maxDelayMs: boundedNumber(retry.maxDelayMs, 'retry.maxDelayMs', 8_000, 0, 60_000),
    },
    callbacks: config.callbacks ?? {},
    fetch: config.fetch,
    security: config.security,
    deepLinkScheme: config.deepLinkScheme ?? null,
    pushMessaging: config.pushMessaging,
  };
}
