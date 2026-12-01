import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { env } from '../../config/env.js';
import { getAiHealth } from '../../integrations/ai/ai-client.js';
import { checkDatabaseReadiness, postgresPool } from '../../integrations/database/postgres.js';
import { checkRedisReadiness, isRedisEnabled } from '../../integrations/redis/redis.js';
import { HttpError } from '../../utils/http-error.js';
import type {
  InfrastructureDatabaseMetrics,
  InfrastructureHistoryResponse,
  InfrastructureMetrics,
  InfrastructureOverallStatus,
  InfrastructureOverview,
  InfrastructureProcessMetrics,
  InfrastructureServiceCheckSummary,
  InfrastructureServiceHealth,
  InfrastructureServiceName,
  InfrastructureServiceStatus,
} from './infrastructure.types.js';

export const INFRASTRUCTURE_CACHE_TTL_MS = 10_000;
const PROBE_TIMEOUT_MS = 3_000;
const POSTGRES_POOL_MAX = 10;

export interface InfrastructureProbeDeps {
  checkDatabaseReadiness?: () => Promise<void>;
  getPostgresPoolStats?: () => {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
  };
  isRedisEnabled?: () => boolean;
  checkRedisReadiness?: () => Promise<'ready' | 'disabled'>;
  getAiHealth?: (requestId?: string) => Promise<{ status: string }>;
  getAiServiceUrl?: () => string;
  queryDb?: <T extends Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: T[] }>;
}

const eventLoopMonitor = (() => {
  try {
    const histogram = monitorEventLoopDelay({ resolution: 20 });
    histogram.enable();
    return histogram;
  } catch {
    return null;
  }
})();

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

let overviewCache: CacheEntry<InfrastructureOverview> | null = null;
let metricsCache: CacheEntry<InfrastructureMetrics> | null = null;
let inFlightOverview: Promise<InfrastructureOverview> | null = null;
let inFlightMetrics: Promise<InfrastructureMetrics> | null = null;

export function resetInfrastructureCacheForTests(): void {
  overviewCache = null;
  metricsCache = null;
  inFlightOverview = null;
  inFlightMetrics = null;
}

export function sanitizeInfrastructureError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const normalized = raw.trim();
  if (!normalized) {
    return 'Service check failed.';
  }

  const lower = normalized.toLowerCase();
  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('abort')) {
    return 'Health check timed out.';
  }

  const scrubbed = normalized
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, '[redacted-url]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[redacted-host]')
    .replace(/(password|secret|token|key)=([^\s&]+)/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!scrubbed) {
    return 'Service check failed.';
  }

  return scrubbed.length > 140 ? `${scrubbed.slice(0, 137)}...` : scrubbed;
}

async function withBoundedTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} health check timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function readEventLoopMetrics(): InfrastructureProcessMetrics['eventLoopDelayMs'] {
  if (!eventLoopMonitor) {
    return { mean: null, p95: null, max: null };
  }
  const meanNs = Number(eventLoopMonitor.mean);
  const p95Ns = Number(eventLoopMonitor.percentile(95));
  const maxNs = Number(eventLoopMonitor.max);

  return {
    mean: Number.isFinite(meanNs) && meanNs >= 0 ? roundMs(meanNs / 1e6) : null,
    p95: Number.isFinite(p95Ns) && p95Ns >= 0 ? roundMs(p95Ns / 1e6) : null,
    max: Number.isFinite(maxNs) && maxNs >= 0 ? roundMs(maxNs / 1e6) : null,
  };
}

function defaultQueryDb<T extends Record<string, unknown>>(
  sql: string,
  params?: unknown[],
): Promise<{ rows: T[] }> {
  return postgresPool.query<T>(sql, params);
}

async function probeBackend(checkedAt: string): Promise<InfrastructureServiceHealth> {
  const mem = process.memoryUsage();
  return {
    name: 'backend',
    displayName: 'Node.js Backend',
    category: 'core',
    status: 'healthy',
    configured: true,
    liveCheckSupported: true,
    responseTimeMs: 0,
    checkedAt,
    message: 'API process is running and responsive.',
    details: {
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      memoryRssBytes: mem.rss,
      memoryHeapUsedBytes: mem.heapUsed,
    },
  };
}

