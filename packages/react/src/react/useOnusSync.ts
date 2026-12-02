import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { OnusSyncClient } from '../client.js';
import { OnusSyncError } from '../errors.js';
import type { AssistantProfile, OnusSyncState, RemoteUiConfig } from '../types.js';
import { OnusSyncContext } from './context.js';

export interface UseOnusSync {
  /** The underlying client, or null if the configuration was invalid (see `error`). */
  client: OnusSyncClient | null;
  state: OnusSyncState;
  isReady: boolean;
  isInitializing: boolean;
  isExpired: boolean;
  isOffline: boolean;
  assistant: AssistantProfile | null;
  uiConfig: RemoteUiConfig | null;
  error: OnusSyncError | null;
  /** (Re)run initialization, for example after `status === 'error'` or `'expired'`. */
  initialize: () => Promise<OnusSyncState>;
  /** Fetch the latest remote UI configuration for this publicAppId. */
  refreshUiConfig: () => Promise<RemoteUiConfig | null>;
  logout: () => Promise<void>;
}

const NO_CLIENT_STATE: OnusSyncState = {
  status: 'error',
  hasSession: false,
  sessionId: null,
  isOnline: true,
  assistant: null,
  uiConfig: null,
  error: null,
};

const noop = () => () => undefined;

/** Access the OnusSync client and its lifecycle state. Must be used inside `OnusSyncProvider`. */
export function useOnusSync(): UseOnusSync {
  const context = useContext(OnusSyncContext);

  if (!context) {
    throw new Error('useOnusSync must be used inside <OnusSyncProvider>.');
  }

  const { client, configError } = context;
  const state = useSyncExternalStore(
    client ? client.subscribe.bind(client) : noop,
    () => (client ? client.getState() : NO_CLIENT_STATE),
    () => (client ? client.getState() : NO_CLIENT_STATE),
  );

  const requireClient = useCallback((): OnusSyncClient => {
    if (!client) throw configError ?? new OnusSyncError('INVALID_CONFIG', 'OnusSync is not configured.');
    return client;
  }, [client, configError]);

  return useMemo<UseOnusSync>(
    () => ({
      client,
      state,
      isReady: state.status === 'ready',
      isInitializing: state.status === 'initializing',
      isExpired: state.status === 'expired',
      isOffline: state.status === 'offline' || !state.isOnline,
      assistant: state.assistant,
      uiConfig: state.uiConfig,
      error: client ? state.error : configError,
      initialize: async () => requireClient().initialize(),
      refreshUiConfig: async () => requireClient().refreshUiConfig(),
      logout: async () => requireClient().logout(),
    }),
    [client, configError, requireClient, state],
  );
}
