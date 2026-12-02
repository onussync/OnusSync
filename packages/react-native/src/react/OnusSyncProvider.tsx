import { useEffect, useMemo, type ReactNode } from 'react';
import { OnusSyncClient } from '../client';
import type { OnusSyncConfig } from '../config';
import { OnusSyncError } from '../errors';
import { OnusSyncContext, type OnusSyncContextValue } from './context';

export interface OnusSyncProviderProps {
  /** Configuration for a client the provider creates. Read once; changing it later has no effect. */
  config?: OnusSyncConfig;
  /** Use an existing client instead (for example one created outside React). */
  client?: OnusSyncClient;
  /** Register/authenticate on mount. Default true. Initialization errors are exposed by `useOnusSync`. */
  autoInitialize?: boolean;
  children?: ReactNode;
}

/** Provides one `OnusSyncClient` to the tree and (by default) initializes it on mount. */
export function OnusSyncProvider({ config, client: providedClient, autoInitialize = true, children }: OnusSyncProviderProps) {
  const value = useMemo<OnusSyncContextValue>(() => {
    if (providedClient) return { client: providedClient, configError: null };

    try {
      if (!config) throw new OnusSyncError('INVALID_CONFIG', 'OnusSyncProvider needs either config or client.');
      return { client: new OnusSyncClient(config), configError: null };
    } catch (error) {
      // Invalid configuration must not crash the host app's render; it is reported through the hook.
      return { client: null, configError: error instanceof OnusSyncError ? error : new OnusSyncError('INVALID_CONFIG', 'Invalid configuration.') };
    }
    // The client is created once per provider instance by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providedClient]);

  const { client } = value;

  useEffect(() => {
    if (!client || !autoInitialize) return;

    // Failures are recorded in client state and reported through onError; nothing to rethrow here.
    client.initialize().catch(() => undefined);
  }, [client, autoInitialize]);

  return <OnusSyncContext.Provider value={value}>{children}</OnusSyncContext.Provider>;
}
