import type { InfrastructureServiceHealth } from '../../types/platform.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { InfrastructureStatusBadge } from './InfrastructureStatusBadge.tsx';

interface InfrastructureServiceDetailPanelProps {
  service: InfrastructureServiceHealth | null;
  loading: boolean;
  onRefreshService: () => void;
  onClose: () => void;
}

function formatDetailValue(value: string | number | boolean | null): string {
  if (value === null || value === undefined) return 'Unavailable';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

export function InfrastructureServiceDetailPanel({
  service,
  loading,
  onRefreshService,
  onClose,
}: InfrastructureServiceDetailPanelProps) {
  if (!service) return null;

  const detailEntries = Object.entries(service.details);

  return (
    <section className="sa-card" aria-label={`Service details for ${service.displayName}`}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
          marginBottom: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>{service.displayName}</h2>
          <InfrastructureStatusBadge status={service.status} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="sa-btn"
            onClick={onRefreshService}
            disabled={loading}
          >
            {loading ? 'Checking...' : 'Re-check service'}
          </button>
          <button type="button" className="sa-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      <p style={{ margin: '0 0 12px 0', color: 'var(--color-text-muted)' }}>{service.message}</p>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 12,
          marginBottom: detailEntries.length > 0 ? 16 : 0,
        }}
      >
        <div>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>Identifier</div>
          <div style={{ fontWeight: 600 }}>{service.name}</div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>Category</div>
          <div style={{ fontWeight: 600, textTransform: 'capitalize' }}>{service.category}</div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>Configured</div>
          <div style={{ fontWeight: 600 }}>{service.configured ? 'Yes' : 'No'}</div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>Live Probe</div>
          <div style={{ fontWeight: 600 }}>
            {service.liveCheckSupported ? 'Supported' : 'Not supported'}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>Latency</div>
          <div style={{ fontWeight: 600 }}>
            {service.responseTimeMs !== null ? `${service.responseTimeMs} ms` : 'Unavailable'}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>Last Checked</div>
          <div style={{ fontWeight: 600 }}>{formatDateTime(service.checkedAt)}</div>
        </div>
      </div>

      {detailEntries.length > 0 && (
        <div>
          <h3 style={{ margin: '0 0 8px 0', fontSize: 'var(--text-sm)' }}>Diagnostics</h3>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 10,
            }}
          >
            {detailEntries.map(([key, value]) => (
              <div
                key={key}
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-surface-subtle, transparent)',
                }}
              >
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                  {key}
                </div>
                <div style={{ fontWeight: 600, wordBreak: 'break-word' }}>
                  {formatDetailValue(value)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

