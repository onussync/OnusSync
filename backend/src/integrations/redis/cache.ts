import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { getRedisClient, withRedisTimeout, type ManagedRedisClient } from './redis.js';

export const MAX_CACHE_PAYLOAD_BYTES = 65_536;
export const MAX_CACHE_TTL_SECONDS = 86_400;

const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export interface NodeCacheScope {
  businessId: string;
  namespace: string;
  version: string;
  key: string;
}

export interface CacheClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { EX?: number; NX?: boolean }): Promise<string | null>;
  del(keys: string | string[]): Promise<number>;
  unlink(keys: string | string[]): Promise<number>;
  scan(cursor: string, options?: { MATCH?: string; COUNT?: number }): Promise<{ cursor: string; keys: string[] }>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

function assertSafeSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT_PATTERN.test(value)) {
    throw new Error(`Invalid cache ${label} segment.`);
  }
  return value;
}

export function buildNodeCacheKey(scope: NodeCacheScope, prefix: string = env.redisKeyPrefix): string {
  const safePrefix = assertSafeSegment(prefix, 'prefix');
  const safeBusinessId = assertSafeSegment(scope.businessId, 'businessId');
  const safeNamespace = assertSafeSegment(scope.namespace, 'namespace');
  const safeVersion = assertSafeSegment(scope.version, 'version');
  const safeKey = assertSafeSegment(scope.key, 'key');
  return `${safePrefix}:node:v1:t:${safeBusinessId}:${safeNamespace}:${safeVersion}:${safeKey}`;
}

export function buildNodeCachePrefix(
  scope: Omit<NodeCacheScope, 'key'>,
  prefix: string = env.redisKeyPrefix,
): string {
  const safePrefix = assertSafeSegment(prefix, 'prefix');
  const safeBusinessId = assertSafeSegment(scope.businessId, 'businessId');
  const safeNamespace = assertSafeSegment(scope.namespace, 'namespace');
  const safeVersion = assertSafeSegment(scope.version, 'version');
  return `${safePrefix}:node:v1:t:${safeBusinessId}:${safeNamespace}:${safeVersion}:`;
}

function defaultClientAdapter(client: ManagedRedisClient): CacheClientLike {
  return {
    get: (key) => withRedisTimeout(client.get(key)),
    set: (key, value, options) => withRedisTimeout(client.set(key, value, options)),
    del: (keys) => withRedisTimeout(client.del(keys)),
    unlink: (keys) => withRedisTimeout(client.unlink(keys)),
    scan: (cursor, options) => withRedisTimeout(client.scan(cursor, options)),
    eval: (script, options) => withRedisTimeout(client.eval(script, options)),
  };
}

export class ScopedRedisCache {
  private readonly getAdapter: () => Promise<CacheClientLike | null>;
  private readonly keyPrefix: string;

  constructor(options?: {
    getAdapter?: () => Promise<CacheClientLike | null>;
    keyPrefix?: string;
  }) {
    this.getAdapter =
      options?.getAdapter ??
      (async () => {
        const client = await getRedisClient();
        return client ? defaultClientAdapter(client) : null;
      });
    this.keyPrefix = options?.keyPrefix ?? env.redisKeyPrefix;
  }

  async getJson<T>(
    scope: NodeCacheScope,
    validator: (value: unknown) => T | null,
  ): Promise<T | null> {
    const key = buildNodeCacheKey(scope, this.keyPrefix);
    try {
      const adapter = await this.getAdapter();
      if (!adapter) {
        return null;
      }
      const raw = await adapter.get(key);
      if (raw === null) {
        return null;
      }
      if (Buffer.byteLength(raw, 'utf8') > MAX_CACHE_PAYLOAD_BYTES) {
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      return validator(parsed);
    } catch {
      return null;
    }
  }

  async setJson(
    scope: NodeCacheScope,
    value: unknown,
    ttlSeconds: number,
  ): Promise<boolean> {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_CACHE_TTL_SECONDS) {
      return false;
    }

    const key = buildNodeCacheKey(scope, this.keyPrefix);
    let serialized: string;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return false;
    }

    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_CACHE_PAYLOAD_BYTES) {
      return false;
    }

    try {
      const adapter = await this.getAdapter();
      if (!adapter) {
        return false;
      }
      const result = await adapter.set(key, serialized, { EX: ttlSeconds });
      return result === 'OK';
    } catch {
      return false;
    }
  }

  async deleteKey(scope: NodeCacheScope): Promise<boolean> {
    const key = buildNodeCacheKey(scope, this.keyPrefix);
    try {
      const adapter = await this.getAdapter();
      if (!adapter) {
        return false;
      }
      await adapter.del(key);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Non-blocking prefix invalidation using SCAN + UNLINK (never KEYS, FLUSHDB, or FLUSHALL).
   */
  async invalidatePrefix(scope: Omit<NodeCacheScope, 'key'>, maxIterations: number = 100): Promise<number> {
    const pattern = `${buildNodeCachePrefix(scope, this.keyPrefix)}*`;
    try {
      const adapter = await this.getAdapter();
      if (!adapter) {
        return 0;
      }
      let cursor = '0';
      let deleted = 0;
      let iterations = 0;
      do {
        const page = await adapter.scan(cursor, { MATCH: pattern, COUNT: 100 });
        cursor = page.cursor;
        if (page.keys.length > 0) {
          deleted += await adapter.unlink(page.keys);
        }
        iterations += 1;
      } while (cursor !== '0' && iterations < maxIterations);
      return deleted;
    } catch {
      return 0;
    }
  }

  async acquireLock(
    scope: NodeCacheScope,
    ttlSeconds: number,
  ): Promise<{ acquired: boolean; ownerToken: string }> {
    const ownerToken = randomUUID();
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 300) {
      return { acquired: false, ownerToken };
    }
    const key = buildNodeCacheKey(scope, this.keyPrefix);
    try {
      const adapter = await this.getAdapter();
      if (!adapter) {
        return { acquired: false, ownerToken };
      }
      const result = await adapter.set(key, ownerToken, { EX: ttlSeconds, NX: true });
      return { acquired: result === 'OK', ownerToken };
    } catch {
      return { acquired: false, ownerToken };
    }
  }

  async releaseLock(scope: NodeCacheScope, ownerToken: string): Promise<boolean> {
    const key = buildNodeCacheKey(scope, this.keyPrefix);
    try {
      const adapter = await this.getAdapter();
      if (!adapter) {
        return false;
      }
      const removed = await adapter.eval(RELEASE_LOCK_LUA, {
        keys: [key],
        arguments: [ownerToken],
      });
      return Number(removed) === 1;
    } catch {
      return false;
    }
  }
}

export const scopedRedisCache = new ScopedRedisCache();
