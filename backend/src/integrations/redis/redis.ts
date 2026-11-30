import { createClient } from 'redis';
import { env } from '../../config/env.js';
import { HttpError } from '../../utils/http-error.js';

const MAX_RECONNECT_ATTEMPTS = 5;
const MAX_RECONNECT_DELAY_MS = 1000;
const RECONNECT_COOLDOWN_MS = 2000;

export function buildManagedRedisClient(options: {
  url: string;
  connectTimeoutMs: number;
}) {
  const client = createClient({
    url: options.url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: options.connectTimeoutMs,
      reconnectStrategy(retries: number) {
        if (retries > MAX_RECONNECT_ATTEMPTS) {
          return new Error('Redis reconnect limit reached.');
        }
        return Math.min(retries * 100, MAX_RECONNECT_DELAY_MS);
      },
    },
  });

  // Never log connection strings, credentials, or internal hosts.
  client.on('error', () => {
    console.error('Redis client error.');
  });

  return client;
}

export type ManagedRedisClient = ReturnType<typeof buildManagedRedisClient>;

let sharedClient: ManagedRedisClient | null = null;
let connectPromise: Promise<ManagedRedisClient> | null = null;
let closingPromise: Promise<void> | null = null;
let lastConnectFailureAt = 0;

export function isRedisEnabled(): boolean {
  return env.redisEnabled && env.redisUrl !== null;
}

export async function getRedisClient(): Promise<ManagedRedisClient | null> {
  if (!isRedisEnabled() || env.redisUrl === null || closingPromise !== null) {
    return null;
  }

  if (sharedClient !== null && sharedClient.isReady) {
    return sharedClient;
  }

  // If a previous client was closed after exhausting its bounded reconnects,
  // discard it so recovery can create a fresh client after the cooldown.
  if (sharedClient !== null && !sharedClient.isOpen) {
    sharedClient = null;
  }

  if (connectPromise !== null) {
    return connectPromise;
  }

  if (lastConnectFailureAt > 0 && Date.now() - lastConnectFailureAt < RECONNECT_COOLDOWN_MS) {
    return null;
  }

  const client =
    sharedClient ??
    buildManagedRedisClient({
      url: env.redisUrl,
      connectTimeoutMs: env.redisConnectTimeoutMs,
    });
  sharedClient = client;

  connectPromise = (async () => {
    try {
      if (!client.isOpen) {
        await client.connect();
      }
      lastConnectFailureAt = 0;
      return client;
    } catch (error) {
      lastConnectFailureAt = Date.now();
      if (!client.isOpen) {
        sharedClient = null;
      }
      throw error;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export async function withRedisTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Redis command timed out.'));
        }, env.redisCommandTimeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function checkRedisReadiness(): Promise<'ready' | 'disabled'> {
  if (!isRedisEnabled()) {
    return 'disabled';
  }

  try {
    const client = await getRedisClient();
    if (!client) {
      throw new Error('Redis client unavailable.');
    }
    const pong = await withRedisTimeout(client.ping());
    if (pong !== 'PONG') {
      throw new Error('Unexpected Redis PING response.');
    }
    return 'ready';
  } catch {
    throw new HttpError(503, 'REDIS_UNAVAILABLE', 'Redis is unavailable.');
  }
}

export async function closeRedisClient(): Promise<void> {
  if (closingPromise !== null) {
    return closingPromise;
  }

  closingPromise = (async () => {
    const client = sharedClient;
    sharedClient = null;
    connectPromise = null;

    if (!client) {
      return;
    }

    try {
      if (client.isOpen) {
        await client.quit();
      }
    } catch {
      client.destroy();
    }
  })();

  return closingPromise;
}

export function resetRedisClientForTests(): void {
  sharedClient = null;
  connectPromise = null;
  closingPromise = null;
  lastConnectFailureAt = 0;
}