async function probePostgres(
  checkedAt: string,
  deps: InfrastructureProbeDeps,
): Promise<{ service: InfrastructureServiceHealth; dbMetrics: InfrastructureDatabaseMetrics }> {
  const checkReadiness = deps.checkDatabaseReadiness ?? checkDatabaseReadiness;
  const getPoolStats =
    deps.getPostgresPoolStats ??
    (() => ({
      totalCount: postgresPool.totalCount,
      idleCount: postgresPool.idleCount,
      waitingCount: postgresPool.waitingCount,
    }));

  const poolStats = getPoolStats();
  const activeCount = Math.max(0, poolStats.totalCount - poolStats.idleCount);
  const poolSnapshot = {
    max: POSTGRES_POOL_MAX,
    totalCount: poolStats.totalCount,
    idleCount: poolStats.idleCount,
    activeCount,
    waitingCount: poolStats.waitingCount,
  };

  const start = performance.now();
  try {
    await withBoundedTimeout(checkReadiness(), PROBE_TIMEOUT_MS, 'PostgreSQL');
    const responseTimeMs = roundMs(performance.now() - start);
    return {
      service: {
        name: 'postgres',
        displayName: 'PostgreSQL Database',
        category: 'core',
        status: 'healthy',
        configured: true,
        liveCheckSupported: true,
        responseTimeMs,
        checkedAt,
        message: 'Database connection pool responded to readiness query.',
        details: {
          poolMax: poolSnapshot.max,
          poolTotal: poolSnapshot.totalCount,
          poolIdle: poolSnapshot.idleCount,
          poolActive: poolSnapshot.activeCount,
          poolWaiting: poolSnapshot.waitingCount,
        },
      },
      dbMetrics: {
        status: 'healthy',
        responseTimeMs,
        pool: poolSnapshot,
      },
    };
  } catch (error) {
    const responseTimeMs = roundMs(performance.now() - start);
    const safeMsg = sanitizeInfrastructureError(error);
    return {
      service: {
        name: 'postgres',
        displayName: 'PostgreSQL Database',
        category: 'core',
        status: 'unhealthy',
        configured: true,
        liveCheckSupported: true,
        responseTimeMs,
        checkedAt,
        message: safeMsg,
        details: {
          poolMax: poolSnapshot.max,
          poolTotal: poolSnapshot.totalCount,
          poolIdle: poolSnapshot.idleCount,
          poolActive: poolSnapshot.activeCount,
          poolWaiting: poolSnapshot.waitingCount,
        },
      },
      dbMetrics: {
        status: 'unhealthy',
        responseTimeMs,
        pool: poolSnapshot,
      },
    };
  }
}

async function probeRedis(
  checkedAt: string,
  deps: InfrastructureProbeDeps,
): Promise<{ service: InfrastructureServiceHealth; cacheStatus: InfrastructureServiceStatus; responseTimeMs: number | null; enabled: boolean }> {
  const redisEnabledFn = deps.isRedisEnabled ?? isRedisEnabled;
  const checkRedisFn = deps.checkRedisReadiness ?? checkRedisReadiness;
  const enabled = redisEnabledFn();

  if (!enabled) {
    return {
      service: {
        name: 'redis',
        displayName: 'Redis Cache',
        category: 'core',
        status: 'not_configured',
        configured: false,
        liveCheckSupported: false,
        responseTimeMs: null,
        checkedAt,
        message: 'Redis is not enabled in this environment.',
        details: {
          enabled: false,
        },
      },
      cacheStatus: 'not_configured',
      responseTimeMs: null,
      enabled: false,
    };
  }

  const start = performance.now();
  try {
    const status = await withBoundedTimeout(checkRedisFn(), PROBE_TIMEOUT_MS, 'Redis');
    const responseTimeMs = roundMs(performance.now() - start);
    if (status === 'ready') {
      return {
        service: {
          name: 'redis',
          displayName: 'Redis Cache',
          category: 'core',
          status: 'healthy',
          configured: true,
          liveCheckSupported: true,
          responseTimeMs,
          checkedAt,
          message: 'Redis PING succeeded.',
          details: { enabled: true },
        },
        cacheStatus: 'healthy',
        responseTimeMs,
        enabled: true,
      };
    }

    return {
      service: {
        name: 'redis',
        displayName: 'Redis Cache',
        category: 'core',
        status: 'degraded',
        configured: true,
        liveCheckSupported: true,
        responseTimeMs,
        checkedAt,
        message: 'Redis reported non-ready status.',
        details: { enabled: true },
      },
      cacheStatus: 'degraded',
      responseTimeMs,
      enabled: true,
    };
  } catch (error) {
    const responseTimeMs = roundMs(performance.now() - start);
    return {
      service: {
        name: 'redis',
        displayName: 'Redis Cache',
        category: 'core',
        status: 'unhealthy',
        configured: true,
        liveCheckSupported: true,
        responseTimeMs,
        checkedAt,
        message: sanitizeInfrastructureError(error),
        details: { enabled: true },
      },
      cacheStatus: 'unhealthy',
      responseTimeMs,
      enabled: true,
    };
  }
}

