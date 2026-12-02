import { createContext } from 'react';
import type { OnusSyncClient } from '../client.js';
import type { OnusSyncError } from '../errors.js';

export interface OnusSyncContextValue {
  client: OnusSyncClient | null;
  configError: OnusSyncError | null;
}

export const OnusSyncContext = createContext<OnusSyncContextValue | null>(null);
