import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  disablePlatformWidget,
  enablePlatformWidget,
  fetchPlatformMobileApps,
  fetchPlatformTenants,
  fetchPlatformWidgetDetail,
  fetchPlatformWidgets,
  type PlatformMobileAppOverview,
} from '../../services/platform-api.ts';
import type {
  PlatformTenantSummary,
  PlatformWidgetDetail,
  PlatformWidgetHealthStatus,
  PlatformWidgetStatus,
  PlatformWidgetSummary,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { WidgetActionModal } from './WidgetActionModal.tsx';
import { WidgetDetailPanel } from './WidgetDetailPanel.tsx';
import { WidgetHealthBadge } from './WidgetHealthBadge.tsx';

const PAGE_LIMIT = 50;

interface WidgetsViewProps {
  onViewAuditLogs: (installationId: string) => void;
}

export function WidgetsView({ onViewAuditLogs }: WidgetsViewProps) {
  const [widgets, setWidgets] = useState<PlatformWidgetSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [businessIdFilter, setBusinessIdFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<PlatformWidgetStatus | ''>('');
  const [healthFilter, setHealthFilter] = useState<PlatformWidgetHealthStatus | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [mobileApps, setMobileApps] = useState<PlatformMobileAppOverview[]>([]);
  const [selectedWidget, setSelectedWidget] = useState<PlatformWidgetDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<{
    widget: PlatformWidgetSummary;
    action: 'disable' | 'enable';
  } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const listControllerRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const loadWidgets = useCallback(async () => {
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchPlatformWidgets(
        {
          ...(businessIdFilter ? { businessId: businessIdFilter } : {}),
          status: statusFilter,
          healthStatus: healthFilter,
          search: appliedSearch,
          limit: PAGE_LIMIT,
          offset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setWidgets(res.widgets);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load widget installations.',
      );
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setLoading(false);
      }
    }
  }, [businessIdFilter, statusFilter, healthFilter, appliedSearch, offset]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadWidgets();
    });
    return () => {
      listControllerRef.current?.abort();
    };
  }, [loadWidgets]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlatformTenants({ limit: 100, offset: 0 }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setTenants(res.tenants);
        }
      })
      .catch(() => {
        // Non-blocking: tenant dropdown stays empty if tenant directory fails.
      });
    return () => {
      controller.abort();
      detailControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchPlatformMobileApps({ signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setMobileApps(res.mobileApps);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function handleInspectWidget(installationId: string) {
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    const seq = ++detailSeqRef.current;

    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchPlatformWidgetDetail(installationId, { signal: controller.signal });
      if (controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setSelectedWidget(res.widget);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setDetailError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load widget details.',
      );
    } finally {
      if (!controller.signal.aborted && seq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    setAppliedSearch(searchInput.trim());
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setBusinessIdFilter('');
    setStatusFilter('');
    setHealthFilter('');
    setOffset(0);
  }

  async function handleConfirmModal(reason: string | null) {
    if (!modalState || submittingAction) {
      return;
    }

    setSubmittingAction(true);
    setModalError(null);
    try {
      const { widget, action } = modalState;
      const res =
        action === 'disable'
          ? await disablePlatformWidget(widget.id, reason ?? '')
          : await enablePlatformWidget(widget.id, reason ?? undefined);

      const actionLabel =
        action === 'disable'
          ? `Disabled widget "${res.widget.name}" and revoked ${res.revokedVisitorSessionCount} active visitor session(s).`
          : `Enabled widget "${res.widget.name}".`;

      setActionBanner(`${actionLabel} Audit ID: ${res.auditLogId}`);
      setModalState(null);
      setModalError(null);
      if (selectedWidget?.id === res.widget.id) {
        setSelectedWidget(res.widget);
      }
      await loadWidgets();
    } catch (err) {
      setModalError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to update widget installation.',
      );
    } finally {
      setSubmittingAction(false);
    }
  }

  const pagination = computePaginationInfo(offset, PAGE_LIMIT, total);
  const startItem = total === 0 ? 0 : offset + 1;
  const endItem = Math.min(total, offset + widgets.length);
  const hasFilters = Boolean(appliedSearch || businessIdFilter || statusFilter || healthFilter);

  useEffect(() => {
    const controller = new AbortController();
    fetchPlatformMobileApps({ signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setMobileApps(res.mobileApps);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  return (
    <div className="sa-stack">
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Widgets</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          Inspect tenant widget installations, allowed origins, visitor session usage, diagnostics,
          and status controls.
        </p>
      </div>

      {actionBanner && (
        <div className="sa-alert info" role="status">
          {actionBanner}
        </div>
      )}

      <div className="sa-card">
        <form className="sa-toolbar" onSubmit={handleSearchSubmit}>
          <input
            className="sa-input"
            style={{ minWidth: 220, flex: '1 1 220px' }}
            type="search"
            aria-label="Search widgets by name, tenant, or assistant"
            placeholder="Search widget, tenant, or assistant..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select
            className="sa-select"
            style={{ width: 180 }}
            aria-label="Filter by tenant"
            value={businessIdFilter}
            onChange={(e) => {
              setBusinessIdFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All tenants</option>
            {tenants.map((tenant) => (
              <option key={tenant.id} value={tenant.id}>
                {tenant.name}
              </option>
            ))}
          </select>
          <select
            className="sa-select"
            style={{ width: 150 }}
            aria-label="Filter by widget status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as PlatformWidgetStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </select>
          <select
            className="sa-select"
            style={{ width: 170 }}
            aria-label="Filter by widget health"
            value={healthFilter}
            onChange={(e) => {
              setHealthFilter(e.target.value as PlatformWidgetHealthStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All health states</option>
            <option value="healthy">Healthy</option>
            <option value="misconfigured">Misconfigured</option>
            <option value="disabled">Disabled</option>
            <option value="suspended">Suspended</option>
          </select>
          <button type="submit" className="sa-btn primary">
            Search
          </button>
          {hasFilters && (
            <button type="button" className="sa-btn" onClick={handleResetFilters}>
              Reset
            </button>
          )}
        </form>

        {error && (
          <div className="sa-alert error" role="alert" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}

        {loading ? (
          <div className="sa-empty">Loading widget installations...</div>
        ) : widgets.length === 0 ? (
          <div className="sa-empty">No widget installations matched the current filters.</div>
        ) : (
          <>
            <div className="sa-table-wrap" style={{ marginTop: 14 }}>
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Widget &amp; Tenant</th>
                    <th>Status</th>
                    <th>Health</th>
                    <th>Origins &amp; Sessions</th>
                    <th>Usage</th>
                    <th>Last Session</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {widgets.map((widget) => (
                    <tr key={widget.id}>
                      <td>
                        <strong>{widget.name}</strong>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {widget.businessName} &middot; {widget.assistantDisplayName}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`sa-badge ${widget.status === 'active' ? 'active' : 'suspended'}`}
                        >
                          {widget.status}
                        </span>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          {widget.template}
                        </div>
                      </td>
                      <td>
                        <WidgetHealthBadge status={widget.healthStatus} />
                      </td>
                      <td>
                        <div>{widget.allowedOriginsCount} origin(s)</div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {widget.activeSessionsCount} active / {widget.totalSessionsCount} total
                        </div>
                      </td>
                      <td>
                        <div>{widget.totalConversationsCount} convs</div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {widget.totalTurnsCount} turns
                        </div>
                      </td>
                      <td>{formatDateTime(widget.lastSessionAt)}</td>
                      <td>
                        <div className="sa-row-actions">
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => void handleInspectWidget(widget.id)}
                          >
                            Inspect
                          </button>
                          {widget.status === 'active' ? (
                            <button
                              type="button"
                              className="sa-btn danger"
                              onClick={() => {
                                setModalError(null);
                                setModalState({ widget, action: 'disable' });
                              }}
                            >
                              Disable
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="sa-btn primary"
                              onClick={() => {
                                setModalError(null);
                                setModalState({ widget, action: 'enable' });
                              }}
                            >
                              Enable
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="sa-pagination" style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Showing {startItem}-{endItem} of {total} widget installations (page{' '}
                {pagination.currentPage} of {pagination.totalPages})
              </div>
              <div className="sa-row-actions">
                <button
                  type="button"
                  className="sa-btn"
                  disabled={!pagination.hasPrevious}
                  onClick={() => setOffset(getPreviousOffset(offset, PAGE_LIMIT))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="sa-btn"
                  disabled={!pagination.hasNext}
                  onClick={() => setOffset(getNextOffset(offset, PAGE_LIMIT, total))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      <WidgetDetailPanel
        widget={selectedWidget}
        loading={detailLoading}
        error={detailError}
        onClose={() => {
          detailControllerRef.current?.abort();
          setSelectedWidget(null);
          setDetailError(null);
        }}
        onRequestAction={(widget, action) => {
          setModalError(null);
          setModalState({ widget, action });
        }}
        onViewAuditLogs={onViewAuditLogs}
      />

      {modalState && (
        <WidgetActionModal
          widget={modalState.widget}
          action={modalState.action}
          submitting={submittingAction}
          apiError={modalError}
          onCancel={() => {
            if (!submittingAction) {
              setModalState(null);
              setModalError(null);
            }
          }}
          onConfirm={handleConfirmModal}
        />
      )}

      <section className="sa-card" style={{ marginTop: 24 }}>
        <h2 style={{ margin: '0 0 12px' }}>Tenant Mobile Apps UI Overview</h2>
        {mobileApps.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', margin: 0 }}>No registered mobile apps yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>App</th>
                  <th>Mode</th>
                  <th>Theme</th>
                  <th>Language</th>
                  <th>Header Title</th>
                  <th>Handoff</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {mobileApps.map((app) => (
                  <tr key={app.id}>
                    <td>{app.businessName}</td>
                    <td>{app.name}</td>
                    <td>{app.config.ui?.mode ?? 'prebuilt'}</td>
                    <td>{app.config.ui?.theme ?? 'light'}</td>
                    <td>{app.config.ui?.language ?? 'en'}</td>
                    <td>{app.config.ui?.headerTitle ?? 'Support Chat'}</td>
                    <td>{app.config.ui?.showHandoff !== false ? 'Shown' : 'Hidden'}</td>
                    <td>{app.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

