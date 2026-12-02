import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '../../components/ui/Alert.tsx';
import { BreakdownChart } from '../../components/ui/BreakdownChart.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { SelectField } from '../../components/ui/FormControls.tsx';
import { Skeleton } from '../../components/ui/Skeleton.tsx';
import { StatCard } from '../../components/ui/StatCard.tsx';
import { StatusBadge, type StatusBadgeTone } from '../../components/ui/StatusBadge.tsx';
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

function getLastNDaysRange(days: number): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return {
    from: start.toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

const AUDIT_COLUMNS: ReadonlyArray<DataTableColumn<PlatformAuditLogEntry>> = [
  {
    key: 'timestamp',
    header: 'Timestamp',
    render: (entry) => (
      <span style={{ whiteSpace: 'nowrap' }}>{formatDateTime(entry.createdAt)}</span>
    ),
  },
  {
    key: 'actor',
    header: 'Actor',
    render: (entry) => entry.actorDisplayName || entry.actorEmail,
  },
  {
    key: 'action',
    header: 'Action',
    render: (entry) => <span className="sa-mono">{entry.action}</span>,
  },
  {
    key: 'reason',
    header: 'Reason',
    render: (entry) => entry.reason ?? '—',
  },
];

interface OverviewViewProps {
  onOpenTenants?: (status?: TenantStatus | '') => void;
  onOpenBilling?: () => void;
  onOpenAiUsage?: () => void;
  onOpenAuditLogs?: () => void;
}

function healthTone(status: string): StatusBadgeTone {
  if (status === 'ok' || status === 'ready' || status === 'active') return 'success';
  if (status === 'degraded' || status === 'unavailable') return 'error';
  return 'warning';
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
  const [aiWindowDays, setAiWindowDays] = useState<7 | 30 | 90>(30);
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
      const range = getLastNDaysRange(aiWindowDays);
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
  }, [aiWindowDays]);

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
    <div className="sa-stack">
      <div className="sa-page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="sa-page-header__title">Platform Overview</h2>
          <div className="sa-page-header__subtitle">
            System health, uptime, and aggregate platform usage
          </div>
        </div>
        <Button onClick={() => void loadOverview()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {loading && !overview && (
        <div className="sa-grid" aria-busy="true" aria-label="Loading platform overview">
          {Array.from({ length: 4 }).map((_, i) => (
            <div className="sa-ui-stat-card" key={i}>
              <Skeleton width="45%" height={12} />
              <Skeleton width="60%" height={26} />
              <Skeleton width="75%" height={12} />
            </div>
          ))}
        </div>
      )}

      {overview && (
        <>
          {(overview.status === 'degraded' || overview.dependencies.database.status !== 'ready') && (
            <Alert tone="error">
              Platform health is degraded. Verify database and Redis connectivity before performing
              maintenance operations.
            </Alert>
          )}

          <div className="sa-grid" style={{ marginBottom: 20 }}>
            <StatCard
              label="Platform Status"
              value={<StatusBadge tone={healthTone(overview.status)}>{overview.status}</StatusBadge>}
              sub={`Updated ${new Date(overview.timestamp).toLocaleString()}`}
            />
            <StatCard
              label="PostgreSQL Health"
              value={
                <StatusBadge tone={healthTone(overview.dependencies.database.status)}>
                  {overview.dependencies.database.status}
                </StatusBadge>
              }
              sub={
                overview.dependencies.database.latencyMs !== null
                  ? `Latency: ${overview.dependencies.database.latencyMs} ms`
                  : 'Latency unavailable'
              }
            />
            <StatCard
              label="Redis Health"
              value={
                <StatusBadge tone={healthTone(overview.dependencies.redis.status)}>
                  {overview.dependencies.redis.status}
                </StatusBadge>
              }
              sub="Cache & coordination store"
            />
            <StatCard
              label="Platform Uptime"
              value={formatUptime(overview.uptimeSeconds)}
              sub={`${overview.uptimeSeconds} seconds`}
            />
          </div>

          <h3 style={{ margin: '0 0 12px', fontSize: 15, color: 'var(--color-text-muted)' }}>
            Tenants &amp; Identity
          </h3>
          <div className="sa-grid" style={{ marginBottom: 16 }}>
            <StatCard
              label="Total Businesses"
              value={overview.usage.tenants.total}
              action={
                onOpenTenants ? (
                  <button
                    type="button"
                    className="sa-link-btn"
                    onClick={() => onOpenTenants('')}
                  >
                    View all tenants
                  </button>
                ) : undefined
              }
            />
            <StatCard
              label="Active Tenants"
              value={overview.usage.tenants.active}
              action={
                onOpenTenants ? (
                  <button
                    type="button"
                    className="sa-link-btn"
                    onClick={() => onOpenTenants('active')}
                  >
                    Filter active
                  </button>
                ) : undefined
              }
            />
            <StatCard
              label="Suspended Tenants"
              value={overview.usage.tenants.suspended}
              action={
                onOpenTenants ? (
                  <button
                    type="button"
                    className="sa-link-btn"
                    onClick={() => onOpenTenants('suspended')}
                  >
                    Filter suspended
                  </button>
                ) : undefined
              }
            />
            <StatCard
              label="Users / Active Admins"
              value={`${overview.usage.users.total} / ${overview.usage.users.platformAdminsActive}`}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))',
              gap: 16,
              marginBottom: 20,
            }}
          >
            <BreakdownChart
              title="Tenant Lifecycle Distribution"
              subtitle="Active vs suspended businesses"
              segments={[
                { label: 'Active', value: overview.usage.tenants.active, tone: 'success' },
                { label: 'Suspended', value: overview.usage.tenants.suspended, tone: 'danger' },
              ]}
            />
            {billingOverview && (
              <BreakdownChart
                title="Subscription Status Mix"
                subtitle="Across all tenant subscriptions"
                segments={[
                  { label: 'Active', value: billingOverview.subscriptions.active, tone: 'success' },
                  { label: 'Trialing', value: billingOverview.subscriptions.trialing, tone: 'accent' },
                  { label: 'Suspended', value: billingOverview.subscriptions.suspended, tone: 'warning' },
                  { label: 'Cancelled', value: billingOverview.subscriptions.cancelled, tone: 'neutral' },
                ]}
              />
            )}
          </div>

          <h3 style={{ margin: '0 0 12px', fontSize: 15, color: 'var(--color-text-muted)' }}>
            Aggregate Platform Usage
          </h3>
          <div className="sa-grid">
            <StatCard label="Locations" value={overview.usage.resources.locations} />
            <StatCard label="Assistants" value={overview.usage.resources.assistants} />
            <StatCard label="Documents" value={overview.usage.resources.documents} />
            <StatCard label="Conversations (Count)" value={overview.usage.resources.conversations} />
            <StatCard label="Leads" value={overview.usage.resources.leads} />
            <StatCard label="Bookings" value={overview.usage.resources.bookings} />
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
                <StatCard
                  label="Active Subscriptions"
                  value={billingOverview.subscriptions.active}
                  sub={`Trialing: ${billingOverview.subscriptions.trialing} · Total: ${billingOverview.subscriptions.total}`}
                />
                <StatCard
                  label="Suspended / Cancelled"
                  value={`${billingOverview.subscriptions.suspended} / ${billingOverview.subscriptions.cancelled}`}
                  sub={`Open invoices: ${billingOverview.invoices.open}`}
                />
                <StatCard
                  label="Active Plans"
                  value={`${billingOverview.plans.active} / ${billingOverview.plans.total}`}
                  sub="Manual billing (gateway not configured)"
                />
              </div>
            </>
          )}

          {aiUsageOverview && (
            <>
              <div className="sa-toolbar" style={{ justifyContent: 'space-between', margin: '20px 0 12px' }}>
                <h3 style={{ margin: 0, fontSize: 15, color: 'var(--color-text-muted)' }}>
                  AI Usage (Last {aiWindowDays} Days)
                </h3>
                <div className="sa-row-actions" style={{ alignItems: 'center' }}>
                  <SelectField
                    id="overview-ai-window"
                    aria-label="AI usage window"
                    value={String(aiWindowDays)}
                    onChange={(e) => setAiWindowDays(Number(e.target.value) as 7 | 30 | 90)}
                  >
                    <option value="7">Last 7 days</option>
                    <option value="30">Last 30 days</option>
                    <option value="90">Last 90 days</option>
                  </SelectField>
                  {onOpenAiUsage && (
                    <button type="button" className="sa-link-btn" onClick={onOpenAiUsage}>
                      Open AI Usage &amp; Costs
                    </button>
                  )}
                </div>
              </div>
              <div className="sa-grid" style={{ marginBottom: 16 }}>
                <StatCard
                  label="Total Tokens"
                  value={aiUsageOverview.metrics.tokens.total.toLocaleString()}
                  sub={`In: ${aiUsageOverview.metrics.tokens.input.toLocaleString()} · Out: ${aiUsageOverview.metrics.tokens.output.toLocaleString()}`}
                />
                <StatCard
                  label="AI Responses"
                  value={aiUsageOverview.metrics.totalResponses.toLocaleString()}
                  sub={`Grounded: ${aiUsageOverview.metrics.groundedResponses.toLocaleString()} · Cache hits: ${(
                    aiUsageOverview.metrics.exactCacheHits +
                    aiUsageOverview.metrics.semanticCacheHits
                  ).toLocaleString()}`}
                />
                <StatCard
                  label="Tool Failures"
                  value={aiUsageOverview.metrics.toolFailures}
                  sub={`Avg latency: ${
                    aiUsageOverview.metrics.latencyMs.avg !== null
                      ? `${Math.round(aiUsageOverview.metrics.latencyMs.avg)} ms`
                      : 'Unavailable'
                  }`}
                />
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))',
                  gap: 16,
                  marginBottom: 20,
                }}
              >
                <BreakdownChart
                  title="Token Input vs Output Split"
                  subtitle={`Last ${aiWindowDays} days`}
                  segments={[
                    { label: 'Input tokens', value: aiUsageOverview.metrics.tokens.input, tone: 'primary' },
                    { label: 'Output tokens', value: aiUsageOverview.metrics.tokens.output, tone: 'accent' },
                  ]}
                />
                <BreakdownChart
                  title="AI Cache & Live Model Mix"
                  subtitle={`Last ${aiWindowDays} days`}
                  segments={[
                    { label: 'Exact cache', value: aiUsageOverview.metrics.exactCacheHits, tone: 'success' },
                    { label: 'Semantic cache', value: aiUsageOverview.metrics.semanticCacheHits, tone: 'accent' },
                    {
                      label: 'Live model',
                      value: Math.max(
                        0,
                        aiUsageOverview.metrics.totalResponses -
                          aiUsageOverview.metrics.exactCacheHits -
                          aiUsageOverview.metrics.semanticCacheHits,
                      ),
                      tone: 'primary',
                    },
                  ]}
                />
              </div>
            </>
          )}

          <section className="sa-card" style={{ marginTop: 20 }}>
            <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>Recent Platform Activity</h3>
              {onOpenAuditLogs && (
                <button type="button" className="sa-link-btn" onClick={onOpenAuditLogs}>
                  View all audit logs
                </button>
              )}
            </div>
            <DataTable
              columns={AUDIT_COLUMNS}
              rows={recentAuditLogs}
              rowKey={(entry) => entry.id}
              emptyTitle="No recent platform activity recorded."
              ariaLabel="Recent platform activity"
            />
          </section>
        </>
      )}
    </div>
  );
}
