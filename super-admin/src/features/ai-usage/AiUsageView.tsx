import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  fetchPlatformAiUsageModels,
  fetchPlatformAiUsageOverview,
  fetchPlatformAiUsageProviders,
  fetchPlatformAiUsageTenantDetail,
  fetchPlatformAiUsageTenants,
  fetchPlatformAiUsageTrends,
  fetchPlatformTenants,
} from '../../services/platform-api.ts';
import type {
  PlatformAiProvider,
  PlatformAiUsageModelSummary,
  PlatformAiUsageOverviewResponse,
  PlatformAiUsageProviderSummary,
  PlatformAiUsageTenantDetail,
  PlatformAiUsageTenantSortBy,
  PlatformAiUsageTenantSummary,
  PlatformAiUsageTrendPoint,
  PlatformTenantSummary,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { AiUsageChannelsPanel } from './AiUsageChannelsPanel.tsx';
import { AiUsageTenantDetailPanel } from './AiUsageTenantDetailPanel.tsx';

const TENANT_PAGE_LIMIT = 25;

function toDateInputValue(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function getDefaultDateRange(): { from: string; to: string } {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return {
    from: toDateInputValue(thirtyDaysAgo),
    to: toDateInputValue(now),
  };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function AiUsageView() {
  const defaults = getDefaultDateRange();

  const [fromInput, setFromInput] = useState(defaults.from);
  const [toInput, setToInput] = useState(defaults.to);
  const [businessIdInput, setBusinessIdInput] = useState('');
  const [providerInput, setProviderInput] = useState<PlatformAiProvider | ''>('');
  const [modelInput, setModelInput] = useState('');

  const [appliedFilters, setAppliedFilters] = useState<{
    from: string;
    to: string;
    businessId: string;
    provider: PlatformAiProvider | '';
    model: string;
  }>({
    from: defaults.from,
    to: defaults.to,
    businessId: '',
    provider: '',
    model: '',
  });

  const [sortBy, setSortBy] = useState<PlatformAiUsageTenantSortBy>('totalTokens');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [tenantOffset, setTenantOffset] = useState(0);

  const [tenantsList, setTenantsList] = useState<PlatformTenantSummary[]>([]);
  const [overview, setOverview] = useState<PlatformAiUsageOverviewResponse | null>(null);
  const [trends, setTrends] = useState<PlatformAiUsageTrendPoint[]>([]);
  const [tenantRows, setTenantRows] = useState<PlatformAiUsageTenantSummary[]>([]);
  const [tenantTotal, setTenantTotal] = useState(0);
  const [providers, setProviders] = useState<PlatformAiUsageProviderSummary[]>([]);
  const [models, setModels] = useState<PlatformAiUsageModelSummary[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);

  const [selectedTenant, setSelectedTenant] = useState<PlatformAiUsageTenantDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const dataControllerRef = useRef<AbortController | null>(null);
  const dataSeqRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const loadAnalytics = useCallback(async () => {
    dataControllerRef.current?.abort();
    const controller = new AbortController();
    dataControllerRef.current = controller;
    const seq = ++dataSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const baseScope = {
        from: appliedFilters.from,
        to: appliedFilters.to,
        ...(appliedFilters.businessId ? { businessId: appliedFilters.businessId } : {}),
        ...(appliedFilters.provider ? { provider: appliedFilters.provider } : {}),
        ...(appliedFilters.model ? { model: appliedFilters.model } : {}),
      };

      const [overviewRes, trendsRes, tenantsRes, providersRes, modelsRes] = await Promise.all([
        fetchPlatformAiUsageOverview(baseScope, { signal: controller.signal }),
        fetchPlatformAiUsageTrends(baseScope, { signal: controller.signal }),
        fetchPlatformAiUsageTenants(
          {
            ...baseScope,
            sortBy,
            sortOrder,
            limit: TENANT_PAGE_LIMIT,
            offset: tenantOffset,
          },
          { signal: controller.signal },
        ),
        fetchPlatformAiUsageProviders(baseScope, { signal: controller.signal }),
        fetchPlatformAiUsageModels({ ...baseScope, limit: 25, offset: 0 }, { signal: controller.signal }),
      ]);

      if (controller.signal.aborted || seq !== dataSeqRef.current) {
        return;
      }

      setOverview(overviewRes);
      setTrends(trendsRes.points);
      setTenantRows(tenantsRes.tenants);
      setTenantTotal(tenantsRes.pagination.total);
      setProviders(providersRes.providers);
      setModels(modelsRes.models);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== dataSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load AI usage analytics.',
      );
    } finally {
      if (!controller.signal.aborted && seq === dataSeqRef.current) {
        setLoading(false);
      }
    }
  }, [appliedFilters, sortBy, sortOrder, tenantOffset]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadAnalytics();
    });
    return () => {
      dataControllerRef.current?.abort();
    };
  }, [loadAnalytics]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlatformTenants({ limit: 100, offset: 0 }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setTenantsList(res.tenants);
        }
      })
      .catch(() => {
        // Non-blocking: tenant selector stays empty if directory fails.
      });
    return () => {
      controller.abort();
      detailControllerRef.current?.abort();
    };
  }, []);

  async function handleInspectTenant(businessId: string) {
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    const seq = ++detailSeqRef.current;

    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchPlatformAiUsageTenantDetail(
        businessId,
        {
          from: appliedFilters.from,
          to: appliedFilters.to,
          ...(appliedFilters.provider ? { provider: appliedFilters.provider } : {}),
          ...(appliedFilters.model ? { model: appliedFilters.model } : {}),
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setSelectedTenant(res.tenant);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setDetailError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load tenant AI usage details.',
      );
    } finally {
      if (!controller.signal.aborted && seq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }

  function handleApplyFilters(event: FormEvent) {
    event.preventDefault();
    if (!fromInput || !toInput) {
      setFilterError('Both start and end dates are required.');
      return;
    }
    if (fromInput > toInput) {
      setFilterError('Start date must not be after end date.');
      return;
    }
    setFilterError(null);
    setTenantOffset(0);
    setAppliedFilters({
      from: fromInput,
      to: toInput,
      businessId: businessIdInput,
      provider: providerInput,
      model: modelInput.trim(),
    });
  }

  function handleResetFilters() {
    const next = getDefaultDateRange();
    setFromInput(next.from);
    setToInput(next.to);
    setBusinessIdInput('');
    setProviderInput('');
    setModelInput('');
    setFilterError(null);
    setTenantOffset(0);
    setAppliedFilters({
      from: next.from,
      to: next.to,
      businessId: '',
      provider: '',
      model: '',
    });
  }

  function handleExportCsv() {
    if (!overview) {
      return;
    }
    const headers = [
      'Tenant ID',
      'Tenant Name',
      'Tenant Status',
      'Total Responses',
      'Completed Responses',
      'Abstained Responses',
      'Tool Failures',
      'Input Tokens',
      'Output Tokens',
      'Total Tokens',
      'Avg Latency (ms)',
      'Estimated Cost (USD)',
    ];
    const rows = tenantRows.map((row) => [
      row.businessId,
      row.businessName,
      row.businessStatus,
      row.totalResponses,
      row.completedResponses,
      row.abstainedResponses,
      row.toolFailures,
      row.inputTokens,
      row.outputTokens,
      row.totalTokens,
      row.latencyAvgMs ?? '',
      row.estimatedCostUsd ?? 'Unavailable',
    ]);
    const csvContent = [headers, ...rows]
      .map((line) => line.map(escapeCsvCell).join(','))
      .join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `onussync-ai-usage-${appliedFilters.from}-to-${appliedFilters.to}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  const pagination = computePaginationInfo(tenantOffset, TENANT_PAGE_LIMIT, tenantTotal);
  const startItem = tenantTotal === 0 ? 0 : tenantOffset + 1;
  const endItem = Math.min(tenantTotal, tenantOffset + tenantRows.length);
  const metrics = overview?.metrics;
  const abstainRate =
    metrics && metrics.totalResponses > 0
      ? ((metrics.abstainedResponses / metrics.totalResponses) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="sa-stack">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>AI Usage &amp; Costs</h2>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
            Platform-wide token consumption, response latency, provider/model breakdown, and
            transparent cost availability.
          </p>
        </div>
        <button
          type="button"
          className="sa-btn"
          disabled={loading || !overview}
          onClick={handleExportCsv}
        >
          Export CSV
        </button>
      </div>

      <div className="sa-card">
        <form className="sa-toolbar" onSubmit={handleApplyFilters} style={{ flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12 }}>
            From{' '}
            <input
              className="sa-input"
              type="date"
              aria-label="From date"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
            />
          </label>
          <label style={{ fontSize: 12 }}>
            To{' '}
            <input
              className="sa-input"
              type="date"
              aria-label="To date"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
            />
          </label>
          <select
            className="sa-select"
            style={{ width: 190 }}
            aria-label="Filter by tenant"
            value={businessIdInput}
            onChange={(e) => setBusinessIdInput(e.target.value)}
          >
            <option value="">All tenants</option>
            {tenantsList.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            className="sa-select"
            style={{ width: 160 }}
            aria-label="Filter by provider"
            value={providerInput}
            onChange={(e) => setProviderInput(e.target.value as PlatformAiProvider | '')}
          >
            <option value="">All providers</option>
            <option value="gemini">gemini</option>
            <option value="mock">mock</option>
            <option value="unrecorded">unrecorded</option>
          </select>
          <input
            className="sa-input"
            style={{ width: 180 }}
            type="text"
            aria-label="Filter by model"
            placeholder="Model (e.g. gemini-2.5-flash-lite)"
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
          />
          <button type="submit" className="sa-btn primary">
            Apply Filters
          </button>
          <button type="button" className="sa-btn" onClick={handleResetFilters}>
            Reset
          </button>
        </form>

        {filterError && (
          <div className="sa-alert error" role="alert" style={{ marginTop: 10 }}>
            {filterError}
          </div>
        )}
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
            <span>{error}</span>
            <button type="button" className="sa-btn" onClick={() => void loadAnalytics()}>
              Retry
            </button>
          </div>
        </div>
      )}

      {loading && !overview ? (
        <div className="sa-card">
          <div className="sa-empty">Loading AI usage analytics...</div>
        </div>
      ) : (
        overview &&
        metrics && (
          <>
            <div className="sa-alert info" role="status">
              <strong>Estimated Cost: Unavailable.</strong> {metrics.cost.reason}{' '}
              {metrics.failedRequestsUnavailableReason}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                gap: 12,
              }}
            >
              <div className="sa-card" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  Total AI Responses
                </div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>
                  {metrics.totalResponses.toLocaleString()}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  Completed: {metrics.completedResponses} &middot; Abstained:{' '}
                  {metrics.abstainedResponses} ({abstainRate}%)
                </div>
              </div>

              <div className="sa-card" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Input Tokens</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>
                  {metrics.tokens.input.toLocaleString()}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  Recorded on {metrics.tokens.responsesWithUsage} response(s)
                </div>
              </div>

              <div className="sa-card" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Output Tokens</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>
                  {metrics.tokens.output.toLocaleString()}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  Exact cache: {metrics.exactCacheHits} &middot; Semantic:{' '}
                  {metrics.semanticCacheHits}
                </div>
              </div>

              <div className="sa-card" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Total Tokens</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>
                  {metrics.tokens.total.toLocaleString()}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  Missing token metadata: {metrics.tokens.responsesWithoutUsage}
                </div>
              </div>

              <div className="sa-card" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Estimated Cost</div>
                <div style={{ fontSize: 20, fontWeight: 700 }}>Unavailable</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  Verified pricing not configured
                </div>
              </div>

              <div className="sa-card" style={{ padding: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  Tool Failures &amp; Latency
                </div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{metrics.toolFailures}</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  Avg latency:{' '}
                  {metrics.latencyMs.avg !== null ? `${metrics.latencyMs.avg} ms` : '—'} (P95:{' '}
                  {metrics.latencyMs.p95 !== null ? `${metrics.latencyMs.p95} ms` : '—'})
                </div>
              </div>
            </div>

            <div className="sa-card">
              <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Daily Usage Trends (UTC)</h3>
              {trends.length === 0 ? (
                <div className="sa-empty" style={{ padding: '12px 0' }}>
                  No recorded AI usage in the selected date range.
                </div>
              ) : (
                <div className="sa-table-wrap">
                  <table className="sa-table">
                    <thead>
                      <tr>
                        <th>Date (UTC)</th>
                        <th>Responses</th>
                        <th>Completed / Abstained</th>
                        <th>Input Tokens</th>
                        <th>Output Tokens</th>
                        <th>Total Tokens</th>
                        <th>Tool Failures</th>
                        <th>Avg Latency</th>
                      </tr>
                    </thead>
                    <tbody>
                      {trends.map((point) => (
                        <tr key={point.date}>
                          <td>
                            <span className="sa-mono">{point.date}</span>
                          </td>
                          <td>{point.totalResponses}</td>
                          <td>
                            {point.completedResponses} / {point.abstainedResponses}
                          </td>
                          <td>{point.inputTokens.toLocaleString()}</td>
                          <td>{point.outputTokens.toLocaleString()}</td>
                          <td>{point.totalTokens.toLocaleString()}</td>
                          <td>{point.toolFailures}</td>
                          <td>{point.latencyAvgMs !== null ? `${point.latencyAvgMs} ms` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))',
                gap: 14,
              }}
            >
              <div className="sa-card">
                <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Provider Breakdown</h3>
                {providers.length === 0 ? (
                  <div className="sa-empty" style={{ padding: '12px 0' }}>
                    No provider usage recorded.
                  </div>
                ) : (
                  <div className="sa-table-wrap">
                    <table className="sa-table">
                      <thead>
                        <tr>
                          <th>Provider</th>
                          <th>Responses</th>
                          <th>Total Tokens</th>
                          <th>Tool Failures</th>
                          <th>Avg Latency</th>
                        </tr>
                      </thead>
                      <tbody>
                        {providers.map((row) => (
                          <tr key={row.provider}>
                            <td>
                              <span className="sa-badge">{row.provider}</span>
                            </td>
                            <td>{row.totalResponses}</td>
                            <td>{row.totalTokens.toLocaleString()}</td>
                            <td>{row.toolFailures}</td>
                            <td>{row.latencyAvgMs !== null ? `${row.latencyAvgMs} ms` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="sa-card">
                <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Model Analytics</h3>
                {models.length === 0 ? (
                  <div className="sa-empty" style={{ padding: '12px 0' }}>
                    No model usage recorded.
                  </div>
                ) : (
                  <div className="sa-table-wrap">
                    <table className="sa-table">
                      <thead>
                        <tr>
                          <th>Provider</th>
                          <th>Model</th>
                          <th>Responses</th>
                          <th>Total Tokens</th>
                          <th>Tool Failures</th>
                        </tr>
                      </thead>
                      <tbody>
                        {models.map((row) => (
                          <tr key={`${row.provider}-${row.model}`}>
                            <td>
                              <span className="sa-badge">{row.provider}</span>
                            </td>
                            <td>
                              <span className="sa-mono">{row.model}</span>
                            </td>
                            <td>{row.totalResponses}</td>
                            <td>{row.totalTokens.toLocaleString()}</td>
                            <td>{row.toolFailures}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            <div className="sa-card">
              <div
                className="sa-toolbar"
                style={{ justifyContent: 'space-between', marginBottom: 10 }}
              >
                <h3 style={{ margin: 0, fontSize: 15 }}>Tenant AI Usage</h3>
                <div className="sa-row-actions">
                  <select
                    className="sa-select"
                    style={{ width: 170 }}
                    aria-label="Sort tenants by"
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(e.target.value as PlatformAiUsageTenantSortBy);
                      setTenantOffset(0);
                    }}
                  >
                    <option value="totalTokens">Sort: Total tokens</option>
                    <option value="totalResponses">Sort: Responses</option>
                    <option value="toolFailures">Sort: Tool failures</option>
                    <option value="businessName">Sort: Business name</option>
                  </select>
                  <select
                    className="sa-select"
                    style={{ width: 120 }}
                    aria-label="Sort order"
                    value={sortOrder}
                    onChange={(e) => {
                      setSortOrder(e.target.value as 'asc' | 'desc');
                      setTenantOffset(0);
                    }}
                  >
                    <option value="desc">Desc</option>
                    <option value="asc">Asc</option>
                  </select>
                </div>
              </div>

              {tenantRows.length === 0 ? (
                <div className="sa-empty" style={{ padding: '12px 0' }}>
                  No tenants matched the selected filters.
                </div>
              ) : (
                <>
                  <div className="sa-table-wrap">
                    <table className="sa-table">
                      <thead>
                        <tr>
                          <th>Business Name</th>
                          <th>Responses</th>
                          <th>Input Tokens</th>
                          <th>Output Tokens</th>
                          <th>Total Tokens</th>
                          <th>Est. Cost</th>
                          <th>Tool Failures</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tenantRows.map((row) => (
                          <tr key={row.businessId}>
                            <td>
                              <strong>{row.businessName}</strong>
                              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                                {row.businessStatus}
                              </div>
                            </td>
                            <td>{row.totalResponses}</td>
                            <td>{row.inputTokens.toLocaleString()}</td>
                            <td>{row.outputTokens.toLocaleString()}</td>
                            <td>{row.totalTokens.toLocaleString()}</td>
                            <td>Unavailable</td>
                            <td>{row.toolFailures}</td>
                            <td>
                              <button
                                type="button"
                                className="sa-btn"
                                onClick={() => void handleInspectTenant(row.businessId)}
                              >
                                Inspect
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="sa-pagination" style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                      Showing {startItem}-{endItem} of {tenantTotal} tenants (page{' '}
                      {pagination.currentPage} of {pagination.totalPages})
                    </div>
                    <div className="sa-row-actions">
                      <button
                        type="button"
                        className="sa-btn"
                        disabled={!pagination.hasPrevious}
                        onClick={() =>
                          setTenantOffset(getPreviousOffset(tenantOffset, TENANT_PAGE_LIMIT))
                        }
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        className="sa-btn"
                        disabled={!pagination.hasNext}
                        onClick={() =>
                          setTenantOffset(
                            getNextOffset(tenantOffset, TENANT_PAGE_LIMIT, tenantTotal),
                          )
                        }
                      >
                        Next
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            <AiUsageChannelsPanel />

            <AiUsageTenantDetailPanel
              tenant={selectedTenant}
              loading={detailLoading}
              error={detailError}
              onClose={() => {
                detailControllerRef.current?.abort();
                setSelectedTenant(null);
                setDetailError(null);
              }}
            />
          </>
        )
      )}
    </div>
  );
}

