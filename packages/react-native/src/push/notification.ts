import type { NotificationType, OnusNotification, RemoteNotificationMessage } from './types';

/** Must equal the server's NOTIFICATION_CHANNEL_ID (backend mobile-push.fcm.ts). */
export const NOTIFICATION_CHANNEL_ID = 'onussync_conversations';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES: readonly string[] = ['handoff_reply', 'handoff_status', 'conversation_update'];
const SCHEME = /^[a-z][a-z0-9+.-]{1,31}$/;
// Schemes that would let a notification open arbitrary web or system content.
const FORBIDDEN_SCHEMES = new Set(['http', 'https', 'javascript', 'data', 'file', 'intent', 'content']);
const PATH_PREFIX = 'conversations';

export function isValidDeepLinkScheme(value: string): boolean {
  return SCHEME.test(value) && !FORBIDDEN_SCHEMES.has(value);
}

/** `scheme://conversations/<uuid>` */
export function buildConversationDeepLink(scheme: string, conversationId: string): string {
  if (!isValidDeepLinkScheme(scheme)) throw new Error('Invalid deep link scheme.');
  if (!UUID.test(conversationId)) throw new Error('Invalid conversation ID.');
  return `${scheme}://${PATH_PREFIX}/${conversationId.toLowerCase()}`;
}

/**
 * The conversation ID in a `scheme://conversations/<uuid>` link, or null for anything else. Strict
 * on purpose: a deep link is untrusted input from outside the app. When `scheme` is given the link
 * must use exactly that scheme.
 */
export function parseConversationDeepLink(url: unknown, scheme?: string): string | null {
  if (typeof url !== 'string' || url.length > 200) return null;
  const match = /^([a-z][a-z0-9+.-]*):\/\/conversations\/([0-9a-fA-F-]{36})$/.exec(url);

  if (!match) return null;

  const [, linkScheme, id] = match;

  if (!linkScheme || !id || !UUID.test(id) || !isValidDeepLinkScheme(linkScheme)) return null;
  if (scheme !== undefined && linkScheme !== scheme) return null;

  return id.toLowerCase();
}

/**
 * Validate a push message's data against the OnusSync contract:
 * `{ onussync: '1', type, conversationId }`. Anything else (another library's pushes, a malformed
 * or forged payload) returns null and is ignored.
 */
export function parseNotificationData(
  message: RemoteNotificationMessage | null | undefined,
  options: { deepLinkScheme: string | null; foreground: boolean },
): OnusNotification | null {
  const data = message?.data;

  if (typeof data !== 'object' || data === null) return null;
  if (data.onussync !== '1') return null;

  const { type, conversationId } = data;

  if (typeof type !== 'string' || !TYPES.includes(type)) return null;
  if (typeof conversationId !== 'string' || !UUID.test(conversationId)) return null;

  const id = conversationId.toLowerCase();

  return {
    type: type as NotificationType,
    conversationId: id,
    deepLink: options.deepLinkScheme ? buildConversationDeepLink(options.deepLinkScheme, id) : null,
    foreground: options.foreground,
  };
}
