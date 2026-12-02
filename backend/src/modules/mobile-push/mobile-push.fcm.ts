import { createSign } from 'node:crypto';
import type { FcmSendResult, FcmSender, PushEventType, PushMessage } from './mobile-push.types.js';

// Firebase Cloud Messaging HTTP v1 sender. Authenticates with a server-held service account (an
// OAuth2 JWT-bearer exchange; no Firebase SDK dependency) and never logs or returns the token,
// the service account, or Google's response bodies.

const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_FCM_BASE_URL = 'https://fcm.googleapis.com';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const REQUEST_TIMEOUT_MS = 8000;

/** Android notification channel the SDK creates; it must match NOTIFICATION_CHANNEL_ID in the SDK. */
export const NOTIFICATION_CHANNEL_ID = 'onussync_conversations';
export const PUSH_CONTRACT_VERSION = '1';

// Generic, fixed text. A notification never carries a prompt, a message, contact details, or
// anything else about the customer; the app fetches the real data through authenticated APIs.
const GENERIC_TEXT: Record<PushEventType, { title: string; body: string }> = {
  handoff_reply: { title: 'New reply', body: 'You have a new reply. Open the app to read it.' },
  handoff_status: { title: 'Conversation update', body: 'Your conversation has been updated.' },
  conversation_update: { title: 'Conversation update', body: 'Your conversation has been updated.' },
};

/** The exact FCM message for one delivery. Exported so tests can assert nothing sensitive is in it. */
export function buildFcmMessage(message: PushMessage): { message: Record<string, unknown> } {
  const text = GENERIC_TEXT[message.eventType];

  return {
    message: {
      token: message.token,
      notification: { title: text.title, body: text.body },
      // FCM data values must be strings. Identifiers only.
      data: { onussync: PUSH_CONTRACT_VERSION, type: message.eventType, conversationId: message.conversationId },
      android: {
        priority: 'HIGH',
        ttl: '86400s',
        // One slot per conversation: a newer notification replaces the older one on the device.
        collapse_key: message.conversationId,
        notification: { channel_id: NOTIFICATION_CHANNEL_ID, tag: message.conversationId },
      },
    },
  };
}

interface GoogleErrorBody {
  error?: { status?: string; message?: string; details?: Array<{ errorCode?: string }> };
}

/** Map FCM's response to what the worker does next. Pure, so retry/cleanup rules are unit tested. */
export function classifyFcmResponse(httpStatus: number, body: GoogleErrorBody | null, retryAfterHeader: string | null): FcmSendResult {
  if (httpStatus >= 200 && httpStatus < 300) return { outcome: 'sent' };

  const status = body?.error?.status ?? '';
  const detail = body?.error?.details?.find((item) => typeof item.errorCode === 'string')?.errorCode ?? '';
  const retryAfter = retryAfterHeader && /^\d{1,6}$/.test(retryAfterHeader) ? Number(retryAfterHeader) : null;

  // The registration token is gone or was never valid for this sender: stop using it.
  if (detail === 'UNREGISTERED' || status === 'NOT_FOUND' || httpStatus === 404) {
    return { outcome: 'invalid_token', code: 'fcm_unregistered' };
  }
  if (detail === 'SENDER_ID_MISMATCH') return { outcome: 'invalid_token', code: 'fcm_sender_mismatch' };
  if (status === 'INVALID_ARGUMENT' && /registration token/i.test(body?.error?.message ?? '')) {
    return { outcome: 'invalid_token', code: 'fcm_invalid_token' };
  }

  // Transient: quota, overload, server error, or an auth hiccup (the access token is re-minted).
  if (httpStatus === 429 || httpStatus === 401 || httpStatus >= 500 || detail === 'QUOTA_EXCEEDED' || status === 'UNAVAILABLE') {
    return { outcome: 'retryable', code: httpStatus === 429 ? 'fcm_rate_limited' : 'fcm_unavailable', retryAfterSeconds: retryAfter };
  }

  return { outcome: 'permanent', code: 'fcm_rejected' };
}

export interface FcmSenderOptions {
  projectId: string;
  serviceAccount: { clientEmail: string; privateKey: string };
  /** Overridable so tests can point the real client at a local mock instead of Google. */
  tokenUrl?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

export function createFcmSender(options: FcmSenderOptions): FcmSender {
  const tokenUrl = options.tokenUrl ?? DEFAULT_TOKEN_URL;
  const baseUrl = options.baseUrl ?? DEFAULT_FCM_BASE_URL;
  const doFetch = options.fetchFn ?? fetch;
  let cached: { value: string; expiresAtMs: number } | null = null;

  async function accessToken(): Promise<string> {
    if (cached && cached.expiresAtMs - 60_000 > Date.now()) return cached.value;

    const now = Math.floor(Date.now() / 1000);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: options.serviceAccount.clientEmail, scope: FCM_SCOPE, aud: tokenUrl, iat: now, exp: now + 3600,
    })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(options.serviceAccount.privateKey).toString('base64url');
    const response = await doFetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };

    if (!response.ok || typeof body.access_token !== 'string') throw new Error('fcm_auth_failed');

    cached = { value: body.access_token, expiresAtMs: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
    return cached.value;
  }

  return {
    async send(message) {
      try {
        const token = await accessToken();
        const response = await doFetch(`${baseUrl}/v1/projects/${encodeURIComponent(options.projectId)}/messages:send`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(buildFcmMessage(message)),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const body = (await response.json().catch(() => null)) as GoogleErrorBody | null;

        // A 401 means the cached access token went stale: drop it so the retry mints a fresh one.
        if (response.status === 401) cached = null;

        return classifyFcmResponse(response.status, body, response.headers.get('retry-after'));
      } catch {
        // Network failure, timeout, or token exchange failure: all transient from our side.
        return { outcome: 'retryable', code: 'fcm_network_error', retryAfterSeconds: null };
      }
    },
  };
}