async function probeAiBackend(
  checkedAt: string,
  deps: InfrastructureProbeDeps,
): Promise<InfrastructureServiceHealth> {
  const aiUrl = (deps.getAiServiceUrl ?? (() => env.aiServiceUrl))().trim();
  const aiHealthFn = deps.getAiHealth ?? getAiHealth;

  if (!aiUrl) {
    return {
      name: 'ai_backend',
      displayName: 'Python AI Backend',
      category: 'ai',
      status: 'not_configured',
      configured: false,
      liveCheckSupported: false,
      responseTimeMs: null,
      checkedAt,
      message: 'AI_SERVICE_URL is not configured.',
      details: { configured: false },
    };
  }

  const start = performance.now();
  const timeoutMs = Math.min(Math.max(500, env.aiServiceTimeoutMs), PROBE_TIMEOUT_MS);
  try {
    const result = await withBoundedTimeout(
      aiHealthFn('platform-infra-check'),
      timeoutMs,
      'AI Backend',
    );
    const responseTimeMs = roundMs(performance.now() - start);
    const isOk = result?.status === 'ok';
    return {
      name: 'ai_backend',
      displayName: 'Python AI Backend',
      category: 'ai',
      status: isOk ? 'healthy' : 'degraded',
      configured: true,
      liveCheckSupported: true,
      responseTimeMs,
      checkedAt,
      message: isOk
        ? 'AI backend internal health endpoint returned ok.'
        : 'AI backend returned non-ok status.',
      details: {
        reportedStatus: result?.status ?? 'unknown',
      },
    };
  } catch (error) {
    const responseTimeMs = roundMs(performance.now() - start);
    return {
      name: 'ai_backend',
      displayName: 'Python AI Backend',
      category: 'ai',
      status: 'unhealthy',
      configured: true,
      liveCheckSupported: true,
      responseTimeMs,
      checkedAt,
      message: sanitizeInfrastructureError(error),
      details: {},
    };
  }
}

async function probeGemini(
  checkedAt: string,
  deps: InfrastructureProbeDeps,
): Promise<InfrastructureServiceHealth> {
  const queryDb = deps.queryDb ?? defaultQueryDb;
  const details: Record<string, string | number | boolean | null> = {
    ownedBy: 'ai_backend',
    liveProbeReason: 'No live probe run to avoid paid LLM calls; API key lives in AI backend.',
    recent24hAssistantMessages: null,
  };

  try {
    const res = await withBoundedTimeout(
      queryDb<{ recent_count: number }>(
        `SELECT COUNT(*)::int AS recent_count
         FROM conversation_messages
         WHERE role = 'assistant'
           AND created_at >= NOW() - INTERVAL '24 hours'`,
      ),
      PROBE_TIMEOUT_MS,
      'Gemini diagnostics',
    );
    details.recent24hAssistantMessages = Number(res.rows[0]?.recent_count ?? 0);
  } catch {
    details.recent24hAssistantMessages = null;
  }

  return {
    name: 'gemini',
    displayName: 'Google Gemini Provider',
    category: 'ai',
    status: 'unknown',
    configured: true,
    liveCheckSupported: false,
    responseTimeMs: null,
    checkedAt,
    message: 'Live Gemini probe is not supported from Node backend (managed by AI backend).',
    details,
  };
}

