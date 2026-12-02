/** Stable, app-facing error codes. Branch on `error.code`, never on message text. */
export type OnusSyncErrorCode =
  // Setup
  | 'INVALID_CONFIG'
  | 'NOT_INITIALIZED'
  | 'STORAGE_ERROR'
  // Transport & connectivity
  | 'OFFLINE'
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
  // Session & origin
  | 'SESSION_REQUIRED'
  | 'SESSION_EXPIRED'
  | 'ORIGIN_DENIED'
  // Service availability (tenant/app state decided by the server)
  | 'APP_DISABLED'
  | 'APP_NOT_FOUND'
  | 'TENANT_SUSPENDED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'PLAN_LIMIT_REACHED'
  // Conversations
  | 'CONVERSATION_CLOSED'
  | 'MESSAGE_LIMIT_REACHED'
  | 'ASSISTANT_UNAVAILABLE'
  | 'REQUEST_IN_PROGRESS'
  | 'HANDOFF_ALREADY_ACCEPTED'
  | 'NOT_IN_HANDOFF'
  | 'UNKNOWN';

export interface OnusSyncErrorInit {
  status?: number;
  serverCode?: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
  cause?: unknown;
}

/** The single error type thrown by the SDK. It never contains tokens or request bodies. */
export class OnusSyncError extends Error {
  readonly code: OnusSyncErrorCode;
  readonly status: number | undefined;
  readonly serverCode: string | undefined;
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

const SERVER_CODE_MAP: Record<string, Mapping> = {
  WEB_SESSION_REQUIRED: { code: 'SESSION_REQUIRED' },
  WEB_SESSION_INVALID: { code: 'SESSION_EXPIRED' },
  WEB_SESSION_EXPIRED: { code: 'SESSION_EXPIRED' },
  WEB_REFRESH_TOKEN_INVALID: { code: 'SESSION_EXPIRED' },
  WEB_ORIGIN_DENIED: { code: 'ORIGIN_DENIED' },
  WEB_APP_DISABLED: { code: 'APP_DISABLED' },
  WEB_APP_NOT_FOUND: { code: 'APP_NOT_FOUND' },
  WEB_ASSISTANT_UNAVAILABLE: { code: 'ASSISTANT_UNAVAILABLE' },
  TENANT_SUSPENDED: { code: 'TENANT_SUSPENDED' },
  SUBSCRIPTION_INACTIVE: { code: 'SUBSCRIPTION_INACTIVE' },
  PLAN_AI_REQUEST_LIMIT_EXCEEDED: { code: 'PLAN_LIMIT_REACHED' },
  PLAN_AI_TOKEN_LIMIT_EXCEEDED: { code: 'PLAN_LIMIT_REACHED' },
  PLATFORM_MAINTENANCE: { code: 'MAINTENANCE', retryable: true },
  RATE_LIMIT_EXCEEDED: { code: 'RATE_LIMITED', retryable: true },
  VALIDATION_ERROR: { code: 'VALIDATION_ERROR' },
  CONVERSATION_NOT_FOUND: { code: 'NOT_FOUND' },
  CONVERSATION_CLOSED: { code: 'CONVERSATION_CLOSED' },
  CONVERSATION_MESSAGE_LIMIT_REACHED: { code: 'MESSAGE_LIMIT_REACHED' },
  CONVERSATION_NOT_IN_HANDOFF: { code: 'NOT_IN_HANDOFF' },
  AI_REQUEST_IN_PROGRESS: { code: 'REQUEST_IN_PROGRESS', retryable: true },
  IDEMPOTENCY_KEY_CONFLICT: { code: 'CONFLICT' },
  IDEMPOTENCY_KEY_REQUIRED: { code: 'VALIDATION_ERROR' },
  HANDOFF_NOT_PENDING: { code: 'CONFLICT' },
  HANDOFF_ALREADY_ACCEPTED: { code: 'HANDOFF_ALREADY_ACCEPTED' },
  DATABASE_UNAVAILABLE: { code: 'SERVER_ERROR', retryable: true },
};

const MAX_MESSAGE_LENGTH = 300;

function safeMessage(message: unknown, fallback: string): string {
  return typeof message === 'string' && message.length > 0 ? message.slice(0, MAX_MESSAGE_LENGTH) : fallback;
}

/** Build an SDK error from a non-2xx API response. `body` is untrusted JSON. */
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
  if (status === 403) return new OnusSyncError('ORIGIN_DENIED', message, base);
  if (status === 404) return new OnusSyncError('NOT_FOUND', message, base);
  if (status === 409) return new OnusSyncError('CONFLICT', message, base);
  if (status === 429) return new OnusSyncError('RATE_LIMITED', message, { ...base, retryable: true });
  if (status === 502 || status === 503 || status === 504) return new OnusSyncError('SERVER_ERROR', message, { ...base, retryable: true });
  if (status >= 500) return new OnusSyncError('SERVER_ERROR', message, base);
  if (status === 400) return new OnusSyncError('VALIDATION_ERROR', message, base);

  return new OnusSyncError('UNKNOWN', message, base);
}
