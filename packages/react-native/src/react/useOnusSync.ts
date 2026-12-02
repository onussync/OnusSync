import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { LogoutOptions, OnusSyncClient } from '../client';
import { OnusSyncError } from '../errors';
import type { IdentityAssertionProvider, IdentityLinkResult, OnusSyncState } from '../types';
import { OnusSyncContext } from './context';

export interface UseOnusSync {
  /** The underlying client, or null if the configuration was invalid (see `error`). */
  client: OnusSyncClient | null;
  state: OnusSyncState;
  isReady: boolean;
  isInitializing: boolean;
  /** Linked to a verified customer? Null until known. */
  isIdentified: boolean | null;
  error: OnusSyncError | null;
  /** (Re)run initialization, for example from a "Retry" button after `status === 'error'`. */
  initialize: () => Promise<OnusSyncState>;
  linkCustomer: (provider: IdentityAssertionProvider) => Promise<IdentityLinkResult>;
  unlinkCustomer: () => Promise<void>;
  logout: (options?: LogoutOptions) => Promise<void>;
  logoutAll: (options?: LogoutOptions) => Promise<number>;
  resetDevice: () => Promise<void>;
}

const NO_CLIENT_STATE: OnusSyncState = {
  status: 'error',
  deviceRegistered: false,
  hasSession: false,
  identified: null,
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
      isIdentified: state.identified,
      error: client ? state.error : configError,
      initialize: async () => requireClient().initialize(),
      linkCustomer: async (provider) => requireClient().identity.link(provider),
      unlinkCustomer: async () => {
        await requireClient().identity.unlink();
      },
      logout: async (options) => requireClient().logout(options),
      logoutAll: async (options) => requireClient().logoutAll(options),
      resetDevice: async () => requireClient().resetDevice(),
    }),
    [client, configError, requireClient, state],
  );
}
