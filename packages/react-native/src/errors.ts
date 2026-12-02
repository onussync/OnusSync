/** Stable, app-facing error codes. Branch on `error.code`, never on message text. */
export type OnusSyncErrorCode =
  // Setup
  | 'INVALID_CONFIG'
  | 'NOT_INITIALIZED'
  | 'UNSUPPORTED_PLATFORM'
  | 'NATIVE_MODULE_UNAVAILABLE'
  | 'STORAGE_ERROR'
  // Transport
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'MAINTENANCE'
  | 'INVALID_RESPONSE'
  // Request problems
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  // Session and device
  | 'SESSION_EXPIRED'
  | 'DEVICE_REVOKED'
  | 'DEVICE_NOT_AUTHORIZED'
  | 'CHALLENGE_REJECTED'
  | 'SIGNING_REFUSED'
  // Service availability (tenant/app state decided by the server)
  | 'APP_DISABLED'
  | 'TENANT_SUSPENDED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'PLAN_LIMIT_REACHED'
  | 'PACKAGE_MISMATCH'
  // Play Integrity
  | 'ATTESTATION_REQUIRED'
  | 'ATTESTATION_FAILED'
  | 'ATTESTATION_UNAVAILABLE'
  // Conversations
  | 'CONVERSATION_CLOSED'
  | 'MESSAGE_LIMIT_REACHED'
  | 'ASSISTANT_UNAVAILABLE'
  | 'REQUEST_IN_PROGRESS'
  // Identity
  | 'IDENTITY_PROVIDER_FAILED'
  | 'IDENTITY_ASSERTION_REJECTED'
  | 'IDENTITY_NONCE_INVALID'
  | 'IDENTITY_ALREADY_LINKED'
  | 'LOGOUT_INCOMPLETE'
  // Push notifications
  | 'PUSH_UNAVAILABLE'
  | 'UNKNOWN';

export interface OnusSyncErrorInit {
  status?: number;
  serverCode?: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
  cause?: unknown;
}

