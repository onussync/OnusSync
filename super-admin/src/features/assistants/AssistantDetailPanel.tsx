import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { fetchPlatformAuditLogs } from '../../services/platform-api.ts';
import type {
  PlatformAssistantConfigOverview,
  PlatformAssistantDetail,
  PlatformAssistantSummary,
  PlatformAuditLogEntry,
} from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { AssistantHealthBadge } from './AssistantHealthBadge.tsx';

interface AssistantDetailPanelProps {
  assistant: PlatformAssistantDetail | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRequestPublicAccessAction: (
    assistant: PlatformAssistantSummary,
    action: 'disable' | 'enable',
  ) => void;
  onViewAuditLogs: (assistantId: string) => void;
}

function ConfigOverviewCard({
  title,
  config,
}: {
  title: string;
  config: PlatformAssistantConfigOverview;
}) {
  return (
    <div className="sa-card" style={{ padding: 14 }}>
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <strong>
          {title} (v{config.versionNumber})
        </strong>
        <span className={`sa-badge ${config.status === 'published' ? 'active' : ''}`}>
          {config.status}
        </span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, fontSize: 12 }}>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Language / Tone:</span>{' '}
          <strong>
            {config.language} / {config.tone}
          </strong>
        </div>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Temperature:</span>{' '}
          <strong>{config.modelSettings.temperature ?? '—'}</strong>
        </div>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Max Output Tokens:</span>{' '}
          <strong>{config.modelSettings.maxOutputTokens ?? '—'}</strong>
        </div>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Context Window:</span>{' '}
          <strong>{config.modelSettings.maxContextMessages ?? '—'}</strong>
        </div>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Knowledge Scopes:</span>{' '}
          <strong>
            {config.allowedKnowledgeScopes.length > 0
              ? config.allowedKnowledgeScopes.join(', ')
              : 'none'}
          </strong>
        </div>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Location Scope:</span>{' '}
          <strong>
            {config.knowledgeLocationScope} ({config.selectedKnowledgeLocationCount} selected)
          </strong>
        </div>
      </div>
      <div style={{ marginTop: 8, fontSize: 12 }}>
        <span style={{ color: 'var(--color-text-muted)' }}>Allowed Tools:</span>{' '}
        {config.allowedTools.length > 0 ? (
          <span className="sa-mono">{config.allowedTools.join(', ')}</span>
        ) : (
          <span>none</span>
        )}
      </div>
    </div>
  );
}

