import './ui.css';

export type ChartTone = 'primary' | 'accent' | 'success' | 'warning' | 'danger' | 'neutral';

export interface BreakdownChartSegment {
  label: string;
  value: number;
  tone: ChartTone;
}

export interface BreakdownChartProps {
  title: string;
  subtitle?: string;
  segments: ReadonlyArray<BreakdownChartSegment>;
  emptyLabel?: string;
  formatValue?: (value: number) => string;
}

const TONE_COLOR: Record<ChartTone, string> = {
  primary: 'var(--color-primary)',
  accent: 'var(--color-accent)',
  success: 'var(--color-success)',
  warning: 'var(--color-warning)',
  danger: 'var(--color-danger)',
  neutral: 'var(--color-text-muted)',
};

export function BreakdownChart({
  title,
  subtitle,
  segments,
  emptyLabel = 'No data available.',
  formatValue = (v) => v.toLocaleString(),
}: BreakdownChartProps) {
  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.value), 0);

  return (
    <div className="sa-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <h4 style={{ margin: 0, fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--color-text)' }}>
            {title}
          </h4>
          {subtitle && (
            <div style={{ marginTop: 2, fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
              {subtitle}
            </div>
          )}
        </div>
        <span style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--color-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
          {formatValue(total)} total
        </span>
      </div>

      {total === 0 ? (
        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>{emptyLabel}</div>
      ) : (
        <>
          <div
            role="img"
            aria-label={`${title}: ${segments.map((s) => `${s.label} ${formatValue(s.value)}`).join(', ')}`}
            style={{
              display: 'flex',
              height: 10,
              width: '100%',
              borderRadius: 'var(--radius-sm)',
              overflow: 'hidden',
              background: 'var(--color-surface-subtle)',
              gap: 2,
            }}
          >
            {segments.map((seg) => {
              if (seg.value <= 0) return null;
              const pct = (seg.value / total) * 100;
              return (
                <div
                  key={seg.label}
                  style={{
                    width: `${Math.max(pct, 2)}%`,
                    height: '100%',
                    background: TONE_COLOR[seg.tone],
                  }}
                  title={`${seg.label}: ${formatValue(seg.value)} (${pct.toFixed(1)}%)`}
                />
              );
            })}
          </div>
          <ul
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px 16px',
            }}
          >
            {segments.map((seg) => {
              const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
              return (
                <li
                  key={seg.label}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--text-xs)' }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: TONE_COLOR[seg.tone],
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ color: 'var(--color-text-secondary)' }}>{seg.label}</span>
                  <strong style={{ color: 'var(--color-text)', fontVariantNumeric: 'tabular-nums' }}>
                    {formatValue(seg.value)} ({pct}%)
                  </strong>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

