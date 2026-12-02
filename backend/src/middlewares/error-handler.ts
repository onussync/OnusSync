import type { NextFunction, Request, Response } from 'express';
import type { ApiErrorResponse } from '../types/api.js';
import { HttpError } from '../utils/http-error.js';

type SecurityEventType =
  | 'auth.login_failed'
  | 'auth.login_blocked'
  | 'auth.session_invalid'
  | 'security.permission_denied'
  | 'security.rate_limited'
  | 'mobile.installation_registered'
  | 'mobile.installation_rejected'
  | 'mobile.session_created'
  | 'mobile.session_rejected'
  | 'mobile.session_refreshed'
  | 'mobile.refresh_reuse_detected'
  | 'mobile.session_revoked'
  | 'mobile.conversation_created'
  | 'mobile.conversation_denied'
  | 'mobile.message_rejected'
  | 'mobile.handoff_requested'
  | 'mobile.identity_linked'
  | 'mobile.identity_unlinked'
  | 'mobile.identity_rejected'
  | 'web.origin_denied'
  | 'web.session_created'
  | 'web.session_refreshed'
  | 'web.refresh_reuse_detected'
  | 'web.session_logged_out'
  | 'web.conversation_created'
  | 'web.conversation_denied'
  | 'api.error';

interface SecurityEventInput {
  eventType: SecurityEventType;
  severity: 'info' | 'warning' | 'critical';
  businessId?: string | null | undefined;
  actorUserId?: string | null | undefined;
  requestId?: string | null | undefined;
  metadata?: Record<string, string | number | boolean | null>;
}

const SAFE_SECURITY_METADATA_KEYS: Record<SecurityEventType, readonly string[]> = {
  'auth.login_failed': [],
  'auth.login_blocked': ['lockoutScopes'],
  'auth.session_invalid': [],
  'security.permission_denied': ['errorCode', 'role'],
  'security.rate_limited': ['policy', 'limit'],
  'mobile.installation_registered': [],
  'mobile.installation_rejected': ['errorCode'],
  'mobile.session_created': [],
  'mobile.session_rejected': ['errorCode'],
  'mobile.session_refreshed': [],
  'mobile.refresh_reuse_detected': [],
  'mobile.session_revoked': [],
  'mobile.conversation_created': [],
  'mobile.conversation_denied': ['errorCode'],
  'mobile.message_rejected': ['errorCode'],
  'mobile.handoff_requested': [],
  'mobile.identity_linked': [],
  'mobile.identity_unlinked': [],
  'mobile.identity_rejected': ['errorCode'],
  'web.origin_denied': ['errorCode'],
  'web.session_created': [],
  'web.session_refreshed': ['replayed'],
  'web.refresh_reuse_detected': [],
  'web.session_logged_out': [],
  'web.conversation_created': [],
  'web.conversation_denied': ['errorCode'],
  'api.error': ['method', 'statusCode', 'errorCode', 'errorName'],
};

const SAFE_ERROR_NAMES = new Set([
  'AbortError', 'AggregateError', 'Error', 'EvalError', 'FetchError', 'HttpError',
  'RangeError', 'ReferenceError', 'SyntaxError', 'TimeoutError', 'TypeError', 'URIError',
]);

function getSafeErrorName(error: unknown): string {
  if (!(error instanceof Error) || !SAFE_ERROR_NAMES.has(error.name)) return 'Error';
  return error.name;
}

export function logSecurityEvent(event: SecurityEventInput): void {
  const metadata: Record<string, string | number | boolean | null> = {};
  for (const key of SAFE_SECURITY_METADATA_KEYS[event.eventType]) {
    const value = event.metadata?.[key];
    if (typeof value === 'string' && value.length <= 100) {
      if (key === 'method' && /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/.test(value)) metadata[key] = value;
      else if (key === 'role' && (value === 'owner' || value === 'operator')) metadata[key] = value;
      else if (key === 'errorName' && SAFE_ERROR_NAMES.has(value)) metadata[key] = value;
      else if (key === 'policy' && /^[A-Za-z0-9._:-]{1,64}$/.test(value)) metadata[key] = value;
      else if (key === 'errorCode' && /^[A-Z][A-Z0-9_]{0,99}$/.test(value)) metadata[key] = value;
    }
    else if (typeof value === 'number' && Number.isFinite(value)) metadata[key] = value;
    else if (typeof value === 'boolean' || value === null) metadata[key] = value;
  }
  console.info(JSON.stringify({
    type: 'security_event',
    eventType: event.eventType,
    severity: event.severity,
    requestId: event.requestId && /^[A-Za-z0-9._-]{8,64}$/.test(event.requestId) ? event.requestId : null,
    businessId: event.businessId && /^[0-9a-f-]{36}$/i.test(event.businessId) ? event.businessId : null,
    actorUserId: event.actorUserId && /^[0-9a-f-]{36}$/i.test(event.actorUserId) ? event.actorUserId : null,
    occurredAt: new Date().toISOString(),
    metadata,
  }));
}

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response<ApiErrorResponse>,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    logSecurityEvent({
      eventType: 'api.error',
      severity: 'critical',
      businessId: req.tenant?.businessId,
      actorUserId: req.auth?.user.id,
      requestId: req.requestId,
      metadata: {
        method: req.method,
        statusCode: res.statusCode >= 500 ? res.statusCode : 500,
        errorCode: 'INTERNAL_SERVER_ERROR',
        errorName: getSafeErrorName(error),
      },
    });
    console.error('Unhandled request error after response started.', {
      name: getSafeErrorName(error),
      requestId: req.requestId,
    });
    // Avoid Express's default error handler, which can print the raw exception stack.
    res.destroy();
    return;
  }

  let statusCode = 500;
  let code = 'INTERNAL_SERVER_ERROR';
  let message = 'An unexpected error occurred.';

  if (error instanceof HttpError) {
    ({ statusCode, code, message } = error);

    if (error.headers) {
      for (const [name, value] of Object.entries(error.headers)) {
        res.setHeader(name, value);
      }
    }
  } else if (typeof error === 'object' && error !== null && 'type' in error) {
    // Parser messages can include request content; return fixed safe messages.
    switch (error.type) {
      case 'entity.parse.failed':
        statusCode = 400;
        code = 'INVALID_JSON';
        message = 'Request body must contain valid JSON.';
        break;
      case 'entity.too.large':
        statusCode = 413;
        code = 'PAYLOAD_TOO_LARGE';
        message = 'JSON request body exceeds the size limit.';
        break;
      case 'charset.unsupported':
      case 'encoding.unsupported':
        statusCode = 415;
        code = 'UNSUPPORTED_ENCODING';
        message = 'Request body encoding is not supported.';
        break;
      case 'request.aborted':
      case 'request.size.invalid':
        statusCode = 400;
        code = 'INVALID_REQUEST_BODY';
        message = 'Request body is incomplete or invalid.';
        break;
    }
  }

  if (statusCode >= 500) {
    // Do not log arbitrary error messages, request bodies, or credentials.
    logSecurityEvent({
      eventType: 'api.error',
      severity: 'critical',
      businessId: req.tenant?.businessId,
      actorUserId: req.auth?.user.id,
      requestId: req.requestId,
      metadata: {
        method: req.method,
        statusCode,
        errorCode: code,
        errorName: getSafeErrorName(error),
      },
    });
    console.error('Unhandled request error.', {
      name: getSafeErrorName(error),
      requestId: req.requestId,
    });
  }

  res.status(statusCode).json({ error: { code, message } });
}
