// Push notification types (Mobile 11). The SDK is Android-only and talks to Firebase Cloud
// Messaging through the small `PushMessaging` interface below, so it does not hard-depend on one
// Firebase library and every behavior can be tested without a device.

export type PushPermission = 'granted' | 'denied' | 'undetermined';

export type NotificationType = 'handoff_reply' | 'handoff_status' | 'conversation_update';

/** A push message as delivered by FCM. Only `data` is read, and only after validation. */
export interface RemoteNotificationMessage {
  messageId?: string | undefined;
  data?: Record<string, unknown> | undefined;
}

/**
 * The platform bridge to FCM. The default implementation wraps `@react-native-firebase/messaging`
 * (see `createFirebaseMessaging`); supply your own via `OnusSyncConfig.pushMessaging` to use a
 * different library or a test double.
 */
export interface PushMessaging {
  /** Current notification permission. On Android 13+ this is POST_NOTIFICATIONS; earlier versions are always granted. */
  getPermission(): Promise<PushPermission>;
  /** Show the system permission prompt (Android 13+). Resolves with the resulting state. */
  requestPermission(): Promise<PushPermission>;
  /** The FCM registration token for this installation. */
  getToken(): Promise<string>;
  /** Invalidate the token so the next `getToken()` returns a fresh one (used when a user signs out). */
  deleteToken(): Promise<void>;
  /** FCM rotated the token. Returns an unsubscribe function. */
  onTokenRefresh(listener: (token: string) => void): () => void;
  /** A message arrived while the app is in the foreground (the OS shows no notification). */
  onForegroundMessage(listener: (message: RemoteNotificationMessage) => void): () => void;
  /** The user tapped a notification while the app was in the background. */
  onNotificationOpened(listener: (message: RemoteNotificationMessage) => void): () => void;
  /** The notification that cold-started the app (killed state), if any. */
  getInitialNotification(): Promise<RemoteNotificationMessage | null>;
  /**
   * Optional: create the Android notification channel `NOTIFICATION_CHANNEL_ID` with the importance
   * you want. Without it FCM falls back to its default channel.
   */
  ensureChannel?(): Promise<void>;
}

/**
 * What the SDK tells the app about a notification. It deliberately contains no message text: the
 * push payload never carries any. Fetch the real content with
 * `client.conversations.listMessages(conversationId)`, which is authenticated and ownership-checked.
 */
export interface OnusNotification {
  type: NotificationType;
  /** Untrusted until fetched: the server returns 404 for a conversation this customer does not own. */
  conversationId: string;
  /** `<deepLinkScheme>://conversations/<id>` when `deepLinkScheme` is configured, else null. */
  deepLink: string | null;
  /** True when the message arrived while the app was in the foreground. */
  foreground: boolean;
}

export interface PushPreferences {
  handoffReplies: boolean;
  handoffStatus: boolean;
  conversationUpdates: boolean;
}

export interface PushEnableOptions {
  /** Show the system permission prompt when permission is undetermined. Default true. */
  requestPermission?: boolean;
  /** Initial notification preferences (all on by default). */
  preferences?: Partial<PushPreferences>;
  /** Reported to the server for diagnostics, for example "2.4.1". */
  appVersionName?: string;
}

export type PushEnableResult =
  | { status: 'enabled'; preferences: PushPreferences }
  /** The user declined (or has blocked) notifications. Nothing was sent to the server. */
  | { status: 'permission_denied'; permission: PushPermission };

export interface PushRegistrationStatus {
  registered: boolean;
  preferences: PushPreferences;
  lastRegisteredAt: string | null;
}

export type PushEvent = 'received' | 'opened';
