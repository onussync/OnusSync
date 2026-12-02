import { OnusSyncError } from '../errors';
import type { PushMessaging, PushPermission, RemoteNotificationMessage } from './types';

// Default FCM bridge: `@react-native-firebase/messaging` (modular API, v22+) plus React Native's own
// `PermissionsAndroid`. Both are loaded lazily, so apps that never enable push do not need them.
//
// Why two libraries: on Android, React Native Firebase deliberately does NOT show the Android 13+
// notification prompt (its `requestPermission()` just resolves "authorized"), so the runtime
// POST_NOTIFICATIONS permission is requested here through `PermissionsAndroid`.
//
// Message `data` is passed through unvalidated; the SDK validates it in `parseNotificationData`.

// Provided by Metro at runtime; the SDK's tsconfig deliberately loads no ambient types.
declare const require: (id: string) => unknown;

type Unsubscribe = () => void;
type MessageListener = (message: RemoteNotificationMessage) => unknown;

/** The subset of `@react-native-firebase/messaging`'s modular API the SDK uses. */
export interface FirebaseMessagingModule {
  getMessaging(): unknown;
  getToken(messaging: unknown): Promise<string>;
  deleteToken(messaging: unknown): Promise<void>;
  onTokenRefresh(messaging: unknown, listener: (token: string) => unknown): Unsubscribe;
  onMessage(messaging: unknown, listener: MessageListener): Unsubscribe;
  onNotificationOpenedApp(messaging: unknown, listener: MessageListener): Unsubscribe;
  getInitialNotification(messaging: unknown): Promise<RemoteNotificationMessage | null>;
  /** On Android this is `NotificationManagerCompat.areNotificationsEnabled()`: 1 enabled, 0 disabled. */
  hasPermission(messaging: unknown): Promise<number>;
}

/** The Android 13+ runtime-permission bridge (React Native's `PermissionsAndroid` by default). */
export interface AndroidPermissionBridge {
  /** Android API level, for example 34. */
  apiLevel: number;
  check(): Promise<boolean>;
  request(): Promise<'granted' | 'denied' | 'never_ask_again'>;
}

const POST_NOTIFICATIONS = 'android.permission.POST_NOTIFICATIONS';
/** POST_NOTIFICATIONS exists (and is a runtime permission) from Android 13. */
const RUNTIME_PERMISSION_API_LEVEL = 33;
const TOKEN_UNAVAILABLE = 'PUSH_UNAVAILABLE';

function loadFirebase(): FirebaseMessagingModule {
  try {
    return require('@react-native-firebase/messaging') as FirebaseMessagingModule;
  } catch (cause) {
    throw new OnusSyncError(
      TOKEN_UNAVAILABLE,
      'Push notifications need @react-native-firebase/app and @react-native-firebase/messaging. Install them or pass config.pushMessaging.',
      { cause },
    );
  }
}

function loadAndroidPermissions(): AndroidPermissionBridge {
  let native: {
    Platform: { OS: string; Version: number | string };
    PermissionsAndroid: { check(permission: string): Promise<boolean>; request(permission: string): Promise<string> };
  };

  try {
    native = require('react-native') as typeof native;
  } catch (cause) {
    throw new OnusSyncError(TOKEN_UNAVAILABLE, 'React Native is not available, so notification permission cannot be checked.', { cause });
  }

  const { Platform, PermissionsAndroid } = native;

  if (Platform.OS !== 'android') {
    throw new OnusSyncError('UNSUPPORTED_PLATFORM', 'OnusSync push notifications support Android only.');
  }

  return {
    apiLevel: Number(Platform.Version),
    check: () => PermissionsAndroid.check(POST_NOTIFICATIONS),
    request: async () => {
      const result = await PermissionsAndroid.request(POST_NOTIFICATIONS);
      return result === 'granted' ? 'granted' : result === 'never_ask_again' ? 'never_ask_again' : 'denied';
    },
  };
}

/** Create the default FCM bridge. The arguments are for tests. */
export function createFirebaseMessaging(
  dependencies: { firebase?: FirebaseMessagingModule; permissions?: AndroidPermissionBridge; ensureChannel?: () => Promise<void> } = {},
): PushMessaging {
  const firebase = () => dependencies.firebase ?? loadFirebase();
  const permissions = () => dependencies.permissions ?? loadAndroidPermissions();
  const messaging = () => firebase().getMessaging();

  /**
   * Android 13+: granted once POST_NOTIFICATIONS is granted. Not granted is reported as
   * `undetermined` because Android cannot tell "never asked" from "denied" without prompting;
   * `requestPermission()` is what returns `denied`. Before 13 there is no prompt, only the user's
   * system-settings switch, which `hasPermission` reflects.
   */
  const currentPermission = async (): Promise<PushPermission> => {
    const bridge = permissions();

    if (bridge.apiLevel >= RUNTIME_PERMISSION_API_LEVEL) {
      return (await bridge.check()) && (await firebase().hasPermission(messaging())) === 1 ? 'granted' : 'undetermined';
    }

    return (await firebase().hasPermission(messaging())) === 1 ? 'granted' : 'denied';
  };

  return {
    getPermission: currentPermission,

    async requestPermission() {
      const bridge = permissions();

      if (bridge.apiLevel < RUNTIME_PERMISSION_API_LEVEL || (await currentPermission()) === 'granted') {
        return currentPermission();
      }

      const result = await bridge.request();

      return result === 'granted' && (await currentPermission()) === 'granted' ? 'granted' : 'denied';
    },

    getToken: async () => firebase().getToken(messaging()),
    deleteToken: async () => firebase().deleteToken(messaging()),
    onTokenRefresh: (listener) => firebase().onTokenRefresh(messaging(), listener),
    onForegroundMessage: (listener) => firebase().onMessage(messaging(), (message) => listener(message)),
    onNotificationOpened: (listener) => firebase().onNotificationOpenedApp(messaging(), (message) => listener(message)),
    getInitialNotification: async () => firebase().getInitialNotification(messaging()),
    ...(dependencies.ensureChannel ? { ensureChannel: dependencies.ensureChannel } : {}),
  };
}
