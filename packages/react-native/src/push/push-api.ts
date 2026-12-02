import type { OnusSyncClient } from '../client';
import { OnusSyncError } from '../errors';
import { parsePushPreferences, parsePushRegistration, parseRegisterResult } from '../api/schemas';
import { createFirebaseMessaging } from './firebase-messaging';
import { parseNotificationData } from './notification';
import type {
  OnusNotification,
  PushEnableOptions,
  PushEnableResult,
  PushEvent,
  PushMessaging,
  PushPermission,
  PushPreferences,
  PushRegistrationStatus,
  RemoteNotificationMessage,
} from './types';

const MAX_HANDLED_IDS = 50;

type Listener = (notification: OnusNotification) => void;

/**
 * Android push notifications (Mobile 11): permission, FCM registration with the OnusSync backend,
 * token refresh sync, and notification received/opened events. Reached as `client.push`.
 *
 * Security model: the FCM token goes to OnusSync only over the authenticated session (the server
 * binds it to the verified device, never to a client-supplied tenant or customer) and is kept in
 * memory only: Firebase owns the persistent copy, and nothing is written to AsyncStorage.
 * Notifications carry no message text; use `client.conversations` to fetch real content.
 */
export class PushApi {
  private messaging: PushMessaging | null;
  private enabled = false;
  private subscriptions: Array<() => void> = [];
  private readonly listeners: Record<PushEvent, Set<Listener>> = { received: new Set(), opened: new Set() };
  private readonly handledIds: string[] = [];
  private listening = false;
  /** Serializes registrations so a refresh racing an enable cannot interleave. */
  private queue: Promise<unknown> = Promise.resolve();
  /** A token the server has not accepted yet (offline, rate limited); retried by `sync()`. */
  private pendingToken: string | null = null;
  private lastPermission: PushPermission | null = null;

  constructor(
    private readonly client: OnusSyncClient,
    messaging: PushMessaging | undefined,
    private readonly deepLinkScheme: string | null,
  ) {
    this.messaging = messaging ?? null;
  }

  /** True between a successful `enable()` and `disable()`, logout, or device reset. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  // ---- Permission -----------------------------------------------------------------------------

  getPermission(): Promise<PushPermission> {
    return this.bridge().getPermission();
  }

  /** Show the Android 13+ permission prompt. Earlier Android versions resolve `granted` immediately. */
  async requestPermission(): Promise<PushPermission> {
    return this.notePermission(await this.bridge().requestPermission());
  }

  // ---- Enable / disable -----------------------------------------------------------------------

  /**
   * Ask for permission (unless disabled), fetch the FCM token and register it for this device.
   * Declining the permission is a normal outcome, not an error: you get `permission_denied`, no
   * token is requested, and nothing is sent to the server.
   */
  async enable(options: PushEnableOptions = {}): Promise<PushEnableResult> {
    const messaging = this.bridge();
    let permission = await messaging.getPermission();

    if (permission !== 'granted' && options.requestPermission !== false) {
      permission = await messaging.requestPermission();
    }

    this.notePermission(permission);

    if (permission !== 'granted') {
      return { status: 'permission_denied', permission };
    }

    await messaging.ensureChannel?.();

    const token = await this.fetchToken(messaging);
    const registered = await this.register(token, options.preferences, options.appVersionName);

    this.enabled = true;
    this.pendingToken = null;
    await this.listen();

    return { status: 'enabled', preferences: registered };
  }

  /**
   * Stop notifications for this device: remove the token from OnusSync, invalidate it with FCM, and
   * stop listening. The conversation session stays signed in.
   */
  async disable(): Promise<void> {
    const wasEnabled = this.enabled;

    this.enabled = false;
    this.pendingToken = null;
    this.stopListening();

    try {
      await this.client.authed({ method: 'DELETE', path: '/push/token', retry: 'safe', parse: () => undefined });
    } catch (error) {
      // Re-arm so the caller can retry; a token that is still registered must not look disabled.
      this.enabled = wasEnabled;
      throw error;
    }

    await this.deleteLocalToken();
  }

  /** Server-side registration status (never includes the token). */
  getRegistration(): Promise<PushRegistrationStatus> {
    return this.client.authed({ method: 'GET', path: '/push/token', retry: 'safe', parse: parsePushRegistration });
  }

  async setPreferences(preferences: Partial<PushPreferences>): Promise<PushPreferences> {
    if (typeof preferences !== 'object' || preferences === null || Object.keys(preferences).length === 0) {
      throw new OnusSyncError('VALIDATION_ERROR', 'Provide at least one preference.');
    }

    return this.client.authed({
      method: 'PATCH',
      path: '/push/preferences',
      body: preferences,
      retry: 'safe',
      parse: parsePushPreferences,
    });
  }

  /**
   * Re-check permission and re-register the current token. Call it when the app returns to the
   * foreground; the SDK also calls it when a session starts. It recovers from a server that removed
   * the token (FCM rejected it), a failed refresh sync, and a permission revoked in system settings.
   * No-op unless push is enabled.
   */
  async sync(): Promise<void> {
    if (!this.enabled) return;

    const messaging = this.bridge();
    const permission = this.notePermission(await messaging.getPermission());

    if (permission !== 'granted') {
      // Notifications were switched off in system settings: stop pretending, and tell the server.
      await this.disable();
      return;
    }

    await this.register(this.pendingToken ?? (await this.fetchToken(messaging)));
    this.pendingToken = null;
  }

