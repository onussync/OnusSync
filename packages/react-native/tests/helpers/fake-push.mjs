import { randomBytes } from 'node:crypto';

/**
 * A scriptable stand-in for the FCM bridge (`PushMessaging`). It is NOT Firebase: no network, no
 * device. It models the contract the SDK relies on: permission states, token issue/rotation/
 * deletion, and foreground/tap/cold-start message delivery.
 */
export function createFakePush(options = {}) {
  const state = {
    permission: options.permission ?? 'undetermined',
    /** What the system prompt resolves to when the SDK asks. */
    promptResult: options.promptResult ?? 'granted',
    token: null,
    initial: options.initial ?? null,
    getTokenError: null,
  };
  const calls = { getPermission: 0, requestPermission: 0, getToken: 0, deleteToken: 0, ensureChannel: 0 };
  const refreshListeners = new Set();
  const foregroundListeners = new Set();
  const openedListeners = new Set();
  const newToken = () => `${randomBytes(8).toString('hex')}:APA91b${randomBytes(40).toString('base64url')}`;

  const messaging = {
    async getPermission() {
      calls.getPermission += 1;
      return state.permission;
    },
    async requestPermission() {
      calls.requestPermission += 1;
      if (state.permission === 'undetermined') state.permission = state.promptResult;
      return state.permission;
    },
    async getToken() {
      calls.getToken += 1;
      if (state.getTokenError) throw state.getTokenError;
      state.token ??= newToken();
      return state.token;
    },
    async deleteToken() {
      calls.deleteToken += 1;
      state.token = null;
    },
    onTokenRefresh(listener) {
      refreshListeners.add(listener);
      return () => refreshListeners.delete(listener);
    },
    onForegroundMessage(listener) {
      foregroundListeners.add(listener);
      return () => foregroundListeners.delete(listener);
    },
    onNotificationOpened(listener) {
      openedListeners.add(listener);
      return () => openedListeners.delete(listener);
    },
    async getInitialNotification() {
      return state.initial;
    },
    async ensureChannel() {
      calls.ensureChannel += 1;
    },
  };

  return {
    messaging,
    state,
    calls,
    listenerCounts: () => ({ refresh: refreshListeners.size, foreground: foregroundListeners.size, opened: openedListeners.size }),
    /** FCM rotates the token and notifies the app. */
    rotateToken() {
      state.token = newToken();
      for (const listener of [...refreshListeners]) listener(state.token);
      return state.token;
    },
    emitForeground: (message) => foregroundListeners.forEach((listener) => listener(message)),
    emitOpened: (message) => openedListeners.forEach((listener) => listener(message)),
  };
}
