export type InfrastructureServiceStatus =
  | 'healthy'
  | 'degraded'
  | 'unhealthy'
  | 'unknown'
  | 'not_configured';

export type InfrastructureServiceName =
  | 'backend'
  | 'postgres'
  | 'redis'
  | 'ai_backend'
  | 'gemini'
  | 'qdrant'
  | 'widget_hosting'
  | 'super_admin';

export type InfrastructureOverallStatus =
  | 'healthy'
  | 'degraded'
  | 'unhealthy';

export interface InfrastructureServiceCheckSummary {
  healthy: number;
  degraded: number;
  unhealthy: number;
  unknown: number;
  notConfigured: number;
}

export interface InfrastructureServiceHealth {
  name: InfrastructureServiceName;
  displayName: string;
  category: 'core' | 'ai' | 'frontend';
  status: InfrastructureServiceStatus;
  configured: boolean;
  liveCheckSupported: boolean;
  responseTimeMs: number | null;
  checkedAt: string;
  message: string;
  details: Record<string, string | number | boolean | null>;
}

export interface InfrastructureOverview {
  overallStatus: InfrastructureOverallStatus;
  checkedAt: string;
  cached: boolean;
  cacheTtlMs: number;
  summary: InfrastructureServiceCheckSummary;
  services: InfrastructureServiceHealth[];
  unavailableMetrics: string[];
}

export interface InfrastructureProcessMetrics {
  uptimeSeconds: number;
  nodeVersion: string;
  memoryRssBytes: number;
  memoryHeapUsedBytes: number;
  memoryHeapTotalBytes: number;
  cpuUserMicros: number;
  cpuSystemMicros: number;
  eventLoopDelayMs: {
    mean: number | null;
    p95: number | null;
    max: number | null;
  };
}

export interface InfrastructureDatabaseMetrics {
  status: InfrastructureServiceStatus;
  responseTimeMs: number | null;
  pool: {
    max: number;
    totalCount: number;
    idleCount: number;
    activeCount: number;
    waitingCount: number;
  };
}

export interface InfrastructureCacheMetrics {
  enabled: boolean;
  status: InfrastructureServiceStatus;
  responseTimeMs: number | null;
}

export interface InfrastructureMetrics {
  checkedAt: string;
  cached: boolean;
  process: InfrastructureProcessMetrics;
  database: InfrastructureDatabaseMetrics;
  cache: InfrastructureCacheMetrics;
  unavailableMetrics: string[];
}

export interface InfrastructureHistoryResponse {
  available: boolean;
  reason: string;
  snapshots: Array<{
    checkedAt: string;
    overallStatus: InfrastructureOverallStatus;
  }>;
}