async function probeQdrant(
  checkedAt: string,
  deps: InfrastructureProbeDeps,
): Promise<InfrastructureServiceHealth> {
  const queryDb = deps.queryDb ?? defaultQueryDb;
  const details: Record<string, string | number | boolean | null> = {
    ownedBy: 'ai_backend',
    liveProbeReason: 'Qdrant credentials live in AI backend; showing DB indexing metadata only.',
    trackedCollections: null,
    pendingCleanupJobs: null,
    failedCleanupJobs: null,
  };

  try {
    const res = await withBoundedTimeout(
      queryDb<{
        tracked_collections: number;
        pending_cleanup_jobs: number;
        failed_cleanup_jobs: number;
      }>(
        `SELECT
           (SELECT COUNT(DISTINCT dv.qdrant_collection)::int
            FROM document_versions dv
            INNER JOIN documents d ON d.business_id = dv.business_id AND d.id = dv.document_id
            WHERE d.deleted_at IS NULL
              AND dv.status = 'ready'
              AND dv.qdrant_collection IS NOT NULL) AS tracked_collections,
           (SELECT COUNT(*)::int
            FROM vector_cleanup_jobs
            WHERE status IN ('queued', 'leased')) AS pending_cleanup_jobs,
           (SELECT COUNT(*)::int
            FROM vector_cleanup_jobs
            WHERE status = 'failed') AS failed_cleanup_jobs`,
      ),
      PROBE_TIMEOUT_MS,
      'Qdrant diagnostics',
    );
    const row = res.rows[0];
    if (row) {
      details.trackedCollections = Number(row.tracked_collections ?? 0);
      details.pendingCleanupJobs = Number(row.pending_cleanup_jobs ?? 0);
      details.failedCleanupJobs = Number(row.failed_cleanup_jobs ?? 0);
    }
  } catch {
    // Keep null diagnostic counts if DB is unavailable.
  }

  return {
    name: 'qdrant',
    displayName: 'Qdrant Vector Database',
    category: 'ai',
    status: 'unknown',
    configured: true,
    liveCheckSupported: false,
    responseTimeMs: null,
    checkedAt,
    message: 'Live Qdrant probe is not directly exposed to Node backend; showing recorded indexing metadata.',
    details,
  };
}

async function probeWidgetHosting(
  checkedAt: string,
  deps: InfrastructureProbeDeps,
): Promise<InfrastructureServiceHealth> {
  const queryDb = deps.queryDb ?? defaultQueryDb;
  const details: Record<string, string | number | boolean | null> = {
    staticScriptUrlConfigured: false,
    activeInstallations: null,
  };

  try {
    const res = await withBoundedTimeout(
      queryDb<{ active_count: number }>(
        `SELECT COUNT(*)::int AS active_count
         FROM widget_installations
         WHERE is_active = true`,
      ),
      PROBE_TIMEOUT_MS,
      'Widget diagnostics',
    );
    details.activeInstallations = Number(res.rows[0]?.active_count ?? 0);
  } catch {
    details.activeInstallations = null;
  }

  return {
    name: 'widget_hosting',
    displayName: 'Widget Script Hosting',
    category: 'frontend',
    status: 'not_configured',
    configured: false,
    liveCheckSupported: false,
    responseTimeMs: null,
    checkedAt,
    message: 'No dedicated widget hosting URL is configured for backend probing.',
    details,
  };
}

async function probeSuperAdmin(checkedAt: string): Promise<InfrastructureServiceHealth> {
  return {
    name: 'super_admin',
    displayName: 'Super Admin Frontend',
    category: 'frontend',
    status: 'not_configured',
    configured: false,
    liveCheckSupported: false,
    responseTimeMs: null,
    checkedAt,
    message: 'Deployed separately on Vercel; no backend probe URL is configured.',
    details: {
      hostingPlatform: 'vercel',
      probeUrlConfigured: false,
    },
  };
}

function summarizeServices(services: InfrastructureServiceHealth[]): InfrastructureServiceCheckSummary {
  const summary: InfrastructureServiceCheckSummary = {
    healthy: 0,
    degraded: 0,
    unhealthy: 0,
    unknown: 0,
    notConfigured: 0,
  };

  for (const service of services) {
    switch (service.status) {
      case 'healthy':
        summary.healthy += 1;
        break;
      case 'degraded':
        summary.degraded += 1;
        break;
      case 'unhealthy':
        summary.unhealthy += 1;
        break;
      case 'unknown':
        summary.unknown += 1;
        break;
      case 'not_configured':
        summary.notConfigured += 1;
        break;
    }
  }

  return summary;
}

function computeOverallStatus(services: InfrastructureServiceHealth[]): InfrastructureOverallStatus {
  const coreCriticalDown = services.some(
    (svc) => (svc.name === 'backend' || svc.name === 'postgres') && svc.status === 'unhealthy',
  );
  if (coreCriticalDown) {
    return 'unhealthy';
  }

  const anyUnhealthyOrDegraded = services.some(
    (svc) => svc.status === 'unhealthy' || svc.status === 'degraded',
  );
  if (anyUnhealthyOrDegraded) {
    return 'degraded';
  }

  return 'healthy';
}

