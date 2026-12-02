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
  const [actorInput, setActorInput] = useState('');
  const [appliedActor, setAppliedActor] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [appliedFrom, setAppliedFrom] = useState('');
  const [appliedTo, setAppliedTo] = useState('');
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
          actor: appliedActor || undefined,
          from: appliedFrom || undefined,
          to: appliedTo || undefined,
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
  }, [actionFilter, appliedTargetId, appliedActor, appliedFrom, appliedTo, offset]);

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
    if (trimmed && !isValidUuid(trimmed)) {
      setTargetIdError('Target ID must be a valid UUID.');
      return;
    }
    if (fromInput && toInput && fromInput > toInput) {
      setTargetIdError('From date must be on or before To date.');
      return;
    }
    setTargetIdError(null);
    setOffset(0);
    setAppliedActor(actorInput.trim());
    setAppliedFrom(fromInput);
    setAppliedTo(toInput);
    if (!trimmed) {
      setAppliedTargetId('');
      onClearInitialTarget?.();
      return;
    }
    setAppliedTargetId(trimmed.toLowerCase());
  }

  function handleResetFilters() {
    setTargetIdInput('');
    setAppliedTargetId('');
    setActorInput('');
    setAppliedActor('');
    setFromInput('');
    setToInput('');
    setAppliedFrom('');
    setAppliedTo('');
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
        <form onSubmit={handleTargetSubmit} className="sa-toolbar" style={{ flexWrap: 'wrap' }}>
          <input
            className="sa-input sa-mono"
            style={{ maxWidth: 280 }}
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
          <input
            className="sa-input"
            style={{ maxWidth: 220 }}
            type="search"
            aria-label="Filter by actor"
            placeholder="Actor name, email, or UUID..."
            value={actorInput}
            onChange={(e) => setActorInput(e.target.value)}
          />
          <label style={{ fontSize: 12 }}>
            From{' '}
            <input
              className="sa-input"
              type="date"
              aria-label="From date"
              value={fromInput}
              onChange={(e) => {
                setFromInput(e.target.value);
                if (targetIdError) {
                  setTargetIdError(null);
                }
              }}
            />
          </label>
          <label style={{ fontSize: 12 }}>
            To{' '}
            <input
              className="sa-input"
              type="date"
              aria-label="To date"
              value={toInput}
              onChange={(e) => {
                setToInput(e.target.value);
                if (targetIdError) {
                  setTargetIdError(null);
                }
              }}
            />
          </label>
          <select
            className="sa-select"
            style={{ width: 240 }}
            aria-label="Filter by action"
            value={actionFilter}
            onChange={(e) => handleActionFilterChange(e.target.value)}
          >
            <option value="">All actions</option>
            <optgroup label="Tenants & Accounts">
              <option value="tenant.suspended">tenant.suspended</option>
              <option value="tenant.activated">tenant.activated</option>
              <option value="business.created">business.created</option>
              <option value="account.invitation_created">account.invitation_created</option>
              <option value="account.invitation_resent">account.invitation_resent</option>
              <option value="account.invitation_revoked">account.invitation_revoked</option>
              <option value="account.invitation_accepted">account.invitation_accepted</option>
              <option value="account.staff_invited">account.staff_invited</option>
              <option value="account.staff_activated">account.staff_activated</option>
              <option value="account.staff_deactivated">account.staff_deactivated</option>
            </optgroup>
            <optgroup label="Users & Access">
              <option value="platform_admin.granted">platform_admin.granted</option>
              <option value="platform_admin.revoked">platform_admin.revoked</option>
              <option value="user.sessions_revoked">user.sessions_revoked</option>
              <option value="membership.added">membership.added</option>
              <option value="membership.role_updated">membership.role_updated</option>
              <option value="membership.removed">membership.removed</option>
            </optgroup>
            <optgroup label="Assistants, Knowledge & Widgets">
              <option value="assistant.public_access_disabled">assistant.public_access_disabled</option>
              <option value="assistant.public_access_enabled">assistant.public_access_enabled</option>
              <option value="knowledge_base.cache_invalidated">knowledge_base.cache_invalidated</option>
              <option value="knowledge_base.document_retry_queued">knowledge_base.document_retry_queued</option>
              <option value="widget.disabled">widget.disabled</option>
              <option value="widget.enabled">widget.enabled</option>
            </optgroup>
            <optgroup label="Billing & Settings">
              <option value="billing.plan_created">billing.plan_created</option>
              <option value="billing.plan_updated">billing.plan_updated</option>
              <option value="billing.plan_activated">billing.plan_activated</option>
              <option value="billing.plan_deactivated">billing.plan_deactivated</option>
              <option value="billing.subscription_created">billing.subscription_created</option>
              <option value="billing.subscription_plan_changed">billing.subscription_plan_changed</option>
              <option value="billing.subscription_extended">billing.subscription_extended</option>
              <option value="billing.subscription_cancelled">billing.subscription_cancelled</option>
              <option value="billing.subscription_reactivated">billing.subscription_reactivated</option>
              <option value="billing.subscription_suspended">billing.subscription_suspended</option>
              <option value="settings.updated">settings.updated</option>
              <option value="settings.reset">settings.reset</option>
            </optgroup>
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
