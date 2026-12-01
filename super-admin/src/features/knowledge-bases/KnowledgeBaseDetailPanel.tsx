import type { FormEvent } from 'react';
import type {
  PlatformKnowledgeBaseDetail,
  PlatformKnowledgeBaseDocument,
  PlatformKnowledgeDocumentStatus,
  PlatformKnowledgeDocumentVisibility,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
} from '../../utils/pagination.ts';
import { formatBytes, formatDateTime } from '../../utils/validation.ts';
import type { KnowledgeBaseModalState } from './KnowledgeBaseActionModal.tsx';
import { KnowledgeBaseHealthBadge } from './KnowledgeBaseHealthBadge.tsx';

interface KnowledgeBaseDetailPanelProps {
  knowledgeBase: PlatformKnowledgeBaseDetail | null;
  documents: PlatformKnowledgeBaseDocument[];
  documentsTotal: number;
  documentsLimit: number;
  documentsOffset: number;
  documentSearchInput: string;
  documentStatusFilter: PlatformKnowledgeDocumentStatus | '';
  visibilityFilter: PlatformKnowledgeDocumentVisibility | '';
  loading: boolean;
  error: string | null;
  onChangeDocumentSearchInput: (value: string) => void;
  onSubmitDocumentSearch: (event: FormEvent) => void;
  onChangeDocumentStatusFilter: (value: PlatformKnowledgeDocumentStatus | '') => void;
  onChangeVisibilityFilter: (value: PlatformKnowledgeDocumentVisibility | '') => void;
  onResetDocumentFilters: () => void;
  onChangeDocumentsOffset: (offset: number) => void;
  onClose: () => void;
  onRequestModal: (modal: KnowledgeBaseModalState) => void;
  onViewAuditLogs: (businessId: string) => void;
}

