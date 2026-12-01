import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  fetchPlatformKnowledgeBaseDetail,
  fetchPlatformKnowledgeBases,
  invalidatePlatformKnowledgeCache,
  retryPlatformKnowledgeDocumentVersion,
} from '../../services/platform-api.ts';
import type {
  PlatformKnowledgeBaseDetail,
  PlatformKnowledgeBaseDocument,
  PlatformKnowledgeBaseHealthStatus,
  PlatformKnowledgeBaseSummary,
  PlatformKnowledgeDocumentStatus,
  PlatformKnowledgeDocumentVisibility,
  PlatformQdrantHealthSummary,
  TenantStatus,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { formatBytes, formatDateTime } from '../../utils/validation.ts';
import {
  KnowledgeBaseActionModal,
  type KnowledgeBaseModalState,
} from './KnowledgeBaseActionModal.tsx';
import { KnowledgeBaseDetailPanel } from './KnowledgeBaseDetailPanel.tsx';
import { KnowledgeBaseHealthBadge } from './KnowledgeBaseHealthBadge.tsx';

const PAGE_LIMIT = 50;
const DOC_PAGE_LIMIT = 25;

interface KnowledgeBasesViewProps {
  onViewAuditLogs: (businessId: string) => void;
}

export function KnowledgeBasesView({ onViewAuditLogs }: KnowledgeBasesViewProps) {
  const [knowledgeBases, setKnowledgeBases] = useState<PlatformKnowledgeBaseSummary[]>([]);
  const [qdrantHealth, setQdrantHealth] = useState<PlatformQdrantHealthSummary | null>(null);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [tenantStatusFilter, setTenantStatusFilter] = useState<TenantStatus | ''>('');
  const [healthFilter, setHealthFilter] = useState<PlatformKnowledgeBaseHealthStatus | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const [selectedBusinessId, setSelectedBusinessId] = useState<string | null>(null);
  const [selectedKb, setSelectedKb] = useState<PlatformKnowledgeBaseDetail | null>(null);
  const [documents, setDocuments] = useState<PlatformKnowledgeBaseDocument[]>([]);
  const [documentsTotal, setDocumentsTotal] = useState(0);
  const [documentsOffset, setDocumentsOffset] = useState(0);
  const [docSearchInput, setDocSearchInput] = useState('');
  const [appliedDocSearch, setAppliedDocSearch] = useState('');
  const [docStatusFilter, setDocStatusFilter] = useState<PlatformKnowledgeDocumentStatus | ''>('');
  const [docVisibilityFilter, setDocVisibilityFilter] = useState<
    PlatformKnowledgeDocumentVisibility | ''
  >('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<KnowledgeBaseModalState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const listControllerRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const loadKnowledgeBases = useCallback(async () => {
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchPlatformKnowledgeBases(
        {
          status: tenantStatusFilter,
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
      setKnowledgeBases(res.knowledgeBases);
      setQdrantHealth(res.qdrantHealth);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load knowledge bases.',
      );
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setLoading(false);
      }
    }
  }, [tenantStatusFilter, healthFilter, appliedSearch, offset]);

  const loadKnowledgeBaseDetail = useCallback(
    async (businessId: string) => {
      detailControllerRef.current?.abort();
      const controller = new AbortController();
      detailControllerRef.current = controller;
      const seq = ++detailSeqRef.current;

      setDetailLoading(true);
      setDetailError(null);
      try {
        const res = await fetchPlatformKnowledgeBaseDetail(
          businessId,
          {
            documentStatus: docStatusFilter,
            visibility: docVisibilityFilter,
            search: appliedDocSearch,
            limit: DOC_PAGE_LIMIT,
            offset: documentsOffset,
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted || seq !== detailSeqRef.current) {
          return;
        }
        setSelectedKb(res.knowledgeBase);
        setDocuments(res.documents);
        setDocumentsTotal(res.pagination.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted || seq !== detailSeqRef.current) {
          return;
        }
        setDetailError(
          err instanceof ApiClientError
            ? `${err.message} (${err.code})`
            : 'Failed to load knowledge base details.',
        );
      } finally {
        if (!controller.signal.aborted && seq === detailSeqRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [docStatusFilter, docVisibilityFilter, appliedDocSearch, documentsOffset],
  );

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadKnowledgeBases();
    });
    return () => {
      listControllerRef.current?.abort();
    };
  }, [loadKnowledgeBases]);

  useEffect(() => {
    if (!selectedBusinessId) {
      return;
    }
    void Promise.resolve().then(() => {
      void loadKnowledgeBaseDetail(selectedBusinessId);
    });
    return () => {
      detailControllerRef.current?.abort();
    };
  }, [selectedBusinessId, loadKnowledgeBaseDetail]);

  function handleInspectKnowledgeBase(businessId: string) {
    setDocumentsOffset(0);
    setDocSearchInput('');
    setAppliedDocSearch('');
    setDocStatusFilter('');
    setDocVisibilityFilter('');
    setSelectedBusinessId(businessId);
  }

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    setAppliedSearch(searchInput.trim());
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setTenantStatusFilter('');
    setHealthFilter('');
    setOffset(0);
  }

  async function handleConfirmModal(reason: string) {
    if (!modalState || submittingAction) {
      return;
    }

    setSubmittingAction(true);
    setModalError(null);
    try {
      if (modalState.kind === 'invalidate-cache') {
        const res = await invalidatePlatformKnowledgeCache(
          modalState.knowledgeBase.businessId,
          reason,
        );
        setActionBanner(
          `Invalidated retrieval cache for ${modalState.knowledgeBase.businessName} (epoch ${res.knowledgeEpoch}). Audit ID: ${res.auditLogId}`,
        );
      } else {
        const versionId = modalState.document.latestVersionId;
        if (!versionId) {
          setModalError('No failed document version ID is available for retry.');
          setSubmittingAction(false);
          return;
        }
        const res = await retryPlatformKnowledgeDocumentVersion(
          modalState.document.id,
          versionId,
          reason,
        );
        setActionBanner(
          `Queued ingestion retry for ${modalState.document.title} (v${res.versionNumber}). Audit ID: ${res.auditLogId}`,
        );
      }

      setModalState(null);
      setModalError(null);
      await loadKnowledgeBases();
      if (selectedBusinessId) {
        await loadKnowledgeBaseDetail(selectedBusinessId);
      }
    } catch (err) {
      setModalError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to apply knowledge base action.',
      );
    } finally {
      setSubmittingAction(false);
    }
  }

  const pagination = computePaginationInfo(offset, PAGE_LIMIT, total);
  const startItem = total === 0 ? 0 : offset + 1;
  const endItem = Math.min(total, offset + knowledgeBases.length);
  const hasFilters = Boolean(appliedSearch || tenantStatusFilter || healthFilter);

  return (
    <div className="sa-stack">
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Knowledge Bases</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          Inspect tenant document storage, indexing pipelines, ingestion failures, and Qdrant vector
          collection health.
        </p>
      </div>

      {actionBanner && (
        <div className="sa-alert info" role="status">
          {actionBanner}
        </div>
      )}

      {qdrantHealth && (
        <div className="sa-card">
          <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>Qdrant &amp; Vector Indexing Health</h3>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                AI Vector Service:{' '}
                <span
                  className={`sa-badge ${
                    qdrantHealth.aiServiceStatus === 'ready' ? 'active' : 'suspended'
                  }`}
                >
                  {qdrantHealth.aiServiceStatus}
                </span>{' '}
                &middot; Collections: <strong>{qdrantHealth.collectionsCount}</strong> &middot;
                Cleanup failed: <strong>{qdrantHealth.failedCleanupJobsTotal}</strong> &middot;
                Cleanup pending: <strong>{qdrantHealth.pendingCleanupJobsTotal}</strong>
              </div>
            </div>
          </div>

          {qdrantHealth.collections.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
              No indexed Qdrant collections recorded yet.
            </div>
          ) : (
            <div className="sa-table-wrap">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Collection</th>
                    <th>Indexed Versions</th>
                    <th>Total Chunks</th>
                    <th>Embedding Model</th>
                    <th>Last Indexed</th>
                  </tr>
                </thead>
                <tbody>
                  {qdrantHealth.collections.map((col) => (
                    <tr key={col.name}>
                      <td>
                        <span className="sa-mono">{col.name}</span>
                      </td>
                      <td>{col.indexedVersionCount}</td>
                      <td>{col.totalChunks.toLocaleString()}</td>
                      <td>
                        {col.embeddingModel ?? '—'}
                        {col.embeddingDimensions ? ` (${col.embeddingDimensions}d)` : ''}
                      </td>
                      <td>{formatDateTime(col.lastIndexedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="sa-card">
        <form className="sa-toolbar" onSubmit={handleSearchSubmit}>
          <input
            className="sa-input"
            style={{ minWidth: 220, flex: '1 1 220px' }}
            type="search"
            aria-label="Search knowledge bases by tenant name"
            placeholder="Search tenant name..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select
            className="sa-select"
            style={{ width: 170 }}
            aria-label="Filter by tenant status"
            value={tenantStatusFilter}
            onChange={(e) => {
              setTenantStatusFilter(e.target.value as TenantStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All tenant statuses</option>
            <option value="active">Active tenants</option>
            <option value="suspended">Suspended tenants</option>
          </select>
          <select
            className="sa-select"
            style={{ width: 170 }}
            aria-label="Filter by KB health"
            value={healthFilter}
            onChange={(e) => {
              setHealthFilter(e.target.value as PlatformKnowledgeBaseHealthStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All health states</option>
            <option value="healthy">Healthy</option>
            <option value="degraded">Degraded</option>
            <option value="empty">Empty</option>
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
          <div className="sa-empty">Loading knowledge bases...</div>
        ) : knowledgeBases.length === 0 ? (
          <div className="sa-empty">No tenant knowledge bases matched the current filters.</div>
        ) : (
          <>
            <div className="sa-table-wrap" style={{ marginTop: 14 }}>
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Tenant</th>
                    <th>Health</th>
                    <th>Documents</th>
                    <th>Storage &amp; Chunks</th>
                    <th>Jobs (Failed / Pending)</th>
                    <th>Last Indexed</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {knowledgeBases.map((kb) => (
                    <tr key={kb.businessId}>
                      <td>
                        <strong>{kb.businessName}</strong>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {kb.businessStatus} &middot; epoch {kb.knowledgeEpoch}
                        </div>
                      </td>
                      <td>
                        <KnowledgeBaseHealthBadge status={kb.healthStatus} />
                      </td>
                      <td>
                        <div>
                          {kb.totalDocuments} total ({kb.readyDocuments} ready)
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {kb.processingDocuments} processing &middot; {kb.failedDocuments} failed
                        </div>
                      </td>
                      <td>
                        <div>{formatBytes(kb.activeBytes)}</div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {kb.totalChunks.toLocaleString()} chunks
                        </div>
                      </td>
                      <td>
                        <div>
                          Ingest: {kb.failedIngestionJobs} / {kb.pendingIngestionJobs}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          Cleanup: {kb.failedCleanupJobs} / {kb.pendingCleanupJobs}
                        </div>
                      </td>
                      <td>{formatDateTime(kb.lastIndexedAt)}</td>
                      <td>
                        <div className="sa-row-actions">
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => handleInspectKnowledgeBase(kb.businessId)}
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => {
                              setModalError(null);
                              setModalState({ kind: 'invalidate-cache', knowledgeBase: kb });
                            }}
                          >
                            Invalidate Cache
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="sa-pagination" style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Showing {startItem}-{endItem} of {total} knowledge bases (page{' '}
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

      <KnowledgeBaseDetailPanel
        knowledgeBase={selectedKb}
        documents={documents}
        documentsTotal={documentsTotal}
        documentsLimit={DOC_PAGE_LIMIT}
        documentsOffset={documentsOffset}
        documentSearchInput={docSearchInput}
        documentStatusFilter={docStatusFilter}
        visibilityFilter={docVisibilityFilter}
        loading={detailLoading}
        error={detailError}
        onChangeDocumentSearchInput={setDocSearchInput}
        onSubmitDocumentSearch={(event) => {
          event.preventDefault();
          setDocumentsOffset(0);
          setAppliedDocSearch(docSearchInput.trim());
        }}
        onChangeDocumentStatusFilter={(value) => {
          setDocStatusFilter(value);
          setDocumentsOffset(0);
        }}
        onChangeVisibilityFilter={(value) => {
          setDocVisibilityFilter(value);
          setDocumentsOffset(0);
        }}
        onResetDocumentFilters={() => {
          setDocSearchInput('');
          setAppliedDocSearch('');
          setDocStatusFilter('');
          setDocVisibilityFilter('');
          setDocumentsOffset(0);
        }}
        onChangeDocumentsOffset={setDocumentsOffset}
        onClose={() => {
          detailControllerRef.current?.abort();
          setSelectedBusinessId(null);
          setSelectedKb(null);
          setDocuments([]);
          setDetailError(null);
        }}
        onRequestModal={(nextModal) => {
          setModalError(null);
          setModalState(nextModal);
        }}
        onViewAuditLogs={onViewAuditLogs}
      />

      {modalState && (
        <KnowledgeBaseActionModal
          modal={modalState}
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
