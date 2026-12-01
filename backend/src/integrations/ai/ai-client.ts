import { env } from '../../config/env.js';
import { normalizeRequestId } from '../../middlewares/request-id.js';
import { HttpError } from '../../utils/http-error.js';
import { createInternalServiceToken } from './ai-auth.js';
import {
  AI_CONTRACT_VERSION,
  buildDelegationClaims,
  validateAiRespondRequest,
  validateAiRespondResponse,
  type AiRespondRequest,
  type AiRespondResponse,
  type AiResumeRequest,
} from './ai-contract.js';

export interface AiHealthResponse {
  status: 'ok';
}

export type AiRespondInput = Omit<AiRespondRequest, 'contractVersion' | 'deadlineAtMs' | 'requestId'> & {
  requestId?: string;
};

export interface AiRespondCallOptions {
  timeoutMs?: number;
}

function resolveBoundedTimeoutMs(requestedTimeoutMs?: number): number {
  if (requestedTimeoutMs === undefined) {
    return env.aiServiceTimeoutMs;
  }

  if (!Number.isInteger(requestedTimeoutMs) || requestedTimeoutMs < 1) {
    throw new HttpError(400, 'AI_CONTRACT_VALIDATION_ERROR', 'timeoutMs must be a positive integer.');
  }

  return Math.min(requestedTimeoutMs, env.aiServiceTimeoutMs);
}

