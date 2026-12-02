import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { OnusSyncError } from '../errors';
import type {
  OnusNotification,
  PushEnableOptions,
  PushEnableResult,
  PushPermission,
  PushPreferences,
} from '../push/types';
import { OnusSyncContext } from './context';

export interface UseOnusPushOptions {
  /** Called when the user taps a notification (background or cold start). Navigate to the conversation here. */
  onOpen?: (notification: OnusNotification) => void;
  /** Called for a notification that arrives while the app is in the foreground. */
  onReceive?: (notification: OnusNotification) => void;
  /**
   * Re-sync the token when the app returns to the foreground. Default true. Pass the `AppState`
   * from react-native (the SDK does not import it, so it stays testable).
   */
  appState?: {
    addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
  };
}

export interface UseOnusPush {
  permission: PushPermission | 'unknown';
  enabled: boolean;
  /** Request permission (when needed), then register for push. `permission_denied` is not an error. */
  enable: (options?: PushEnableOptions) => Promise<PushEnableResult>;
  disable: () => Promise<void>;
  setPreferences: (preferences: Partial<PushPreferences>) => Promise<PushPreferences>;
}

/**
 * Wires push notifications into a component: starts event delivery (including the notification
 * that launched the app), forwards taps to `onOpen`, and re-syncs the token on foreground. Handlers
 * may change between renders without re-subscribing.
 */
export function useOnusPush(options: UseOnusPushOptions = {}): UseOnusPush {
  const context = useContext(OnusSyncContext);

  if (!context) throw new Error('useOnusPush must be used inside <OnusSyncProvider>.');

  const { client, configError } = context;
  const [permission, setPermission] = useState<PushPermission | 'unknown'>('unknown');
  const [enabled, setEnabled] = useState(false);
  const handlers = useRef(options);

  useEffect(() => {
    handlers.current = options;
  });

  const requireClient = useCallback(() => {
    if (!client) throw configError ?? new OnusSyncError('INVALID_CONFIG', 'OnusSync is not configured.');
    return client;
  }, [client, configError]);

  useEffect(() => {
    if (!client) return undefined;

    const push = client.push;
    const offOpened = push.subscribe('opened', (notification) => handlers.current.onOpen?.(notification));
    const offReceived = push.subscribe('received', (notification) => handlers.current.onReceive?.(notification));

    // Delivering events needs no session, so a tap that launched the app is handled immediately.
    // A missing Firebase module is a setup problem the app reports when it calls enable().
    push.listen().catch(() => undefined);
    push.getPermission().then(setPermission, () => undefined);

    const subscription = handlers.current.appState?.addEventListener('change', (state) => {
      if (state === 'active') {
        push.sync().then(() => setEnabled(push.isEnabled), () => undefined);
        push.getPermission().then(setPermission, () => undefined);
      }
    });

    return () => {
      offOpened();
      offReceived();
      subscription?.remove();
    };
  }, [client]);

  const enable = useCallback(
    async (enableOptions?: PushEnableOptions) => {
      const push = requireClient().push;
      const result = await push.enable(enableOptions);

      setPermission(result.status === 'enabled' ? 'granted' : result.permission);
      setEnabled(result.status === 'enabled');
      return result;
    },
    [requireClient],
  );

  const disable = useCallback(async () => {
    await requireClient().push.disable();
    setEnabled(false);
  }, [requireClient]);

  const setPreferences = useCallback((preferences: Partial<PushPreferences>) => requireClient().push.setPreferences(preferences), [requireClient]);

  return { permission, enabled, enable, disable, setPreferences };
}