function buildFallbackUnhealthyService(
  name: InfrastructureServiceName,
  displayName: string,
  category: 'core' | 'ai' | 'frontend',
  checkedAt: string,
  reason: unknown,
): InfrastructureServiceHealth {
  return {
    name,
    displayName,
    category,
    status: 'unhealthy',
    configured: true,
    liveCheckSupported: true,
    responseTimeMs: null,
    checkedAt,
    message: sanitizeInfrastructureError(reason),
    details: {},
  };
}

async function runFullInfrastructureProbe(deps: InfrastructureProbeDeps = {}): Promise<{
  overview: InfrastructureOverview;
  metrics: InfrastructureMetrics;
}> {
  const checkedAt = new Date().toISOString();

  const [
    backendRes,
    postgresRes,
    redisRes,
    aiBackendRes,
    geminiRes,
    qdrantRes,
    widgetRes,
    superAdminRes,
  ] = await Promise.allSettled([
    probeBackend(checkedAt),
    probePostgres(checkedAt, deps),
    probeRedis(checkedAt, deps),
    probeAiBackend(checkedAt, deps),
    probeGemini(checkedAt, deps),
    probeQdrant(checkedAt, deps),
    probeWidgetHosting(checkedAt, deps),
    probeSuperAdmin(checkedAt),
  ]);

  const backendService =
    backendRes.status === 'fulfilled'
      ? backendRes.value
      : buildFallbackUnhealthyService('backend', 'Node.js Backend', 'core', checkedAt, backendRes.reason);

  const postgresResult =
    postgresRes.status === 'fulfilled'
      ? postgresRes.value
      : {
          service: buildFallbackUnhealthyService(
            'postgres',
            'PostgreSQL Database',
            'core',
            checkedAt,
            postgresRes.reason,
          ),
          dbMetrics: {
            status: 'unhealthy' as const,
            responseTimeMs: null,
            pool: { max: POSTGRES_POOL_MAX, totalCount: 0, idleCount: 0, activeCount: 0, waitingCount: 0 },
          },
        };

  const redisResult =
    redisRes.status === 'fulfilled'
      ? redisRes.value
      : {
          service: buildFallbackUnhealthyService('redis', 'Redis Cache', 'core', checkedAt, redisRes.reason),
          cacheStatus: 'unhealthy' as const,
          responseTimeMs: null,
          enabled: true,
        };

  const aiBackendService =
    aiBackendRes.status === 'fulfilled'
      ? aiBackendRes.value
      : buildFallbackUnhealthyService(
          'ai_backend',
          'Python AI Backend',
          'ai',
          checkedAt,
          aiBackendRes.reason,
        );

  const geminiService =
    geminiRes.status === 'fulfilled'
      ? geminiRes.value
      : buildFallbackUnhealthyService('gemini', 'Google Gemini Provider', 'ai', checkedAt, geminiRes.reason);

  const qdrantService =
    qdrantRes.status === 'fulfilled'
      ? qdrantRes.value
      : buildFallbackUnhealthyService('qdrant', 'Qdrant Vector Database', 'ai', checkedAt, qdrantRes.reason);

  const widgetService =
    widgetRes.status === 'fulfilled'
      ? widgetRes.value
      : buildFallbackUnhealthyService(
          'widget_hosting',
          'Widget Script Hosting',
          'frontend',
          checkedAt,
          widgetRes.reason,
        );

  const superAdminService =
    superAdminRes.status === 'fulfilled'
      ? superAdminRes.value
      : buildFallbackUnhealthyService(
          'super_admin',
          'Super Admin Frontend',
          'frontend',
          checkedAt,
          superAdminRes.reason,
        );

  const services: InfrastructureServiceHealth[] = [
    backendService,
    postgresResult.service,
    redisResult.service,
    aiBackendService,
    geminiService,
    qdrantService,
    widgetService,
    superAdminService,
  ];

  const eventLoopDelayMs = readEventLoopMetrics();
  const unavailableMetrics: string[] = [
    'Live Gemini API probe (API key managed in AI backend; paid probes disabled)',
    'Live Qdrant cluster probe (Qdrant URL/key managed in AI backend)',
    'Historical monitoring snapshots (no monitoring history table)',
  ];
  if (eventLoopDelayMs.mean === null) {
    unavailableMetrics.push('Event-loop delay histogram');
  }
  if (!redisResult.enabled) {
    unavailableMetrics.push('Redis cache latency (Redis disabled)');
  }

  const overview: InfrastructureOverview = {
    overallStatus: computeOverallStatus(services),
    checkedAt,
    cached: false,
    cacheTtlMs: INFRASTRUCTURE_CACHE_TTL_MS,
    summary: summarizeServices(services),
    services,
    unavailableMetrics,
  };

  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const metrics: InfrastructureMetrics = {
    checkedAt,
    cached: false,
    process: {
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      memoryRssBytes: mem.rss,
      memoryHeapUsedBytes: mem.heapUsed,
      memoryHeapTotalBytes: mem.heapTotal,
      cpuUserMicros: cpu.user,
      cpuSystemMicros: cpu.system,
      eventLoopDelayMs,
    },
    database: postgresResult.dbMetrics,
    cache: {
      enabled: redisResult.enabled,
      status: redisResult.cacheStatus,
      responseTimeMs: redisResult.responseTimeMs,
    },
    unavailableMetrics,
  };

  return { overview, metrics };
}