async function fetchAiJson(
  path: string,
  options: {
    method: 'GET' | 'POST' | 'DELETE';
    token: string;
    requestId?: string;
    timeoutMs: number;
    body?: string;
    extraHeaders?: Record<string, string>;
  },
): Promise<unknown> {
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  let response: Response | undefined;
  let failureKind: 'auth' | 'delegation' | 'timeout' | 'rate_limit' | 'unavailable' | 'service_error' | undefined;

  try {
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${options.token}`,
      ...options.extraHeaders,
    };

    if (options.requestId) {
      headers['x-request-id'] = options.requestId;
    }

    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const requestInit: RequestInit = {
      method: options.method,
      headers,
      signal: timeoutSignal,
      // Internal service calls must never follow redirects to another destination.
      redirect: 'manual',
    };

    if (options.body !== undefined) {
      requestInit.body = options.body;
    }

    response = await fetch(`${env.aiServiceUrl}${path}`, requestInit);

    if (response.status === 401) {
      failureKind = 'auth';
      await response.body?.cancel();
      console.error('AI service rejected internal authentication.', {
        statusCode: response.status,
        requestId: options.requestId,
      });
      throw new Error('AI service authentication failed.');
    }

    if (response.status === 403) {
      failureKind = 'delegation';
      await response.body?.cancel();
      console.error('AI service rejected scoped authorization.', {
        statusCode: response.status,
        requestId: options.requestId,
      });
      throw new Error('AI service rejected request authorization.');
    }

    if (response.status === 429) {
      failureKind = 'rate_limit';
      await response.body?.cancel();
      throw new Error('AI provider rate limit exceeded.');
    }

    if (response.status === 504) {
      failureKind = 'timeout';
      await response.body?.cancel();
      throw new Error('AI service deadline exceeded.');
    }

    // The AI service answers 502 when the model provider fails (for example Gemini 500/503
    // "overloaded") and 503 when one of its own dependencies is unavailable. Both are transient
    // upstream outages, not contract violations, and are reported as retryable unavailability.
    if (response.status === 502 || response.status === 503) {
      failureKind = 'unavailable';
      await response.body?.cancel();
      console.error('AI service reported an upstream outage.', {
        statusCode: response.status,
        requestId: options.requestId,
      });
      throw new Error('AI service upstream unavailable.');
    }

    // An unexpected AI service failure: kept distinct from both outages and contract violations.
    if (response.status === 500) {
      failureKind = 'service_error';
      await response.body?.cancel();
      console.error('AI service failed unexpectedly.', {
        statusCode: response.status,
        requestId: options.requestId,
      });
      throw new Error('AI service internal error.');
    }

    const contentType = response.headers.get('content-type')
      ?.split(';')[0]?.trim().toLowerCase();

    if (response.status !== 200 || contentType !== 'application/json') {
      await response.body?.cancel();
      throw new Error('Invalid AI service response.');
    }

    return (await response.json()) as unknown;
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    if (timeoutSignal.aborted || failureKind === 'timeout') {
      throw new HttpError(504, 'AI_SERVICE_TIMEOUT', 'AI service request timed out.');
    }

    if (failureKind === 'rate_limit') {
      throw new HttpError(429, 'AI_RATE_LIMITED', 'AI provider rate limit exceeded. Please try again later.');
    }

    if (failureKind === 'auth') {
      throw new HttpError(502, 'AI_SERVICE_AUTH_FAILED', 'AI service authentication failed.');
    }

    if (failureKind === 'delegation') {
      throw new HttpError(502, 'AI_SERVICE_DELEGATION_REJECTED', 'AI service rejected request authorization.');
    }

    if (failureKind === 'unavailable') {
      throw new HttpError(503, 'AI_SERVICE_UNAVAILABLE', 'AI service is unavailable.');
    }

    if (failureKind === 'service_error') {
      throw new HttpError(502, 'AI_SERVICE_ERROR', 'AI service failed to process the request.');
    }

    if (response) {
      throw new HttpError(502, 'AI_SERVICE_INVALID_RESPONSE', 'AI service returned an invalid response.');
    }

    throw new HttpError(503, 'AI_SERVICE_UNAVAILABLE', 'AI service is unavailable.');
  }
}

export async function getAiHealth(requestId?: string): Promise<AiHealthResponse> {
  const correlationId = requestId ? normalizeRequestId(requestId) : undefined;
  const body = await fetchAiJson('/api/v1/internal/health', {
    method: 'GET',
    token: createInternalServiceToken('ai:health'),
    timeoutMs: env.aiServiceTimeoutMs,
    ...(correlationId ? { requestId: correlationId } : {}),
  });

  if (
    typeof body !== 'object' || body === null || Array.isArray(body) ||
    !('status' in body) || body.status !== 'ok'
  ) {
    throw new HttpError(502, 'AI_SERVICE_INVALID_RESPONSE', 'AI service returned an invalid response.');
  }

  // Return only the agreed contract; do not forward arbitrary upstream fields.
  return { status: 'ok' };
}

let cachedRuntimeFingerprint: { value: string; expiresAt: number } | null = null;

export async function getAiRuntimeFingerprint(requestId?: string): Promise<string | null> {
  const now = Date.now();
  if (cachedRuntimeFingerprint && cachedRuntimeFingerprint.expiresAt > now) {
    return cachedRuntimeFingerprint.value;
  }

  try {
    const token = createInternalServiceToken('ai:health');
    const body = await fetchAiJson('/api/v1/internal/health', {
      method: 'GET',
      token,
      ...(requestId !== undefined ? { requestId } : {}),
      timeoutMs: Math.min(env.aiServiceTimeoutMs, 1500),
    });

    if (
      typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) &&
      'runtimeFingerprint' in body &&
      typeof body.runtimeFingerprint === 'string' &&
      /^[A-Za-z0-9._-]{1,64}$/.test(body.runtimeFingerprint)
    ) {
      cachedRuntimeFingerprint = {
        value: body.runtimeFingerprint,
        expiresAt: now + 5000,
      };
      return body.runtimeFingerprint;
    }
  } catch {
    // Return null so callers bypass exact cache when AI runtime config cannot be verified.
  }

  return null;
}

export async function requestAiResponse(
  input: AiRespondInput,
  options?: AiRespondCallOptions,
): Promise<AiRespondResponse> {
  const timeoutMs = resolveBoundedTimeoutMs(options?.timeoutMs);
  const requestId = normalizeRequestId(input.requestId);
  const deadlineAtMs = Date.now() + timeoutMs;

  const validatedRequest = validateAiRespondRequest({
    ...input,
    contractVersion: AI_CONTRACT_VERSION,
    requestId,
    deadlineAtMs,
  });

  const delegation = buildDelegationClaims(validatedRequest);
  const token = createInternalServiceToken('ai:respond', {
    delegation,
    maxTtlSeconds: Math.max(1, Math.ceil(timeoutMs / 1000)),
  });

  const rawBody = await fetchAiJson('/api/v1/internal/respond', {
    method: 'POST',
    token,
    requestId,
    timeoutMs,
    body: JSON.stringify(validatedRequest),
    extraHeaders: {
      'x-request-deadline-ms': String(deadlineAtMs),
    },
  });

  try {
    return validateAiRespondResponse(rawBody, requestId);
  } catch {
    throw new HttpError(502, 'AI_SERVICE_INVALID_RESPONSE', 'AI service returned an invalid response.');
  }
}

export interface AiRetrieveCallInput {
  businessId: string;
  allowedKnowledgeScopes: Array<'public' | 'staff_only'>;
  locationIds: string[] | null;
  includeBusinessWide: boolean;
  query: string;
  topK?: number | undefined;
  scoreThreshold?: number | undefined;
  requestId?: string | undefined;
  timeoutMs?: number | undefined;
}

export async function requestAiRetrieve(input: AiRetrieveCallInput): Promise<Record<string, unknown>> {
  const timeoutMs = resolveBoundedTimeoutMs(input.timeoutMs);
  const requestId = normalizeRequestId(input.requestId);
  const deadlineAtMs = Date.now() + timeoutMs;

  const token = createInternalServiceToken('ai:retrieve', {
    maxTtlSeconds: Math.max(1, Math.ceil(timeoutMs / 1000)),
  });

  const payload: Record<string, unknown> = {
    requestId,
    businessId: input.businessId,
    allowedKnowledgeScopes: input.allowedKnowledgeScopes,
    locationIds: input.locationIds,
    includeBusinessWide: input.includeBusinessWide,
    query: input.query,
    deadlineAtMs,
  };
  if (input.topK !== undefined) {
    payload.topK = input.topK;
  }
  if (input.scoreThreshold !== undefined) {
    payload.scoreThreshold = input.scoreThreshold;
  }

  const rawBody = await fetchAiJson('/api/v1/internal/retrieve', {
    method: 'POST',
    token,
    requestId,
    timeoutMs,
    body: JSON.stringify(payload),
    extraHeaders: {
      'x-request-deadline-ms': String(deadlineAtMs),
    },
  });

  if (
    typeof rawBody !== 'object' ||
    rawBody === null ||
    Array.isArray(rawBody) ||
    !Array.isArray((rawBody as Record<string, unknown>).results)
  ) {
    throw new HttpError(502, 'AI_SERVICE_INVALID_RESPONSE', 'AI service returned an invalid response.');
  }

  return rawBody as Record<string, unknown>;
}

export async function requestAiResume(
  input: Omit<AiResumeRequest, 'contractVersion' | 'deadlineAtMs' | 'requestId'> & { requestId?: string },
  options: AiRespondCallOptions = {},
): Promise<AiRespondResponse> {
  const timeoutMs = resolveBoundedTimeoutMs(options.timeoutMs);
  const requestId = normalizeRequestId(input.requestId);
  const deadlineAtMs = Date.now() + timeoutMs;

  const validatedRequest: AiResumeRequest = {
    contractVersion: AI_CONTRACT_VERSION,
    requestId,
    deadlineAtMs,
    scope: input.scope,
    assistant: input.assistant,
    threadId: input.threadId,
    workflowRunId: input.workflowRunId,
    interruptId: input.interruptId,
    actionVersion: input.actionVersion,
    decision: input.decision,
    approvalId: input.approvalId,
    bookingId: input.bookingId,
    bookingStatus: input.bookingStatus,
    reason: input.reason,
  };

  const token = createInternalServiceToken('ai:respond:resume', {
    delegation: buildDelegationClaims(validatedRequest as unknown as AiRespondRequest),
  });

  const payload = await fetchAiJson('/api/v1/internal/respond/resume', {
    method: 'POST',
    token,
    requestId,
    timeoutMs,
    body: JSON.stringify(validatedRequest),
    extraHeaders: {
      'x-request-deadline-ms': String(deadlineAtMs),
    },
  });

  return validateAiRespondResponse(payload, requestId);
}

export async function deleteAiConversationCheckpoints(
  businessId: string,
  conversationId: string,
  requestId?: string,
): Promise<void> {
  const token = createInternalServiceToken('ai:checkpoints:delete');
  await fetchAiJson(
    `/api/v1/internal/checkpoints/threads/${encodeURIComponent(businessId)}/${encodeURIComponent(conversationId)}`,
    {
      method: 'DELETE',
      token,
      ...(requestId ? { requestId } : {}),
      timeoutMs: env.aiServiceTimeoutMs,
    },
  );
}
