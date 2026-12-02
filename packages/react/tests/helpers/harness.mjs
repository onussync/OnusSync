import { createMemoryStorage, OnusSyncClient } from '../../dist/index.js';
import { createFakeBackend } from './fake-backend.mjs';

export const BASE_URL = 'https://api.onussync.test';

export function createHarness(options = {}) {
  const backend = options.backend ?? createFakeBackend(options.backendOptions);
  const storage = options.storage ?? createMemoryStorage();
  const sleeps = [];
  const events = [];
  const record = (name) => (info) => events.push({ name, info });

  function makeClient(overrides = {}) {
    return new OnusSyncClient(
      {
        publicAppId: backend.app.publicAppId,
        baseUrl: BASE_URL,
        fetch: backend.fetch,
        storage,
        retry: { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 25 },
        callbacks: {
          onStateChange: record('state'),
          onSessionStarted: record('sessionStarted'),
          onSessionRefreshed: record('sessionRefreshed'),
          onSessionExpired: record('sessionExpired'),
          onSessionEnded: record('sessionEnded'),
          onError: record('error'),
          onRetry: record('retry'),
        },
        ...options.config,
        ...overrides,
      },
      {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        now: () => backend.now.value,
      },
    );
  }

  return { backend, storage, sleeps, events, makeClient, client: makeClient() };
}

export async function rejectsWithCode(promise, code) {
  try {
    await promise;
  } catch (error) {
    if (error?.code === code) return error;
    throw new Error(`Expected OnusSyncError ${code} but got ${error?.code ?? error}: ${error?.message}`, { cause: error });
  }
  throw new Error(`Expected rejection with ${code}, but the call succeeded.`);
}
