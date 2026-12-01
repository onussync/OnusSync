import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { fetchPlatformAuditLogs } from '../../services/platform-api.ts';
import type { PlatformAuditLogEntry } from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { formatDateTime, isValidUuid } from '../../utils/validation.ts';

const PAGE_LIMIT = 50;

interface AuditLogsViewProps {
  initialTargetId?: string;
  onClearInitialTarget?: () => void;
}

export function AuditLogsView({
  initialTargetId = '',
  onClearInitialTarget,
}: AuditLogsViewProps) {
  const [logs, setLogs] = useState<PlatformAuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [actionFilter, setActionFilter] = useState('');
  const [targetIdInput, setTargetIdInput] = useState(initialTargetId);
  const [appliedTargetId, setAppliedTargetId] = useState(
    initialTargetId && isValidUuid(initialTargetId) ? initialTargetId.trim().toLowerCase() : '',
  );
  const [targetIdError, setTargetIdError] = useState<string | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const activeControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const loadLogs = useCallback(async () => {
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setError(null);
    setExpandedLogId(null);
    try {
      const res = await fetchPlatformAuditLogs(
        {
          targetId: appliedTargetId || undefined,
          action: actionFilter || undefined,
          limit: PAGE_LIMIT,
          offset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      setLogs(res.auditLogs);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load audit logs.',
      );
    } finally {
      if (!controller.signal.aborted && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [actionFilter, appliedTargetId, offset]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadLogs();
    });
    return () => {
      activeControllerRef.current?.abort();
    };
  }, [loadLogs]);

  function handleActionFilterChange(nextAction: string) {
    setOffset(0);
    setActionFilter(nextAction);
  }

  function handleTargetSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = targetIdInput.trim();
    if (!trimmed) {
      setTargetIdError(null);
      setOffset(0);
      setAppliedTargetId('');
      onClearInitialTarget?.();
      return;
    }
    if (!isValidUuid(trimmed)) {
      setTargetIdError('Target ID must be a valid UUID.');
      return;
    }
    setTargetIdError(null);
    setOffset(0);
    setAppliedTargetId(trimmed.toLowerCase());
  }

  function handleResetFilters() {
    setTargetIdInput('');
    setAppliedTargetId('');
    setTargetIdError(null);
    setActionFilter('');
    setOffset(0);
    onClearInitialTarget?.();
  }

  const pagination = computePaginationInfo(offset, PAGE_LIMIT, total);

  return (
    <div>
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20 }}>Platform Audit Logs</h2>
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 4 }}>
            Immutable history of platform-admin lifecycle actions ({total} total)
          </div>
        </div>
        <button type="button" className="sa-btn" onClick={() => void loadLogs()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      {targetIdError && (
        <div className="sa-alert error" role="alert">
          {targetIdError}
        </div>
      )}

      <div className="sa-card">
        <form onSubmit={handleTargetSubmit} className="sa-toolbar">
          <input
            className="sa-input sa-mono"
            style={{ maxWidth: 320 }}
            type="search"
            aria-label="Filter by target UUID"
            placeholder="Filter by target UUID..."
            value={targetIdInput}
            onChange={(e) => {
              setTargetIdInput(e.target.value);
              if (targetIdError) {
                setTargetIdError(null);
              }
            }}
          />
          <select
            className="sa-select"
            style={{ width: 200 }}
            aria-label="Filter by action"
            value={actionFilter}
            onChange={(e) => handleActionFilterChange(e.target.value)}
          >
            <option value="">All actions</option>
            <option value="tenant.suspended">tenant.suspended</option>
            <option value="tenant.activated">tenant.activated</option>
          </select>
          <button type="submit" className="sa-btn primary">
            Apply
          </button>
          <button type="button" className="sa-btn" onClick={handleResetFilters}>
            Reset
          </button>
        </form>

        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Target</th>
                <th>Reason</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={6} style={{ color: 'var(--color-text-muted)' }}>
                    Loading audit logs...
                  </td>
                </tr>
              )}
              {!loading && logs.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ color: 'var(--color-text-muted)' }}>
                    No audit events match the current filters.
                  </td>
                </tr>
              )}
              {!loading &&
                logs.map((entry) => {
                  const isExpanded = expandedLogId === entry.id;
                  return (
                    <Fragment key={entry.id}>
                      <tr>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(entry.createdAt)}</td>
                        <td>
                          <div>{entry.actorDisplayName}</div>
                          <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
                            {entry.actorEmail}
                          </div>
                        </td>
                        <td>
                          <span className="sa-mono">{entry.action}</span>
                        </td>
                        <td>
                          <div>{entry.targetType}</div>
                          {entry.targetId && (
                            <div className="sa-mono" style={{ color: 'var(--color-text-muted)' }}>
                              {entry.targetId}
                            </div>
                          )}
                        </td>
                        <td>{entry.reason ?? '—'}</td>
                        <td>
                          <button
                            type="button"
                            className="sa-btn"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedLogId(isExpanded ? null : entry.id)}
                          >
                            {isExpanded ? 'Hide' : 'Inspect'}
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={6} className="sa-audit-detail-cell">
                            <div className="sa-audit-detail-grid">
                              <div>
                                <span className="sa-stat-label">Audit ID:</span>{' '}
                                <span className="sa-mono">{entry.id}</span>
                              </div>
                              <div>
                                <span className="sa-stat-label">Request ID:</span>{' '}
                                <span className="sa-mono">{entry.requestId ?? '—'}</span>
                              </div>
                              <div>
                                <span className="sa-stat-label">Platform Admin ID:</span>{' '}
                                <span className="sa-mono">{entry.platformAdminId}</span>
                              </div>
                              <div>
                                <span className="sa-stat-label">Actor User ID:</span>{' '}
                                <span className="sa-mono">{entry.actorUserId}</span>
                              </div>
                            </div>
                            <div style={{ marginTop: 10 }}>
                              <div className="sa-stat-label" style={{ marginBottom: 6 }}>
                                Metadata
                              </div>
                              <pre className="sa-pre">
                                {JSON.stringify(entry.metadata ?? {}, null, 2)}
                              </pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        </div>

        <div
          className="sa-toolbar"
          style={{ justifyContent: 'space-between', marginTop: 16, marginBottom: 0 }}
        >
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
            Page {pagination.currentPage} of {pagination.totalPages}
          </div>
          <div className="sa-row-actions">
            <button
              type="button"
              className="sa-btn"
              disabled={loading || !pagination.hasPrevious}
              onClick={() => setOffset((prev) => getPreviousOffset(prev, PAGE_LIMIT))}
            >
              Previous
            </button>
            <button
              type="button"
              className="sa-btn"
              disabled={loading || !pagination.hasNext}
              onClick={() => setOffset((prev) => getNextOffset(prev, PAGE_LIMIT, total))}
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