export async function getPlatformInfrastructureOverview(
  options: { refresh?: boolean; deps?: InfrastructureProbeDeps } = {},
): Promise<InfrastructureOverview> {
  const { refresh = false, deps } = options;
  const now = Date.now();

  if (!deps && !refresh && overviewCache && overviewCache.expiresAt > now) {
    return {
      ...overviewCache.value,
      cached: true,
    };
  }

  if (!deps && inFlightOverview) {
    return inFlightOverview;
  }

  const run = (async () => {
    const { overview, metrics } = await runFullInfrastructureProbe(deps);
    if (!deps) {
      const expiresAt = Date.now() + INFRASTRUCTURE_CACHE_TTL_MS;
      overviewCache = { value: overview, expiresAt };
      metricsCache = { value: metrics, expiresAt };
    }
    return overview;
  })();

  if (!deps) {
    inFlightOverview = run;
    try {
      return await run;
    } finally {
      inFlightOverview = null;
    }
  }

  return run;
}

export async function getPlatformInfrastructureServices(
  options: { refresh?: boolean; deps?: InfrastructureProbeDeps } = {},
): Promise<{ checkedAt: string; cached: boolean; services: InfrastructureServiceHealth[] }> {
  const overview = await getPlatformInfrastructureOverview(options);
  return {
    checkedAt: overview.checkedAt,
    cached: overview.cached,
    services: overview.services,
  };
}

export async function getPlatformInfrastructureServiceDetail(
  serviceName: InfrastructureServiceName,
  options: { refresh?: boolean; deps?: InfrastructureProbeDeps } = {},
): Promise<InfrastructureServiceHealth> {
  const overview = await getPlatformInfrastructureOverview(options);
  const service = overview.services.find((item) => item.name === serviceName);
  if (!service) {
    throw new HttpError(404, 'SERVICE_NOT_FOUND', `Infrastructure service '${serviceName}' was not found.`);
  }
  return service;
}

export async function getPlatformInfrastructureMetrics(
  options: { refresh?: boolean; deps?: InfrastructureProbeDeps } = {},
): Promise<InfrastructureMetrics> {
  const { refresh = false, deps } = options;
  const now = Date.now();

  if (!deps && !refresh && metricsCache && metricsCache.expiresAt > now) {
    return {
      ...metricsCache.value,
      cached: true,
    };
  }

  if (!deps && inFlightMetrics) {
    return inFlightMetrics;
  }

  const run = (async () => {
    const { overview, metrics } = await runFullInfrastructureProbe(deps);
    if (!deps) {
      const expiresAt = Date.now() + INFRASTRUCTURE_CACHE_TTL_MS;
      overviewCache = { value: overview, expiresAt };
      metricsCache = { value: metrics, expiresAt };
    }
    return metrics;
  })();

  if (!deps) {
    inFlightMetrics = run;
    try {
      return await run;
    } finally {
      inFlightMetrics = null;
    }
  }

  return run;
}

export async function getPlatformInfrastructureHistory(): Promise<InfrastructureHistoryResponse> {
  return {
    available: false,
    reason: 'Historical monitoring data is not available yet.',
    snapshots: [],
  };
}

