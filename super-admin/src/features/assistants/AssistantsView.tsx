import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  disablePlatformAssistantPublicAccess,
  enablePlatformAssistantPublicAccess,
  fetchPlatformAssistantDetail,
  fetchPlatformAssistants,
  fetchPlatformTenants,
} from '../../services/platform-api.ts';
import type {
  PlatformAssistantDetail,
  PlatformAssistantPublicAccessStatus,
  PlatformAssistantPublishState,
  PlatformAssistantSummary,
  PlatformTenantSummary,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { AssistantDetailPanel } from './AssistantDetailPanel.tsx';
import { AssistantHealthBadge } from './AssistantHealthBadge.tsx';
import { AssistantPublicAccessModal } from './AssistantPublicAccessModal.tsx';

const PAGE_LIMIT = 50;

interface AssistantsViewProps {
  onViewAuditLogs: (assistantId: string) => void;
}

export function AssistantsView({ onViewAuditLogs }: AssistantsViewProps) {
  const [assistants, setAssistants] = useState<PlatformAssistantSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [businessIdFilter, setBusinessIdFilter] = useState('');
  const [publishStateFilter, setPublishStateFilter] = useState<PlatformAssistantPublishState | ''>('');
  const [publicAccessFilter, setPublicAccessFilter] = useState<
    PlatformAssistantPublicAccessStatus | ''
  >('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [selectedAssistant, setSelectedAssistant] = useState<PlatformAssistantDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<{
    assistant: PlatformAssistantSummary;
    action: 'disable' | 'enable';
  } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const listControllerRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const loadAssistants = useCallback(async () => {
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchPlatformAssistants(
        {
          ...(businessIdFilter ? { businessId: businessIdFilter } : {}),
          publishState: publishStateFilter,
          publicAccessStatus: publicAccessFilter,
          search: appliedSearch,
          limit: PAGE_LIMIT,
          offset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setAssistants(res.assistants);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load AI assistants.',
      );
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setLoading(false);
      }
    }
  }, [businessIdFilter, publishStateFilter, publicAccessFilter, appliedSearch, offset]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadAssistants();
    });
    return () => {
      listControllerRef.current?.abort();
    };
  }, [loadAssistants]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlatformTenants({ limit: 100, offset: 0 }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setTenants(res.tenants);
        }
      })
      .catch(() => {
        // Non-blocking: tenant filter dropdown stays empty if tenant directory fails.
      });
    return () => {
      controller.abort();
      detailControllerRef.current?.abort();
    };
  }, []);

  async function handleInspectAssistant(assistantId: string) {
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    const seq = ++detailSeqRef.current;

    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchPlatformAssistantDetail(assistantId, { signal: controller.signal });
      if (controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setSelectedAssistant(res.assistant);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setDetailError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load assistant details.',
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
    setPublishStateFilter('');
    setPublicAccessFilter('');
    setOffset(0);
  }

  async function handleConfirmModal(reason: string | null) {
    if (!modalState || submittingAction) {
      return;
    }

    setSubmittingAction(true);
    setModalError(null);
    try {
      const { assistant, action } = modalState;
      const res =
        action === 'disable'
          ? await disablePlatformAssistantPublicAccess(assistant.id, reason ?? '')
          : await enablePlatformAssistantPublicAccess(assistant.id, reason ?? undefined);

      const actionLabel =
        action === 'disable'
          ? `Disabled ${res.updatedInstallationCount} widget installation(s) and revoked ${res.revokedVisitorSessionCount} visitor session(s) for ${res.assistant.displayName}.`
          : `Enabled ${res.updatedInstallationCount} widget installation(s) for ${res.assistant.displayName}.`;

      setActionBanner(`${actionLabel} Audit ID: ${res.auditLogId}`);
      setModalState(null);
      setModalError(null);
      if (selectedAssistant?.id === res.assistant.id) {
        setSelectedAssistant(res.assistant);
      }
      await loadAssistants();
    } catch (err) {
      setModalError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to update assistant public access.',
      );
    } finally {
      setSubmittingAction(false);
    }
  }

  const pagination = computePaginationInfo(offset, PAGE_LIMIT, total);
  const startItem = total === 0 ? 0 : offset + 1;
  const endItem = Math.min(total, offset + assistants.length);
  const hasFilters = Boolean(
    appliedSearch || businessIdFilter || publishStateFilter || publicAccessFilter,
  );

  return (
    <div className="sa-stack">
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>AI Assistants</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          Monitor tenant AI assistants, configuration metadata, usage, failures, and public widget
          exposure.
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
            aria-label="Search assistants by name or tenant"
            placeholder="Search assistant or tenant name..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select
            className="sa-select"
            style={{ width: 190 }}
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
            style={{ width: 160 }}
            aria-label="Filter by publish state"
            value={publishStateFilter}
            onChange={(e) => {
              setPublishStateFilter(e.target.value as PlatformAssistantPublishState | '');
              setOffset(0);
            }}
          >
            <option value="">All publish states</option>
            <option value="published">Published</option>
            <option value="draft_only">Draft only</option>
          </select>
          <select
            className="sa-select"
            style={{ width: 180 }}
            aria-label="Filter by public access"
            value={publicAccessFilter}
            onChange={(e) => {
              setPublicAccessFilter(e.target.value as PlatformAssistantPublicAccessStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All widget states</option>
            <option value="active">Widget active</option>
            <option value="disabled">Widget disabled</option>
            <option value="none">No widgets</option>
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
          <div className="sa-empty">Loading AI assistants...</div>
        ) : assistants.length === 0 ? (
          <div className="sa-empty">No AI assistants matched the current filters.</div>
        ) : (
          <>
            <div className="sa-table-wrap" style={{ marginTop: 14 }}>
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Assistant &amp; Tenant</th>
                    <th>Versions</th>
                    <th>Public Access</th>
                    <th>Health</th>
                    <th>Usage &amp; Failures</th>
                    <th>Last Activity</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {assistants.map((assistant) => (
                    <tr key={assistant.id}>
                      <td>
                        <strong>{assistant.displayName}</strong>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {assistant.businessName}
                          {assistant.locationName ? ` · ${assistant.locationName}` : ' · Default'}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`sa-badge ${assistant.publishState === 'published' ? 'active' : ''}`}
                        >
                          {assistant.publishState === 'published'
                            ? `v${assistant.publishedVersionNumber} published`
                            : 'draft only'}
                        </span>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          {assistant.totalVersions} version(s)
                        </div>
                      </td>
                      <td>
                        <span
                          className={`sa-badge ${
                            assistant.publicAccessStatus === 'active'
                              ? 'active'
                              : assistant.publicAccessStatus === 'disabled'
                                ? 'suspended'
                                : ''
                          }`}
                        >
                          {assistant.publicAccessStatus}
                        </span>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          {assistant.activeWidgetCount} active / {assistant.disabledWidgetCount}{' '}
                          disabled
                        </div>
                      </td>
                      <td>
                        <AssistantHealthBadge status={assistant.healthStatus} />
                      </td>
                      <td>
                        <div>
                          {assistant.conversationCount} convs &middot;{' '}
                          {assistant.assistantResponseCount} replies
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {assistant.toolFailureCount} tool failure(s)
                        </div>
                      </td>
                      <td>{formatDateTime(assistant.lastActivityAt)}</td>
                      <td>
                        <div className="sa-row-actions">
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => void handleInspectAssistant(assistant.id)}
                          >
                            Inspect
                          </button>
                          {assistant.activeWidgetCount > 0 && (
                            <button
                              type="button"
                              className="sa-btn danger"
                              onClick={() => {
                                setModalError(null);
                                setModalState({ assistant, action: 'disable' });
                              }}
                            >
                              Disable
                            </button>
                          )}
                          {assistant.activeWidgetCount === 0 && assistant.disabledWidgetCount > 0 && (
                            <button
                              type="button"
                              className="sa-btn primary"
                              onClick={() => {
                                setModalError(null);
                                setModalState({ assistant, action: 'enable' });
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
                Showing {startItem}-{endItem} of {total} assistants (page {pagination.currentPage} of{' '}
                {pagination.totalPages})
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

      <AssistantDetailPanel
        assistant={selectedAssistant}
        loading={detailLoading}
        error={detailError}
        onClose={() => {
          detailControllerRef.current?.abort();
          setSelectedAssistant(null);
          setDetailError(null);
        }}
        onRequestPublicAccessAction={(assistant, action) => {
          setModalError(null);
          setModalState({ assistant, action });
        }}
        onViewAuditLogs={onViewAuditLogs}
      />

      {modalState && (
        <AssistantPublicAccessModal
          assistant={modalState.assistant}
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
    </div>
  );
}
