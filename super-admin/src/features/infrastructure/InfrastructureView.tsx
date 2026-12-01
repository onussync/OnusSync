import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPlatformInfrastructureHistory,
  fetchPlatformInfrastructureMetrics,
  fetchPlatformInfrastructureOverview,
  fetchPlatformInfrastructureServiceDetail,
} from '../../services/platform-api.ts';
import type {
  InfrastructureServiceHealth,
  InfrastructureServiceName,
  PlatformInfrastructureHistoryResponse,
  PlatformInfrastructureMetricsResponse,
  PlatformInfrastructureOverviewResponse,
} from '../../types/platform.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { InfrastructureServiceDetailPanel } from './InfrastructureServiceDetailPanel.tsx';
import { InfrastructureStatusBadge } from './InfrastructureStatusBadge.tsx';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'Unavailable';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function InfrastructureView() {
  const [overview, setOverview] = useState<PlatformInfrastructureOverviewResponse | null>(null);
  const [metrics, setMetrics] = useState<PlatformInfrastructureMetricsResponse | null>(null);
  const [history, setHistory] = useState<PlatformInfrastructureHistoryResponse | null>(null);
  const [selectedService, setSelectedService] = useState<InfrastructureServiceHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadAll = useCallback(async (forceRefresh: boolean) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const [overviewRes, metricsRes, historyRes] = await Promise.all([
        fetchPlatformInfrastructureOverview({
          refresh: forceRefresh,
          signal: controller.signal,
        }),
        fetchPlatformInfrastructureMetrics({
          refresh: forceRefresh,
          signal: controller.signal,
        }),
        fetchPlatformInfrastructureHistory({
          signal: controller.signal,
        }),
      ]);

      if (seq !== loadSeqRef.current || controller.signal.aborted) return;

      setError(null);
      setOverview(overviewRes);
      setMetrics(metricsRes);
      setHistory(historyRes);
      setSelectedService((prev) => {
        if (!prev) return null;
        return overviewRes.services.find((svc) => svc.name === prev.name) ?? prev;
      });
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load infrastructure health.');
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  function handleRefreshAll() {
    setRefreshing(true);
    setError(null);
    void loadAll(true);
  }

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadAll(false);
    });
    return () => {
      abortRef.current?.abort();
    };
  }, [loadAll]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = window.setInterval(() => {
      setRefreshing(true);
      void loadAll(true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadAll]);

  async function handleSelectService(serviceName: InfrastructureServiceName) {
    setDetailLoading(true);
    try {
      const detail = await fetchPlatformInfrastructureServiceDetail(serviceName);
      setSelectedService(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load service details.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleRefreshSelectedService() {
    if (!selectedService) return;
    setDetailLoading(true);
    try {
      const detail = await fetchPlatformInfrastructureServiceDetail(selectedService.name, {
        refresh: true,
      });
      setSelectedService(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh service check.');
    } finally {
      setDetailLoading(false);
    }
  }

  if (loading && !overview) {
    return (
      <div className="sa-card">
        <p style={{ margin: 0 }}>Checking platform infrastructure services...</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div className="sa-alert sa-alert--error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="sa-btn"
            style={{ marginLeft: 12 }}
            onClick={handleRefreshAll}
          >
            Retry
          </button>
        </div>
      )}

      <section className="sa-card" aria-label="Infrastructure overall health">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>System Health Overview</h2>
              {overview && <InfrastructureStatusBadge status={overview.overallStatus} />}
            </div>
            {overview && (
              <div
                style={{
                  fontSize: 'var(--text-xs)',
                  color: 'var(--color-text-muted)',
                  marginTop: 4,
                }}
              >
                Last checked: {formatDateTime(overview.checkedAt)}
                {overview.cached ? ' (cached)' : ' (live)'}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 'var(--text-sm)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
              />
              Auto-refresh (30s)
            </label>

            <button
              type="button"
              className="sa-btn sa-btn--primary"
              onClick={handleRefreshAll}
              disabled={refreshing}
            >
              {refreshing ? 'Refreshing...' : 'Refresh now'}
            </button>
          </div>
        </div>

        {overview && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 12,
              marginTop: 16,
            }}
          >
            <div className="sa-stat">
              <div className="sa-stat__label">Healthy</div>
              <div className="sa-stat__value">{overview.summary.healthy}</div>
            </div>
            <div className="sa-stat">
              <div className="sa-stat__label">Degraded</div>
              <div className="sa-stat__value">{overview.summary.degraded}</div>
            </div>
            <div className="sa-stat">
              <div className="sa-stat__label">Unhealthy</div>
              <div className="sa-stat__value">{overview.summary.unhealthy}</div>
            </div>
            <div className="sa-stat">
              <div className="sa-stat__label">Unknown</div>
              <div className="sa-stat__value">{overview.summary.unknown}</div>
            </div>
            <div className="sa-stat">
              <div className="sa-stat__label">Not Configured</div>
              <div className="sa-stat__value">{overview.summary.notConfigured}</div>
            </div>
          </div>
        )}
      </section>

      {overview && (
        <section aria-label="Infrastructure services">
          <h2 style={{ margin: '0 0 12px 0', fontSize: 'var(--text-md)' }}>Services</h2>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 12,
            }}
          >
            {overview.services.map((service) => {
              const isSelected = selectedService?.name === service.name;
              return (
                <div
                  key={service.name}
                  className="sa-card"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 10,
                    borderColor: isSelected ? 'var(--color-primary)' : undefined,
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600 }}>{service.displayName}</div>
                        <div
                          style={{
                            fontSize: 'var(--text-xs)',
                            color: 'var(--color-text-muted)',
                            textTransform: 'capitalize',
                          }}
                        >
                          {service.category}
                        </div>
                      </div>
                      <InfrastructureStatusBadge status={service.status} />
                    </div>
                    <p
                      style={{
                        margin: 0,
                        fontSize: 'var(--text-sm)',
                        color: 'var(--color-text-muted)',
                      }}
                    >
                      {service.message}
                    </p>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 'var(--text-xs)',
                      color: 'var(--color-text-muted)',
                    }}
                  >
                    <span>
                      Latency:{' '}
                      {service.responseTimeMs !== null
                        ? `${service.responseTimeMs} ms`
                        : 'Unavailable'}
                    </span>
                    <button
                      type="button"
                      className="sa-btn"
                      onClick={() => void handleSelectService(service.name)}
                    >
                      Inspect
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <InfrastructureServiceDetailPanel
        service={selectedService}
        loading={detailLoading}
        onRefreshService={() => void handleRefreshSelectedService()}
        onClose={() => setSelectedService(null)}
      />

      {metrics && (
        <section className="sa-card" aria-label="Runtime and pool metrics">
          <h2 style={{ margin: '0 0 12px 0', fontSize: 'var(--text-md)' }}>
            Live Backend &amp; Pool Metrics
          </h2>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                Process Uptime
              </div>
              <div style={{ fontWeight: 600 }}>
                {formatDuration(metrics.process.uptimeSeconds)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                Memory (RSS / Heap Used)
              </div>
              <div style={{ fontWeight: 600 }}>
                {formatBytes(metrics.process.memoryRssBytes)} /{' '}
                {formatBytes(metrics.process.memoryHeapUsedBytes)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                Event Loop Delay (Mean / p95)
              </div>
              <div style={{ fontWeight: 600 }}>
                {metrics.process.eventLoopDelayMs.mean !== null
                  ? `${metrics.process.eventLoopDelayMs.mean} ms`
                  : 'Unavailable'}{' '}
                /{' '}
                {metrics.process.eventLoopDelayMs.p95 !== null
                  ? `${metrics.process.eventLoopDelayMs.p95} ms`
                  : 'Unavailable'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                PostgreSQL Pool (Active / Idle / Max)
              </div>
              <div style={{ fontWeight: 600 }}>
                {metrics.database.pool.activeCount} / {metrics.database.pool.idleCount} /{' '}
                {metrics.database.pool.max} (waiting: {metrics.database.pool.waitingCount})
              </div>
            </div>
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                Redis Cache
              </div>
              <div style={{ fontWeight: 600 }}>
                {metrics.cache.enabled
                  ? `${metrics.cache.status}${
                      metrics.cache.responseTimeMs !== null
                        ? ` (${metrics.cache.responseTimeMs} ms)`
                        : ''
                    }`
                  : 'Not configured'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                Node Runtime
              </div>
              <div style={{ fontWeight: 600 }}>{metrics.process.nodeVersion}</div>
            </div>
          </div>

          {metrics.unavailableMetrics.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div
                style={{
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                  color: 'var(--color-text-muted)',
                  marginBottom: 6,
                }}
              >
                Unavailable / External Metrics
              </div>
              <ul
                style={{
                  margin: 0,
                  paddingLeft: 18,
                  fontSize: 'var(--text-sm)',
                  color: 'var(--color-text-muted)',
                }}
              >
                {metrics.unavailableMetrics.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {history && (
        <section className="sa-card" aria-label="Historical monitoring status">
          <h2 style={{ margin: '0 0 8px 0', fontSize: 'var(--text-md)' }}>Health History</h2>
          {!history.available ? (
            <p style={{ margin: 0, color: 'var(--color-text-muted)' }}>{history.reason}</p>
          ) : (
            <p style={{ margin: 0 }}>{history.snapshots.length} historical snapshots loaded.</p>
          )}
        </section>
      )}
    </div>
  );
}