export function KnowledgeBaseDetailPanel({
  knowledgeBase,
  documents,
  documentsTotal,
  documentsLimit,
  documentsOffset,
  documentSearchInput,
  documentStatusFilter,
  visibilityFilter,
  loading,
  error,
  onChangeDocumentSearchInput,
  onSubmitDocumentSearch,
  onChangeDocumentStatusFilter,
  onChangeVisibilityFilter,
  onResetDocumentFilters,
  onChangeDocumentsOffset,
  onClose,
  onRequestModal,
  onViewAuditLogs,
}: KnowledgeBaseDetailPanelProps) {
  if (!loading && !error && !knowledgeBase) {
    return null;
  }

  const pagination = computePaginationInfo(documentsOffset, documentsLimit, documentsTotal);
  const startItem = documentsTotal === 0 ? 0 : documentsOffset + 1;
  const endItem = Math.min(documentsTotal, documentsOffset + documents.length);

  return (
    <section className="sa-card" aria-label="Knowledge Base details">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {loading && !knowledgeBase
              ? 'Loading knowledge base details...'
              : knowledgeBase
                ? `Knowledge Base: ${knowledgeBase.businessName}`
                : 'Knowledge Base Details'}
          </h3>
          {knowledgeBase && (
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
              Tenant Status: <strong>{knowledgeBase.businessStatus}</strong> &middot; Epoch:{' '}
              <strong>{knowledgeBase.knowledgeEpoch}</strong> &middot;{' '}
              <span className="sa-mono">{knowledgeBase.businessId}</span>
            </div>
          )}
        </div>
        <button type="button" className="sa-btn" onClick={onClose}>
          Close
        </button>
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      {knowledgeBase && (
        <div className="sa-stack" style={{ gap: 16 }}>
          <div className="sa-row-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="sa-row-actions">
              <KnowledgeBaseHealthBadge status={knowledgeBase.healthStatus} />
              <span className="sa-badge">
                {knowledgeBase.publicDocuments} public / {knowledgeBase.staffOnlyDocuments} staff-only
              </span>
              <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Last indexed: {formatDateTime(knowledgeBase.lastIndexedAt)}
              </span>
            </div>

            <div className="sa-row-actions">
              <button
                type="button"
                className="sa-btn primary"
                onClick={() =>
                  onRequestModal({ kind: 'invalidate-cache', knowledgeBase })
                }
              >
                Invalidate Cache
              </button>
              <button
                type="button"
                className="sa-btn"
                onClick={() => onViewAuditLogs(knowledgeBase.businessId)}
              >
                View Audit Logs
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
              gap: 10,
            }}
          >
            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Documents</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{knowledgeBase.totalDocuments}</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Ready: {knowledgeBase.readyDocuments} &middot; Processing:{' '}
                {knowledgeBase.processingDocuments} &middot; Failed:{' '}
                {knowledgeBase.failedDocuments}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Storage Usage</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {formatBytes(knowledgeBase.activeBytes)}
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                All versions: {formatBytes(knowledgeBase.totalVersionBytes)} &middot;{' '}
                {knowledgeBase.totalChunks.toLocaleString()} chunks
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Ingestion Queue</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {knowledgeBase.failedIngestionJobs} failed
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Pending jobs: {knowledgeBase.pendingIngestionJobs}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Vector Cleanup</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {knowledgeBase.failedCleanupJobs} failed
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Pending: {knowledgeBase.pendingCleanupJobs} &middot; Collections:{' '}
                {knowledgeBase.qdrantCollections.length}
              </div>
            </div>
          </div>

          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            Read-only document metadata view (document text, chunk contents, and vector payloads are
            excluded for tenant data privacy).
            {knowledgeBase.qdrantCollections.length > 0 && (
              <>
                {' '}
                Qdrant collections:{' '}
                <span className="sa-mono">{knowledgeBase.qdrantCollections.join(', ')}</span>
              </>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>
              Documents ({documentsTotal})
            </h4>

            <form className="sa-toolbar" onSubmit={onSubmitDocumentSearch}>
              <input
                className="sa-input"
                style={{ minWidth: 200, flex: '1 1 200px' }}
                type="search"
                aria-label="Search documents by title or filename"
                placeholder="Search title or filename..."
                value={documentSearchInput}
                onChange={(e) => onChangeDocumentSearchInput(e.target.value)}
              />
              <select
                className="sa-select"
                style={{ width: 160 }}
                aria-label="Filter by document status"
                value={documentStatusFilter}
                onChange={(e) =>
                  onChangeDocumentStatusFilter(e.target.value as PlatformKnowledgeDocumentStatus | '')
                }
              >
                <option value="">All statuses</option>
                <option value="ready">Ready</option>
                <option value="processing">Processing</option>
                <option value="uploaded">Uploaded</option>
                <option value="failed">Failed</option>
              </select>
              <select
                className="sa-select"
                style={{ width: 150 }}
                aria-label="Filter by visibility"
                value={visibilityFilter}
                onChange={(e) =>
                  onChangeVisibilityFilter(e.target.value as PlatformKnowledgeDocumentVisibility | '')
                }
              >
                <option value="">All visibility</option>
                <option value="public">Public</option>
                <option value="staff_only">Staff only</option>
              </select>
              <button type="submit" className="sa-btn primary">
                Filter
              </button>
              {(documentSearchInput || documentStatusFilter || visibilityFilter) && (
                <button type="button" className="sa-btn" onClick={onResetDocumentFilters}>
                  Reset
                </button>
              )}
            </form>

            {documents.length === 0 ? (
              <div className="sa-empty" style={{ padding: '14px 0' }}>
                No documents matched the current filters.
              </div>
            ) : (
              <>
                <div className="sa-table-wrap" style={{ marginTop: 10 }}>
                  <table className="sa-table">
                    <thead>
                      <tr>
                        <th>Document</th>
                        <th>Status</th>
                        <th>Visibility</th>
                        <th>Size &amp; Chunks</th>
                        <th>Qdrant &amp; Indexed</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {documents.map((doc) => (
                        <tr key={doc.id}>
                          <td>
                            <strong>{doc.title}</strong>
                            <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                              {doc.sourceFilename ?? '—'} (v{doc.currentVersionNumber})
                              {doc.locationName ? ` · ${doc.locationName}` : ''}
                            </div>
                            {doc.failureReason && (
                              <div style={{ fontSize: 11, color: 'var(--color-danger, #b91c1c)', marginTop: 2 }}>
                                Failure: {doc.failureReason}
                              </div>
                            )}
                          </td>
                          <td>
                            <span
                              className={`sa-badge ${
                                doc.status === 'ready'
                                  ? 'active'
                                  : doc.status === 'failed'
                                    ? 'suspended'
                                    : ''
                              }`}
                            >
                              {doc.status}
                            </span>
                          </td>
                          <td>
                            <span className="sa-badge">{doc.visibility}</span>
                          </td>
                          <td>
                            <div>{formatBytes(doc.byteSize)}</div>
                            <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                              {doc.chunkCount} chunks
                            </div>
                          </td>
                          <td>
                            <div className="sa-mono" style={{ fontSize: 11 }}>
                              {doc.qdrantCollection ?? '—'}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                              {formatDateTime(doc.indexedAt)}
                            </div>
                          </td>
                          <td>
                            <div className="sa-row-actions">
                              {doc.latestVersionStatus === 'failed' && doc.latestVersionId ? (
                                <button
                                  type="button"
                                  className="sa-btn primary"
                                  onClick={() =>
                                    onRequestModal({ kind: 'retry-document', document: doc })
                                  }
                                >
                                  Retry
                                </button>
                              ) : (
                                <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                                  —
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="sa-pagination" style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Showing {startItem}-{endItem} of {documentsTotal} documents (page{' '}
                    {pagination.currentPage} of {pagination.totalPages})
                  </div>
                  <div className="sa-row-actions">
                    <button
                      type="button"
                      className="sa-btn"
                      disabled={!pagination.hasPrevious}
                      onClick={() =>
                        onChangeDocumentsOffset(getPreviousOffset(documentsOffset, documentsLimit))
                      }
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="sa-btn"
                      disabled={!pagination.hasNext}
                      onClick={() =>
                        onChangeDocumentsOffset(
                          getNextOffset(documentsOffset, documentsLimit, documentsTotal),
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

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>
              Recent Ingestion &amp; Vector Cleanup Failures ({knowledgeBase.recentFailures.length})
            </h4>
            {knowledgeBase.recentFailures.length === 0 ? (
              <div className="sa-empty" style={{ padding: '10px 0' }}>
                No recent ingestion or vector cleanup failures.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Job Type</th>
                      <th>Document</th>
                      <th>Attempts</th>
                      <th>Error</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {knowledgeBase.recentFailures.map((failure) => (
                      <tr key={`${failure.jobKind}-${failure.id}`}>
                        <td>
                          <span className="sa-badge suspended">{failure.jobKind}</span>
                        </td>
                        <td>{failure.documentTitle}</td>
                        <td>
                          {failure.attemptCount}/{failure.maxAttempts}
                        </td>
                        <td>{failure.lastError ?? '—'}</td>
                        <td>{formatDateTime(failure.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
