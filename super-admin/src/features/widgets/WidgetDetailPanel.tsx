import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { fetchPlatformAuditLogs } from '../../services/platform-api.ts';
import type {
  PlatformAuditLogEntry,
  PlatformWidgetDetail,
  PlatformWidgetSummary,
} from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { WidgetHealthBadge } from './WidgetHealthBadge.tsx';

interface WidgetDetailPanelProps {
  widget: PlatformWidgetDetail | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRequestAction: (widget: PlatformWidgetSummary, action: 'disable' | 'enable') => void;
  onViewAuditLogs: (installationId: string) => void;
}

export function WidgetDetailPanel({
  widget,
  loading,
  error,
  onClose,
  onRequestAction,
  onViewAuditLogs,
}: WidgetDetailPanelProps) {
  const [recentLogs, setRecentLogs] = useState<PlatformAuditLogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const logsControllerRef = useRef<AbortController | null>(null);
  const logsSeqRef = useRef(0);

  const loadAuditHistory = useCallback(async (installationId: string) => {
    logsControllerRef.current?.abort();
    const controller = new AbortController();
    logsControllerRef.current = controller;
    const seq = ++logsSeqRef.current;

    setLogsLoading(true);
    setLogsError(null);
    try {
      const res = await fetchPlatformAuditLogs(
        { targetId: installationId, limit: 10, offset: 0 },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== logsSeqRef.current) {
        return;
      }
      setRecentLogs(res.auditLogs);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== logsSeqRef.current) {
        return;
      }
      setLogsError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load widget audit history.',
      );
    } finally {
      if (!controller.signal.aborted && seq === logsSeqRef.current) {
        setLogsLoading(false);
      }
    }
  }, []);

  const widgetId = widget?.id ?? null;
  const widgetUpdatedAt = widget?.updatedAt ?? null;
  const widgetStatus = widget?.status ?? null;

  useEffect(() => {
    if (!widgetId) {
      return;
    }
    void Promise.resolve().then(() => {
      void loadAuditHistory(widgetId);
    });
    return () => {
      logsControllerRef.current?.abort();
    };
  }, [widgetId, widgetUpdatedAt, widgetStatus, loadAuditHistory]);

  if (!loading && !error && !widget) {
    return null;
  }

  const visibleLogs = widget ? recentLogs : [];
  const visibleLogsError = widget ? logsError : null;

  return (
    <section className="sa-card" aria-label="Widget installation details">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {loading && !widget
              ? 'Loading widget details...'
              : widget
                ? `Widget Details: ${widget.name}`
                : 'Widget Details'}
          </h3>
          {widget && (
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
              Tenant: <strong>{widget.businessName}</strong> ({widget.businessStatus}) &middot;
              Assistant: <strong>{widget.assistantDisplayName}</strong> &middot; Template:{' '}
              <span className="sa-mono">{widget.template}</span> &middot;{' '}
              <span className="sa-mono">{widget.id}</span>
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

      {widget && (
        <div className="sa-stack" style={{ gap: 16 }}>
          <div className="sa-row-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="sa-row-actions">
              <WidgetHealthBadge status={widget.healthStatus} />
              <span className={`sa-badge ${widget.status === 'active' ? 'active' : 'suspended'}`}>
                installation: {widget.status}
              </span>
              <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Last session: {formatDateTime(widget.sessionStats.lastSessionAt)}
              </span>
            </div>

            <div className="sa-row-actions">
              {widget.status === 'active' ? (
                <button
                  type="button"
                  className="sa-btn danger"
                  onClick={() => onRequestAction(widget, 'disable')}
                >
                  Disable Widget
                </button>
              ) : (
                <button
                  type="button"
                  className="sa-btn primary"
                  onClick={() => onRequestAction(widget, 'enable')}
                >
                  Enable Widget
                </button>
              )}
              <button
                type="button"
                className="sa-btn"
                onClick={() => onViewAuditLogs(widget.id)}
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
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Active Sessions</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {widget.sessionStats.activeSessions}
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Total: {widget.sessionStats.totalSessions} &middot; Revoked:{' '}
                {widget.sessionStats.revokedSessions} &middot; Expired:{' '}
                {widget.sessionStats.expiredSessions}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Hourly Quota</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {widget.sessionStats.sessionsLastHour} / {widget.sessionStats.hourlySessionQuota}
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Sessions issued in last 60 minutes
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Conversations</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {widget.usageStats.totalConversations}
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Visitor conversations started
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Visitor Turns</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{widget.usageStats.totalTurns}</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Total visitor message turns
              </div>
            </div>
          </div>

          <div className="sa-card" style={{ padding: 14 }}>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Health Diagnostics</h4>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
              <span className={`sa-badge ${widget.diagnostics.tenantActive ? 'active' : 'suspended'}`}>
                Tenant active: {widget.diagnostics.tenantActive ? 'yes' : 'no'}
              </span>
              <span className={`sa-badge ${widget.diagnostics.installationActive ? 'active' : 'suspended'}`}>
                Widget active: {widget.diagnostics.installationActive ? 'yes' : 'no'}
              </span>
              <span className={`sa-badge ${widget.diagnostics.assistantPublished ? 'active' : 'suspended'}`}>
                Assistant published: {widget.diagnostics.assistantPublished ? 'yes' : 'no'}
              </span>
              <span
                className={`sa-badge ${widget.diagnostics.assistantAllowsPublicScope ? 'active' : 'suspended'}`}
              >
                Public scope allowed: {widget.diagnostics.assistantAllowsPublicScope ? 'yes' : 'no'}
              </span>
              <span className={`sa-badge ${widget.diagnostics.hasAllowedOrigins ? 'active' : 'suspended'}`}>
                Allowed origins: {widget.allowedOrigins.length}
              </span>
            </div>
            {widget.diagnostics.issues.length > 0 && (
              <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 12 }}>
                {widget.diagnostics.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>
              Allowed Origins ({widget.allowedOrigins.length})
            </h4>
            {widget.allowedOrigins.length === 0 ? (
              <div className="sa-empty" style={{ padding: '10px 0' }}>
                No allowed origins configured.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Origin</th>
                      <th>Active Sessions</th>
                      <th>Total Sessions</th>
                      <th>Conversations</th>
                      <th>Last Session</th>
                    </tr>
                  </thead>
                  <tbody>
                    {widget.allowedOrigins.map((origin) => {
                      const usage = widget.originBreakdown.find((o) => o.origin === origin);
                      return (
                        <tr key={origin}>
                          <td>
                            <span className="sa-mono">{origin}</span>
                          </td>
                          <td>{usage?.activeSessions ?? 0}</td>
                          <td>{usage?.totalSessions ?? 0}</td>
                          <td>{usage?.totalConversations ?? 0}</td>
                          <td>{formatDateTime(usage?.lastSessionAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Recent Widget Audit History</h4>
            {visibleLogsError && (
              <div className="sa-alert error" role="alert">
                {visibleLogsError}
              </div>
            )}
            {logsLoading ? (
              <div className="sa-empty" style={{ padding: '12px 0' }}>
                Loading audit history...
              </div>
            ) : visibleLogs.length === 0 ? (
              <div className="sa-empty" style={{ padding: '12px 0' }}>
                No platform audit events recorded for this widget installation yet.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Action</th>
                      <th>Actor</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLogs.map((entry) => (
                      <tr key={entry.id}>
                        <td>{formatDateTime(entry.createdAt)}</td>
                        <td>
                          <span className="sa-mono" style={{ fontSize: 12 }}>
                            {entry.action}
                          </span>
                        </td>
                        <td>{entry.actorEmail}</td>
                        <td>{entry.reason ?? '—'}</td>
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

