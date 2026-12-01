import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { fetchPlatformOverview } from '../../services/platform-api.ts';
import type { PlatformOverview, TenantStatus } from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (days > 0) {
    return `${days}d ${hours}h ${mins}m`;
  }
  if (hours > 0) {
    return `${hours}h ${mins}m ${secs}s`;
  }
  return `${mins}m ${secs}s`;
}

interface OverviewViewProps {
  onOpenTenants?: (status?: TenantStatus | '') => void;
}

export function OverviewView({ onOpenTenants }: OverviewViewProps) {
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const activeControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const loadOverview = useCallback(async () => {
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const data = await fetchPlatformOverview({ signal: controller.signal });
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      setOverview(data);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load platform overview.',
      );
    } finally {
      if (!controller.signal.aborted && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const timer = Promise.resolve().then(() => {
      void loadOverview();
    });
    void timer;
    return () => {
      activeControllerRef.current?.abort();
    };
  }, [loadOverview]);

  return (
    <div>
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20 }}>Platform Overview</h2>
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 4 }}>
            System health, uptime, and aggregate platform usage
          </div>
        </div>
        <button type="button" className="sa-btn" onClick={() => void loadOverview()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      {overview && (
        <>
          {(overview.status === 'degraded' || overview.dependencies.database.status !== 'ready') && (
            <div className="sa-alert error" role="alert">
              Platform health is degraded. Verify database and Redis connectivity before performing
              maintenance operations.
            </div>
          )}

          <div className="sa-grid" style={{ marginBottom: 20 }}>
            <div className="sa-card">
              <div className="sa-stat-label">Platform Status</div>
              <div style={{ marginTop: 10 }}>
                <span className={`sa-badge ${overview.status}`}>{overview.status}</span>
              </div>
              <div className="sa-stat-sub">
                Updated {new Date(overview.timestamp).toLocaleString()}
              </div>
            </div>

            <div className="sa-card">
              <div className="sa-stat-label">PostgreSQL Health</div>
              <div style={{ marginTop: 10 }}>
                <span className={`sa-badge ${overview.dependencies.database.status}`}>
                  {overview.dependencies.database.status}
                </span>
              </div>
              <div className="sa-stat-sub">
                {overview.dependencies.database.latencyMs !== null
                  ? `Latency: ${overview.dependencies.database.latencyMs} ms`
                  : 'Latency unavailable'}
              </div>
            </div>

            <div className="sa-card">
              <div className="sa-stat-label">Redis Health</div>
              <div style={{ marginTop: 10 }}>
                <span className={`sa-badge ${overview.dependencies.redis.status}`}>
                  {overview.dependencies.redis.status}
                </span>
              </div>
              <div className="sa-stat-sub">Cache &amp; coordination store</div>
            </div>

            <div className="sa-card">
              <div className="sa-stat-label">Platform Uptime</div>
              <div className="sa-stat-value">{formatUptime(overview.uptimeSeconds)}</div>
              <div className="sa-stat-sub">{overview.uptimeSeconds} seconds</div>
            </div>
          </div>

          <h3 style={{ margin: '0 0 12px', fontSize: 15, color: 'var(--color-text-muted)' }}>
            Tenants &amp; Identity
          </h3>
          <div className="sa-grid" style={{ marginBottom: 20 }}>
            <div className="sa-card">
              <div className="sa-stat-label">Total Businesses</div>
              <div className="sa-stat-value">{overview.usage.tenants.total}</div>
              {onOpenTenants && (
                <button
                  type="button"
                  className="sa-link-btn"
                  onClick={() => onOpenTenants('')}
                >
                  View all tenants
                </button>
              )}
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Active Tenants</div>
              <div className="sa-stat-value">{overview.usage.tenants.active}</div>
              {onOpenTenants && (
                <button
                  type="button"
                  className="sa-link-btn"
                  onClick={() => onOpenTenants('active')}
                >
                  Filter active
                </button>
              )}
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Suspended Tenants</div>
              <div className="sa-stat-value">{overview.usage.tenants.suspended}</div>
              {onOpenTenants && (
                <button
                  type="button"
                  className="sa-link-btn"
                  onClick={() => onOpenTenants('suspended')}
                >
                  Filter suspended
                </button>
              )}
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Users / Active Admins</div>
              <div className="sa-stat-value">
                {overview.usage.users.total} / {overview.usage.users.platformAdminsActive}
              </div>
            </div>
          </div>

          <h3 style={{ margin: '0 0 12px', fontSize: 15, color: 'var(--color-text-muted)' }}>
            Aggregate Platform Usage
          </h3>
          <div className="sa-grid">
            <div className="sa-card">
              <div className="sa-stat-label">Locations</div>
              <div className="sa-stat-value">{overview.usage.resources.locations}</div>
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Assistants</div>
              <div className="sa-stat-value">{overview.usage.resources.assistants}</div>
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Documents</div>
              <div className="sa-stat-value">{overview.usage.resources.documents}</div>
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Conversations (Count)</div>
              <div className="sa-stat-value">{overview.usage.resources.conversations}</div>
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Leads</div>
              <div className="sa-stat-value">{overview.usage.resources.leads}</div>
            </div>
            <div className="sa-card">
              <div className="sa-stat-label">Bookings</div>
              <div className="sa-stat-value">{overview.usage.resources.bookings}</div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
