import type { PlatformAiUsageTenantDetail } from '../../types/platform.ts';

interface AiUsageTenantDetailPanelProps {
  tenant: PlatformAiUsageTenantDetail | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}

export function AiUsageTenantDetailPanel({
  tenant,
  loading,
  error,
  onClose,
}: AiUsageTenantDetailPanelProps) {
  if (!loading && !error && !tenant) {
    return null;
  }

  return (
    <section className="sa-card" aria-label="Tenant AI usage details">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {loading && !tenant
              ? 'Loading tenant AI usage...'
              : tenant
                ? `Tenant AI Usage: ${tenant.businessName}`
                : 'Tenant AI Usage'}
          </h3>
          {tenant && (
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
              Status: <strong>{tenant.businessStatus}</strong> &middot;{' '}
              <span className="sa-mono">{tenant.businessId}</span>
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

      {tenant && (
        <div className="sa-stack" style={{ gap: 16 }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: 10,
            }}
          >
            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Responses</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{tenant.totalResponses}</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Completed: {tenant.completedResponses} &middot; Abstained:{' '}
                {tenant.abstainedResponses}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Total Tokens</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {tenant.totalTokens.toLocaleString()}
              </div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                In: {tenant.inputTokens.toLocaleString()} &middot; Out:{' '}
                {tenant.outputTokens.toLocaleString()}
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Estimated Cost</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>Unavailable</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                No verified pricing source
              </div>
            </div>

            <div className="sa-card" style={{ padding: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Failures &amp; Latency
              </div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{tenant.toolFailures}</div>
              <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                Tool failures &middot; Avg:{' '}
                {tenant.latencyAvgMs !== null ? `${tenant.latencyAvgMs} ms` : '—'}
              </div>
            </div>
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Provider Breakdown</h4>
            {tenant.byProvider.length === 0 ? (
              <div className="sa-empty" style={{ padding: '10px 0' }}>
                No recorded AI usage for this tenant in the selected date range.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Responses</th>
                      <th>Input Tokens</th>
                      <th>Output Tokens</th>
                      <th>Total Tokens</th>
                      <th>Tool Failures</th>
                      <th>Avg Latency</th>
                      <th>Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tenant.byProvider.map((row) => (
                      <tr key={row.provider}>
                        <td>
                          <span className="sa-badge">{row.provider}</span>
                        </td>
                        <td>{row.totalResponses}</td>
                        <td>{row.inputTokens.toLocaleString()}</td>
                        <td>{row.outputTokens.toLocaleString()}</td>
                        <td>{row.totalTokens.toLocaleString()}</td>
                        <td>{row.toolFailures}</td>
                        <td>{row.latencyAvgMs !== null ? `${row.latencyAvgMs} ms` : '—'}</td>
                        <td>Unavailable</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Model Breakdown</h4>
            {tenant.byModel.length === 0 ? (
              <div className="sa-empty" style={{ padding: '10px 0' }}>
                No recorded model usage for this tenant in the selected date range.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Model</th>
                      <th>Responses</th>
                      <th>Input Tokens</th>
                      <th>Output Tokens</th>
                      <th>Total Tokens</th>
                      <th>Tool Failures</th>
                      <th>Avg Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tenant.byModel.map((row) => (
                      <tr key={`${row.provider}-${row.model}`}>
                        <td>
                          <span className="sa-badge">{row.provider}</span>
                        </td>
                        <td>
                          <span className="sa-mono">{row.model}</span>
                        </td>
                        <td>{row.totalResponses}</td>
                        <td>{row.inputTokens.toLocaleString()}</td>
                        <td>{row.outputTokens.toLocaleString()}</td>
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
        </div>
      )}
    </section>
  );
}

