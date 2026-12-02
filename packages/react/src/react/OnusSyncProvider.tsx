import { useEffect, useMemo, type ReactNode } from 'react';
import { OnusSyncClient } from '../client.js';
import type { OnusSyncConfig } from '../config.js';
import { OnusSyncError } from '../errors.js';
import { OnusSyncContext, type OnusSyncContextValue } from './context.js';

export interface OnusSyncProviderProps {
  /** Configuration for a client the provider creates. */
  config?: OnusSyncConfig;
  /** Use an existing client instead (for example one created outside React). */
  client?: OnusSyncClient;
  /** Create/resume a web session on mount. Default true. */
  autoInitialize?: boolean;
  /** Revoke the server session when the provider unmounts. Default false. */
  logoutOnUnmount?: boolean;
  children?: ReactNode;
}

/** Provides one `OnusSyncClient` to the React tree and manages initialization and cleanup. */
export function OnusSyncProvider({
  config,
  client: providedClient,
  autoInitialize = true,
  logoutOnUnmount = false,
  children,
}: OnusSyncProviderProps) {
  const value = useMemo<OnusSyncContextValue>(() => {
    if (providedClient) return { client: providedClient, configError: null };

    try {
      if (!config) {
        throw new OnusSyncError('INVALID_CONFIG', 'OnusSyncProvider needs either config or client.');
      }
      return { client: new OnusSyncClient(config), configError: null };
    } catch (error) {
      return {
        client: null,
        configError: error instanceof OnusSyncError ? error : new OnusSyncError('INVALID_CONFIG', 'Invalid configuration.'),
      };
    }
    // Re-create client only if providedClient changes or publicAppId/baseUrl changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providedClient, config?.publicAppId, config?.baseUrl]);

  const { client } = value;
  const ownsClient = !providedClient && client !== null;

  useEffect(() => {
    if (!client || !autoInitialize) return;
    client.initialize().catch(() => undefined);
  }, [client, autoInitialize]);

  useEffect(() => {
    if (!client) return;
    return () => {
      if (logoutOnUnmount) {
        client.logout().catch(() => undefined);
      }
      if (ownsClient) {
        client.destroy();
      }
    };
  }, [client, ownsClient, logoutOnUnmount]);

  return <OnusSyncContext.Provider value={value}>{children}</OnusSyncContext.Provider>;
}
