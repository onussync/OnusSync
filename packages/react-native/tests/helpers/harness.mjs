import { OnusSyncClient } from '../../dist/index.js';
import { createFakeBackend } from './fake-backend.mjs';
import { createFakePush } from './fake-push.mjs';
import { createFakeSecurity } from './fake-security.mjs';

export const BASE_URL = 'https://api.onussync.test';

/** A client wired to the fake backend and fake Keystore, with instant (recorded) backoff sleeps. */
export function createHarness(options = {}) {
  const backend = options.backend ?? createFakeBackend(options.backendOptions);
  const security = options.security ?? createFakeSecurity(options.securityOptions);
  const push = createFakePush(options.pushOptions);
  const sleeps = [];
  const events = [];
  const record = (name) => (info) => events.push({ name, info });

  function makeClient(overrides = {}) {
    return new OnusSyncClient(
      {
        publicAppId: backend.app.publicAppId,
        baseUrl: BASE_URL,
        fetch: backend.fetch,
        security,
        pushMessaging: push.messaging,
        deepLinkScheme: 'shopapp',
        retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 },
        callbacks: {
          onStateChange: record('state'),
          onDeviceRegistered: record('deviceRegistered'),
          onSessionStarted: record('sessionStarted'),
          onSessionRefreshed: record('sessionRefreshed'),
          onSessionEnded: record('sessionEnded'),
          onIdentityChanged: record('identityChanged'),
          onError: record('error'),
          onRetry: record('retry'),
          onNotificationReceived: record('notificationReceived'),
          onNotificationOpened: record('notificationOpened'),
          onPushTokenRegistered: record('pushTokenRegistered'),
          onPushPermissionChanged: record('pushPermissionChanged'),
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

  return { backend, security, push, sleeps, events, makeClient, client: makeClient() };
}

export const eventNames = (events) => events.map((e) => e.name).filter((n) => n !== 'state');

export async function rejectsWithCode(promise, code) {
  try {
    await promise;
  } catch (error) {
    if (error?.code === code) return error;
    throw new Error(`Expected OnusSyncError ${code} but got ${error?.code ?? error}: ${error?.message}`, { cause: error });
  }
  throw new Error(`Expected rejection with ${code}, but the call succeeded.`);
}