  // ---- Events ---------------------------------------------------------------------------------

  /**
   * Subscribe to `received` (foreground) or `opened` (user tapped a notification, including the one
   * that cold-started the app). Returns an unsubscribe function. Also available as the
   * `onNotificationReceived`/`onNotificationOpened` config callbacks.
   */
  subscribe(event: PushEvent, listener: Listener): () => void {
    this.listeners[event].add(listener);
    return () => {
      this.listeners[event].delete(listener);
    };
  }

  /**
   * Start delivering notification events without registering a token: foreground messages, taps on
   * notifications while the app is in the background, and the notification that launched the app.
   * Safe to call repeatedly. `enable()` calls it, so you only need it directly to handle taps on
   * notifications that arrived before push was enabled in this launch.
   */
  async listen(): Promise<void> {
    if (this.listening) return;

    const messaging = this.bridge();

    this.listening = true;
    this.subscriptions.push(
      messaging.onForegroundMessage((message) => this.dispatch('received', message, true)),
      messaging.onNotificationOpened((message) => this.dispatch('opened', message, false)),
      messaging.onTokenRefresh((token) => {
        void this.handleTokenRefresh(token);
      }),
    );

    // A notification tap that launched the app from the killed state.
    this.dispatch('opened', await messaging.getInitialNotification(), false);
  }

  // ---- Lifecycle hooks used by the client -------------------------------------------------------

  /** @internal The session ended (logout, reset, revoked): forget the token so the next user gets a new one. */
  async handleSessionEnded(): Promise<void> {
    const wasActive = this.enabled || this.listening;

    this.enabled = false;
    this.pendingToken = null;
    this.stopListening();

    if (wasActive) await this.deleteLocalToken();
  }

  /** @internal A new session started; make sure the server still has this device's token. */
  handleSessionStarted(): void {
    if (this.enabled) {
      this.sync().catch(() => undefined);
    }
  }

  // ---- Internals ------------------------------------------------------------------------------

  private bridge(): PushMessaging {
    this.messaging ??= createFirebaseMessaging();
    return this.messaging;
  }

  private notePermission(permission: PushPermission): PushPermission {
    if (permission !== this.lastPermission) {
      this.lastPermission = permission;
      this.client.callback((cb) => cb.onPushPermissionChanged?.({ permission }));
    }
    return permission;
  }

  private async fetchToken(messaging: PushMessaging): Promise<string> {
    try {
      const token = await messaging.getToken();

      if (typeof token !== 'string' || token.length < 20) throw new Error('empty token');

      return token;
    } catch (cause) {
      throw new OnusSyncError('PUSH_UNAVAILABLE', 'Could not obtain a push token from Firebase Cloud Messaging.', {
        retryable: true,
        cause,
      });
    }
  }

  /** PUT the token. Serialized, so concurrent refreshes register in order. */
  private register(token: string, preferences?: Partial<PushPreferences>, appVersionName?: string): Promise<PushPreferences> {
    const run = async (): Promise<PushPreferences> => {
      const result = await this.client.authed({
        method: 'PUT',
        path: '/push/token',
        body: {
          token,
          ...(appVersionName !== undefined ? { appVersionName } : {}),
          ...(preferences && Object.keys(preferences).length > 0 ? { preferences } : {}),
        },
        // Re-registering the same token is a harmless update, so transient failures may retry.
        retry: 'safe',
        parse: parseRegisterResult,
      });

      this.client.callback((cb) => cb.onPushTokenRegistered?.({ outcome: result.status }));
      return result.preferences;
    };
    const next = this.queue.then(run, run);

    this.queue = next.catch(() => undefined);
    return next;
  }

  private async handleTokenRefresh(token: string): Promise<void> {
    if (!this.enabled) return;

    try {
      await this.register(token);
      this.pendingToken = null;
    } catch {
      // Offline or throttled: keep it and let `sync()` (foreground, session start) retry. The
      // failure itself was already reported through onError by the client.
      this.pendingToken = token;
    }
  }

  private dispatch(event: PushEvent, message: RemoteNotificationMessage | null | undefined, foreground: boolean): void {
    const notification = parseNotificationData(message, { deepLinkScheme: this.deepLinkScheme, foreground });

    if (!notification) return;

    // The same tap can be reported twice (initial notification and opened-app); handle it once.
    const id = message?.messageId;

    if (event === 'opened' && typeof id === 'string') {
      if (this.handledIds.includes(id)) return;
      this.handledIds.push(id);
      if (this.handledIds.length > MAX_HANDLED_IDS) this.handledIds.shift();
    }

    for (const listener of [...this.listeners[event]]) {
      try {
        listener(notification);
      } catch {
        // A throwing listener never breaks delivery to the others.
      }
    }

    this.client.callback((cb) => (event === 'received' ? cb.onNotificationReceived?.(notification) : cb.onNotificationOpened?.(notification)));
  }

  private stopListening(): void {
    for (const unsubscribe of this.subscriptions.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // already gone
      }
    }
    this.listening = false;
  }

  private async deleteLocalToken(): Promise<void> {
    try {
      await this.bridge().deleteToken();
    } catch {
      // Best effort: the server already dropped the registration.
    }
  }
}
