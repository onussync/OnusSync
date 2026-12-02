import { createContext } from 'react';
import type { OnusSyncClient } from '../client';
import type { OnusSyncError } from '../errors';

export interface OnusSyncContextValue {
  /** Null only when the configuration was invalid; see `configError`. */
  client: OnusSyncClient | null;
  configError: OnusSyncError | null;
}

export const OnusSyncContext = createContext<OnusSyncContextValue | null>(null);
