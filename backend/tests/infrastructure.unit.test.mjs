import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  getPlatformInfrastructureHistory,
  getPlatformInfrastructureMetrics,
  getPlatformInfrastructureOverview,
  getPlatformInfrastructureServiceDetail,
  resetInfrastructureCacheForTests,
  sanitizeInfrastructureError,
} from '../dist/modules/platform-admin/infrastructure.service.js';
import {
  validateInfrastructureRefreshQuery,
  validateServiceNameParam,
} from '../dist/modules/platform-admin/infrastructure.validation.js';
import { HttpError } from '../dist/utils/http-error.js';

beforeEach(() => {
  resetInfrastructureCacheForTests();
});

test('infrastructure validation accepts valid refresh flags and service names, rejects invalid ones', () => {
  assert.deepEqual(validateInfrastructureRefreshQuery({}), { refresh: false });
  assert.deepEqual(validateInfrastructureRefreshQuery({ refresh: 'true' }), { refresh: true });
  assert.deepEqual(validateInfrastructureRefreshQuery({ refresh: '1' }), { refresh: true });
  assert.deepEqual(validateInfrastructureRefreshQuery({ refresh: 'false' }), { refresh: false });
  assert.throws(() => validateInfrastructureRefreshQuery({ refresh: 'yes' }), HttpError);

  assert.equal(validateServiceNameParam('postgres'), 'postgres');
  assert.equal(validateServiceNameParam('ai_backend'), 'ai_backend');
  assert.throws(() => validateServiceNameParam('unknown_service'), HttpError);
});

test('sanitizeInfrastructureError strips credentials, URLs, and IP addresses', () => {
  const scrubbed = sanitizeInfrastructureError(
    new Error('Failed connecting to postgres://admin:supersecret@10.0.12.4:5432/onussync?password=abc'),
  );
  assert.equal(scrubbed.includes('supersecret'), false);
  assert.equal(scrubbed.includes('10.0.12.4'), false);
  assert.equal(scrubbed.includes('postgres://'), false);
  assert.equal(scrubbed.includes('abc'), false);

  const timeoutMsg = sanitizeInfrastructureError(new Error('PostgreSQL health check timed out after 3000ms'));
  assert.equal(timeoutMsg, 'Health check timed out.');
});

test('overview reports healthy when core probes pass and keeps gemini/qdrant unknown without fabricating', async () => {
  const overview = await getPlatformInfrastructureOverview({
    deps: {
      checkDatabaseReadiness: async () => {},
      getPostgresPoolStats: () => ({ totalCount: 3, idleCount: 2, waitingCount: 0 }),
      isRedisEnabled: () => false,
      getAiServiceUrl: () => 'http://ai.internal:8000',
      getAiHealth: async () => ({ status: 'ok' }),
      queryDb: async (sql) => {
        if (sql.includes('conversation_messages')) {
          return { rows: [{ recent_count: 14 }] };
        }
        if (sql.includes('vector_cleanup_jobs')) {
          return {
            rows: [{ tracked_collections: 2, pending_cleanup_jobs: 0, failed_cleanup_jobs: 1 }],
          };
        }
        return { rows: [{ active_count: 5 }] };
      },
    },
  });

  assert.equal(overview.overallStatus, 'healthy');
  assert.equal(overview.services.length, 8);

  const pg = overview.services.find((s) => s.name === 'postgres');
  assert.equal(pg?.status, 'healthy');
  assert.equal(pg?.details.poolActive, 1);

  const redis = overview.services.find((s) => s.name === 'redis');
  assert.equal(redis?.status, 'not_configured');
  assert.equal(redis?.responseTimeMs, null);

  const gemini = overview.services.find((s) => s.name === 'gemini');
  assert.equal(gemini?.status, 'unknown');
  assert.equal(gemini?.liveCheckSupported, false);
  assert.equal(gemini?.details.recent24hAssistantMessages, 14);

  const qdrant = overview.services.find((s) => s.name === 'qdrant');
  assert.equal(qdrant?.status, 'unknown');
  assert.equal(qdrant?.details.trackedCollections, 2);
  assert.equal(qdrant?.details.failedCleanupJobs, 1);
});

test('partial failures isolate unhealthy services and degrade/unhealthy overall status accurately', async () => {
  const degradedOverview = await getPlatformInfrastructureOverview({
    deps: {
      checkDatabaseReadiness: async () => {},
      getPostgresPoolStats: () => ({ totalCount: 1, idleCount: 1, waitingCount: 0 }),
      isRedisEnabled: () => true,
      checkRedisReadiness: async () => 'ready',
      getAiServiceUrl: () => 'http://ai.internal:8000',
      getAiHealth: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:8000');
      },
      queryDb: async () => ({ rows: [] }),
    },
  });

  assert.equal(degradedOverview.overallStatus, 'degraded');
  const aiSvc = degradedOverview.services.find((s) => s.name === 'ai_backend');
  assert.equal(aiSvc?.status, 'unhealthy');
  assert.equal(aiSvc?.message.includes('127.0.0.1'), false);

  const unhealthyOverview = await getPlatformInfrastructureOverview({
    deps: {
      checkDatabaseReadiness: async () => {
        throw new Error('postgres://user:pass@10.0.0.5:5432/db failed');
      },
      getPostgresPoolStats: () => ({ totalCount: 0, idleCount: 0, waitingCount: 2 }),
      isRedisEnabled: () => false,
      getAiServiceUrl: () => '',
      queryDb: async () => {
        throw new Error('db down');
      },
    },
  });

  assert.equal(unhealthyOverview.overallStatus, 'unhealthy');
  const pgSvc = unhealthyOverview.services.find((s) => s.name === 'postgres');
  assert.equal(pgSvc?.status, 'unhealthy');
  assert.equal(pgSvc?.message.includes('pass'), false);
});

test('service detail, metrics, and history return expected structures', async () => {
  const deps = {
    checkDatabaseReadiness: async () => {},
    getPostgresPoolStats: () => ({ totalCount: 2, idleCount: 1, waitingCount: 0 }),
    isRedisEnabled: () => false,
    getAiServiceUrl: () => '',
    queryDb: async () => ({ rows: [] }),
  };

  const detail = await getPlatformInfrastructureServiceDetail('backend', { deps });
  assert.equal(detail.name, 'backend');
  assert.equal(detail.status, 'healthy');

  const metrics = await getPlatformInfrastructureMetrics({ deps });
  assert.equal(metrics.database.status, 'healthy');
  assert.equal(metrics.database.pool.max, 10);
  assert.equal(metrics.cache.enabled, false);
  assert.equal(metrics.cache.status, 'not_configured');

  const history = await getPlatformInfrastructureHistory();
  assert.equal(history.available, false);
  assert.deepEqual(history.snapshots, []);
});