/** The single error type thrown by the SDK. It never contains tokens, keys, or request bodies. */
export class OnusSyncError extends Error {
  readonly code: OnusSyncErrorCode;
  /** HTTP status when the error came from the server. */
  readonly status: number | undefined;
  /** The server's own error code (for example `MOBILE_APP_DISABLED`), for diagnostics. */
  readonly serverCode: string | undefined;
  /** True when trying the same call again later can reasonably succeed. */
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: OnusSyncErrorCode, message: string, init: OnusSyncErrorInit = {}) {
    super(message, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = 'OnusSyncError';
    this.code = code;
    this.status = init.status;
    this.serverCode = init.serverCode;
    this.retryable = init.retryable ?? false;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

export function isOnusSyncError(value: unknown): value is OnusSyncError {
  return value instanceof OnusSyncError;
}

interface Mapping {
  code: OnusSyncErrorCode;
  retryable?: boolean;
}

// Server error code -> SDK error. Matching on the server code first keeps plan limits (HTTP 429)
// distinct from rate limiting (also HTTP 429): only the latter is worth retrying.
const SERVER_CODE_MAP: Record<string, Mapping> = {
  MOBILE_SESSION_INVALID: { code: 'SESSION_EXPIRED' },
  MOBILE_REFRESH_TOKEN_INVALID: { code: 'SESSION_EXPIRED' },
  MOBILE_DEVICE_REVOKED: { code: 'DEVICE_REVOKED' },
  MOBILE_DEVICE_NOT_AUTHORIZED: { code: 'DEVICE_NOT_AUTHORIZED' },
  MOBILE_APP_DISABLED: { code: 'APP_DISABLED' },
  MOBILE_PACKAGE_MISMATCH: { code: 'PACKAGE_MISMATCH' },
  TENANT_SUSPENDED: { code: 'TENANT_SUSPENDED' },
  SUBSCRIPTION_INACTIVE: { code: 'SUBSCRIPTION_INACTIVE' },
  PLAN_AI_REQUEST_LIMIT_EXCEEDED: { code: 'PLAN_LIMIT_REACHED' },
  PLAN_AI_TOKEN_LIMIT_EXCEEDED: { code: 'PLAN_LIMIT_REACHED' },
  PLATFORM_MAINTENANCE: { code: 'MAINTENANCE', retryable: true },
  RATE_LIMIT_EXCEEDED: { code: 'RATE_LIMITED', retryable: true },
  MOBILE_ATTESTATION_REQUIRED: { code: 'ATTESTATION_REQUIRED' },
  MOBILE_ATTESTATION_FAILED: { code: 'ATTESTATION_FAILED' },
  MOBILE_ATTESTATION_UNAVAILABLE: { code: 'ATTESTATION_UNAVAILABLE', retryable: true },
  MOBILE_PROOF_INVALID: { code: 'SIGNING_REFUSED' },
  MOBILE_CHALLENGE_INVALID: { code: 'CHALLENGE_REJECTED' },
  MOBILE_CHALLENGE_EXPIRED: { code: 'CHALLENGE_REJECTED' },
  MOBILE_CHALLENGE_REPLAYED: { code: 'CHALLENGE_REJECTED' },
  INVALID_PUBLIC_KEY: { code: 'VALIDATION_ERROR' },
  CONVERSATION_NOT_FOUND: { code: 'NOT_FOUND' },
  MOBILE_SESSION_NOT_FOUND: { code: 'NOT_FOUND' },
  CONVERSATION_CLOSED: { code: 'CONVERSATION_CLOSED' },
  CONVERSATION_MESSAGE_LIMIT_REACHED: { code: 'MESSAGE_LIMIT_REACHED' },
  MOBILE_ASSISTANT_UNAVAILABLE: { code: 'ASSISTANT_UNAVAILABLE' },
  AI_REQUEST_IN_PROGRESS: { code: 'REQUEST_IN_PROGRESS', retryable: true },
  IDEMPOTENCY_KEY_CONFLICT: { code: 'CONFLICT' },
  IDEMPOTENCY_KEY_REQUIRED: { code: 'VALIDATION_ERROR' },
  HANDOFF_NOT_PENDING: { code: 'CONFLICT' },
  HANDOFF_ALREADY_ACCEPTED: { code: 'CONFLICT' },
  PUSH_TOKEN_CONFLICT: { code: 'CONFLICT' },
  PUSH_TOKEN_NOT_REGISTERED: { code: 'NOT_FOUND' },
  MOBILE_IDENTITY_ASSERTION_INVALID: { code: 'IDENTITY_ASSERTION_REJECTED' },
  MOBILE_IDENTITY_ASSERTION_EXPIRED: { code: 'IDENTITY_ASSERTION_REJECTED' },
  MOBILE_IDENTITY_NONCE_INVALID: { code: 'IDENTITY_NONCE_INVALID' },
  MOBILE_IDENTITY_ALREADY_LINKED: { code: 'IDENTITY_ALREADY_LINKED' },
  DATABASE_UNAVAILABLE: { code: 'SERVER_ERROR', retryable: true },
};

const MAX_MESSAGE_LENGTH = 300;

function safeMessage(message: unknown, fallback: string): string {
  return typeof message === 'string' && message.length > 0 ? message.slice(0, MAX_MESSAGE_LENGTH) : fallback;
}

/** Build an SDK error from a non-2xx API response. `body` is whatever JSON came back (untrusted). */
export function errorFromResponse(status: number, body: unknown, retryAfterSeconds?: number): OnusSyncError {
  const envelope = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  const details = typeof envelope === 'object' && envelope !== null ? (envelope as { code?: unknown; message?: unknown }) : {};
  const serverCode = typeof details.code === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(details.code) ? details.code : undefined;
  const message = safeMessage(details.message, `Request failed with status ${status}.`);
  const mapped = serverCode ? SERVER_CODE_MAP[serverCode] : undefined;
  const base = { status, ...(serverCode ? { serverCode } : {}), ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) };

  if (mapped) {
    return new OnusSyncError(mapped.code, message, { ...base, retryable: mapped.retryable ?? false });
  }

  if (status === 401) return new OnusSyncError('SESSION_EXPIRED', message, base);
  if (status === 404) return new OnusSyncError('NOT_FOUND', message, base);
  if (status === 409) return new OnusSyncError('CONFLICT', message, base);
  if (status === 429) return new OnusSyncError('RATE_LIMITED', message, { ...base, retryable: true });
  if (status === 502 || status === 503 || status === 504) return new OnusSyncError('SERVER_ERROR', message, { ...base, retryable: true });
  if (status >= 500) return new OnusSyncError('SERVER_ERROR', message, base);
  if (status === 400) return new OnusSyncError('VALIDATION_ERROR', message, base);

  return new OnusSyncError('UNKNOWN', message, base);
}

/** Server errors that mean the business or app cannot currently be served; they are not the device's fault. */
export const SERVICE_UNAVAILABLE_CODES: readonly OnusSyncErrorCode[] = [
  'APP_DISABLED',
  'TENANT_SUSPENDED',
  'SUBSCRIPTION_INACTIVE',
  'MAINTENANCE',
];
