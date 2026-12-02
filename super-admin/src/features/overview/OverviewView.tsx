import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  fetchPlatformAiUsageOverview,
  fetchPlatformAuditLogs,
  fetchPlatformBillingOverview,
  fetchPlatformOverview,
} from '../../services/platform-api.ts';
import type {
  PlatformAiUsageOverviewResponse,
  PlatformAuditLogEntry,
  PlatformBillingOverviewResponse,
  PlatformOverview,
  TenantStatus,
} from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';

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

function getLast30DaysRange(): { from: string; to: string } {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return {
    from: thirtyDaysAgo.toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

interface OverviewViewProps {
  onOpenTenants?: (status?: TenantStatus | '') => void;
  onOpenBilling?: () => void;
  onOpenAiUsage?: () => void;
  onOpenAuditLogs?: () => void;
}

export function OverviewView({
  onOpenTenants,
  onOpenBilling,
  onOpenAiUsage,
  onOpenAuditLogs,
}: OverviewViewProps) {
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [billingOverview, setBillingOverview] = useState<PlatformBillingOverviewResponse | null>(null);
  const [aiUsageOverview, setAiUsageOverview] = useState<PlatformAiUsageOverviewResponse | null>(null);
  const [recentAuditLogs, setRecentAuditLogs] = useState<PlatformAuditLogEntry[]>([]);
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
      const range = getLast30DaysRange();
      const [overviewResult, billingResult, aiUsageResult, auditResult] = await Promise.allSettled([
        fetchPlatformOverview({ signal: controller.signal }),
        fetchPlatformBillingOverview({ signal: controller.signal }),
        fetchPlatformAiUsageOverview(range, { signal: controller.signal }),
        fetchPlatformAuditLogs({ limit: 5, offset: 0 }, { signal: controller.signal }),
      ]);

      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }

      if (overviewResult.status === 'rejected') {
        throw overviewResult.reason;
      }

      setOverview(overviewResult.value);
      setBillingOverview(billingResult.status === 'fulfilled' ? billingResult.value : null);
      setAiUsageOverview(aiUsageResult.status === 'fulfilled' ? aiUsageResult.value : null);
      setRecentAuditLogs(auditResult.status === 'fulfilled' ? auditResult.value.auditLogs : []);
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

      {loading && !overview && (
        <div className="sa-card" style={{ color: 'var(--color-text-muted)' }}>
          Loading platform overview...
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

          {billingOverview && (
            <>
              <div className="sa-toolbar" style={{ justifyContent: 'space-between', margin: '20px 0 12px' }}>
                <h3 style={{ margin: 0, fontSize: 15, color: 'var(--color-text-muted)' }}>
                  Subscriptions &amp; Billing
                </h3>
                {onOpenBilling && (
                  <button type="button" className="sa-link-btn" onClick={onOpenBilling}>
                    Open Billing
                  </button>
                )}
              </div>
              <div className="sa-grid" style={{ marginBottom: 20 }}>
                <div className="sa-card">
                  <div className="sa-stat-label">Active Subscriptions</div>
                  <div className="sa-stat-value">{billingOverview.subscriptions.active}</div>
                  <div className="sa-stat-sub">
                    Trialing: {billingOverview.subscriptions.trialing} · Total: {billingOverview.subscriptions.total}
                  </div>
                </div>
                <div className="sa-card">
                  <div className="sa-stat-label">Suspended / Cancelled</div>
                  <div className="sa-stat-value">
                    {billingOverview.subscriptions.suspended} / {billingOverview.subscriptions.cancelled}
                  </div>
                  <div className="sa-stat-sub">
                    Open invoices: {billingOverview.invoices.open}
                  </div>
                </div>
                <div className="sa-card">
                  <div className="sa-stat-label">Active Plans</div>
                  <div className="sa-stat-value">
                    {billingOverview.plans.active} / {billingOverview.plans.total}
                  </div>
                  <div className="sa-stat-sub">Manual billing (gateway not configured)</div>
                </div>
              </div>
            </>
          )}

          {aiUsageOverview && (
            <>
              <div className="sa-toolbar" style={{ justifyContent: 'space-between', margin: '20px 0 12px' }}>
                <h3 style={{ margin: 0, fontSize: 15, color: 'var(--color-text-muted)' }}>
                  AI Usage (Last 30 Days)
                </h3>
                {onOpenAiUsage && (
                  <button type="button" className="sa-link-btn" onClick={onOpenAiUsage}>
                    Open AI Usage &amp; Costs
                  </button>
                )}
              </div>
              <div className="sa-grid" style={{ marginBottom: 20 }}>
                <div className="sa-card">
                  <div className="sa-stat-label">Total Tokens</div>
                  <div className="sa-stat-value">
                    {aiUsageOverview.metrics.tokens.total.toLocaleString()}
                  </div>
                  <div className="sa-stat-sub">
                    In: {aiUsageOverview.metrics.tokens.input.toLocaleString()} · Out:{' '}
                    {aiUsageOverview.metrics.tokens.output.toLocaleString()}
                  </div>
                </div>
                <div className="sa-card">
                  <div className="sa-stat-label">AI Responses</div>
                  <div className="sa-stat-value">
                    {aiUsageOverview.metrics.totalResponses.toLocaleString()}
                  </div>
                  <div className="sa-stat-sub">
                    Grounded: {aiUsageOverview.metrics.groundedResponses.toLocaleString()} · Cache hits:{' '}
                    {(
                      aiUsageOverview.metrics.exactCacheHits +
                      aiUsageOverview.metrics.semanticCacheHits
                    ).toLocaleString()}
                  </div>
                </div>
                <div className="sa-card">
                  <div className="sa-stat-label">Tool Failures</div>
                  <div className="sa-stat-value">{aiUsageOverview.metrics.toolFailures}</div>
                  <div className="sa-stat-sub">
                    Avg latency:{' '}
                    {aiUsageOverview.metrics.latencyMs.avg !== null
                      ? `${Math.round(aiUsageOverview.metrics.latencyMs.avg)} ms`
                      : 'Unavailable'}
                  </div>
                </div>
              </div>
            </>
          )}

          {recentAuditLogs.length > 0 && (
            <section className="sa-card" style={{ marginTop: 20 }}>
              <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                <h3 style={{ margin: 0, fontSize: 15 }}>Recent Platform Activity</h3>
                {onOpenAuditLogs && (
                  <button type="button" className="sa-link-btn" onClick={onOpenAuditLogs}>
                    View all audit logs
                  </button>
                )}
              </div>
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentAuditLogs.map((entry) => (
                      <tr key={entry.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(entry.createdAt)}</td>
                        <td>{entry.actorDisplayName || entry.actorEmail}</td>
                        <td className="sa-mono">{entry.action}</td>
                        <td>{entry.reason ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