export function AssistantDetailPanel({
  assistant,
  loading,
  error,
  onClose,
  onRequestPublicAccessAction,
  onViewAuditLogs,
}: AssistantDetailPanelProps) {
  const [recentLogs, setRecentLogs] = useState<PlatformAuditLogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const logsControllerRef = useRef<AbortController | null>(null);
  const logsSeqRef = useRef(0);

  const loadAuditHistory = useCallback(async (assistantId: string) => {
    logsControllerRef.current?.abort();
    const controller = new AbortController();
    logsControllerRef.current = controller;
    const seq = ++logsSeqRef.current;

    setLogsLoading(true);
    setLogsError(null);
    try {
      const res = await fetchPlatformAuditLogs(
        { targetId: assistantId, limit: 10, offset: 0 },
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
          : 'Failed to load assistant audit history.',
      );
    } finally {
      if (!controller.signal.aborted && seq === logsSeqRef.current) {
        setLogsLoading(false);
      }
    }
  }, []);

  const assistantId = assistant?.id ?? null;
  const assistantUpdatedAt = assistant?.updatedAt ?? null;
  const activeWidgets = assistant?.activeWidgetCount ?? 0;

  useEffect(() => {
    if (!assistantId) {
      return;
    }
    void Promise.resolve().then(() => {
      void loadAuditHistory(assistantId);
    });
    return () => {
      logsControllerRef.current?.abort();
    };
  }, [assistantId, assistantUpdatedAt, activeWidgets, loadAuditHistory]);

  if (!loading && !error && !assistant) {
    return null;
  }

  const visibleLogs = assistant ? recentLogs : [];
  const visibleLogsError = assistant ? logsError : null;

  return (
    <section className="sa-card" aria-label="Assistant details">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {loading
              ? 'Loading assistant details...'
              : assistant
                ? `Assistant Details: ${assistant.displayName}`
                : 'Assistant Details'}
          </h3>
          {assistant && (
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
              Tenant: <strong>{assistant.businessName}</strong> ({assistant.businessStatus}) &middot;{' '}
              Scope: {assistant.locationName ?? 'Business-wide default'} &middot;{' '}
              <span className="sa-mono">{assistant.id}</span>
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

      {assistant && (
        <div className="sa-stack" style={{ gap: 16 }}>
          <div className="sa-row-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="sa-row-actions">
              <AssistantHealthBadge status={assistant.healthStatus} />
              <span className={`sa-badge ${assistant.publishState === 'published' ? 'active' : ''}`}>
                {assistant.publishState === 'published'
                  ? `published v${assistant.publishedVersionNumber}`
                  : 'draft only'}
              </span>
              <span
                className={`sa-badge ${
                  assistant.publicAccessStatus === 'active'
                    ? 'active'
                    : assistant.publicAccessStatus === 'disabled'
                      ? 'suspended'
                      : ''
                }`}
              >
                widget: {assistant.publicAccessStatus}
              </span>
            </div>

            <div className="sa-row-actions">
              {assistant.activeWidgetCount > 0 && (
                <button
                  type="button"
                  className="sa-btn danger"
                  onClick={() => onRequestPublicAccessAction(assistant, 'disable')}
                >
                  Disable Public Access
                </button>
              )}
              {assistant.disabledWidgetCount > 0 && (
                <button
                  type="button"
                  className="sa-btn primary"
                  onClick={() => onRequestPublicAccessAction(assistant, 'enable')}
                >
                  Enable Public Access
                </button>
              )}
              <button
                type="button"
                className="sa-btn"
                onClick={() => onViewAuditLogs(assistant.id)}
              >
                View Audit Logs
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 10,
            }}
          >
            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Conversations</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{assistant.usage.conversationsTotal}</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Visitor: {assistant.usage.conversationsVisitor} &middot; Playground:{' '}
                {assistant.usage.conversationsPlayground} &middot; Handoffs:{' '}
                {assistant.usage.handoffsRequested}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>AI Responses</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{assistant.usage.aiResponsesTotal}</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Completed: {assistant.usage.aiCompleted} &middot; Abstained:{' '}
                {assistant.usage.aiAbstained} &middot; Grounded: {assistant.usage.aiGrounded}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Tokens &amp; Cache</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {assistant.usage.totalTokens.toLocaleString()}
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Exact cache: {assistant.usage.exactCacheHits} &middot; Semantic:{' '}
                {assistant.usage.semanticCacheHits}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Latency &amp; Failures</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {assistant.usage.toolFailures} failures
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Avg: {assistant.usage.latencyAvgMs !== null ? `${assistant.usage.latencyAvgMs} ms` : '—'}{' '}
                &middot; P95:{' '}
                {assistant.usage.latencyP95Ms !== null ? `${assistant.usage.latencyP95Ms} ms` : '—'}
              </div>
            </div>
          </div>

          <div className="sa-stack" style={{ gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
              Read-only configuration overview (system prompts, tenant instructions, and conversation
              transcripts are omitted for privacy).
            </div>
            {assistant.publishedConfig && (
              <ConfigOverviewCard title="Published Version" config={assistant.publishedConfig} />
            )}
            {assistant.draftConfig && (
              <ConfigOverviewCard title="Current Draft Version" config={assistant.draftConfig} />
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>
              Widget Installations ({assistant.widgetInstallations.length})
            </h4>
            {assistant.widgetInstallations.length === 0 ? (
              <div className="sa-empty" style={{ padding: '12px 0' }}>
                No public widget installations bound to this assistant.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Installation</th>
                      <th>Status</th>
                      <th>Allowed Origins</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assistant.widgetInstallations.map((wi) => (
                      <tr key={wi.id}>
                        <td>
                          <strong>{wi.name}</strong>
                          <div className="sa-mono" style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                            {wi.id}
                          </div>
                        </td>
                        <td>
                          <span className={`sa-badge ${wi.status === 'active' ? 'active' : 'suspended'}`}>
                            {wi.status}
                          </span>
                        </td>
                        <td>{wi.allowedOriginCount}</td>
                        <td>{formatDateTime(wi.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Recent Assistant Audit History</h4>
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
                No platform audit events recorded for this assistant yet.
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
