import './BreakdownBar.css';

export type BreakdownTone =
  | 'primary'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'neutral';

export interface BreakdownSegment {
  label: string;
  value: number;
  tone: BreakdownTone;
}

export interface BreakdownBarProps {
  title: string;
  subtitle?: string;
  segments: ReadonlyArray<BreakdownSegment>;
  emptyLabel?: string;
  formatValue?: (value: number) => string;
}

export function BreakdownBar({
  title,
  subtitle,
  segments,
  emptyLabel = 'No recorded activity in this range.',
  formatValue = (v) => v.toLocaleString(),
}: BreakdownBarProps) {
  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.value), 0);

  return (
    <div className="ui-breakdown">
      <div className="ui-breakdown__header">
        <div>
          <h4 className="ui-breakdown__title">{title}</h4>
          {subtitle && <p className="ui-breakdown__subtitle">{subtitle}</p>}
        </div>
        <span className="ui-breakdown__total">{formatValue(total)} total</span>
      </div>

      {total === 0 ? (
        <p className="ui-breakdown__empty">{emptyLabel}</p>
      ) : (
        <>
          <div className="ui-breakdown__track" role="img" aria-label={`${title}: ${segments.map((s) => `${s.label} ${formatValue(s.value)}`).join(', ')}`}>
            {segments.map((seg) => {
              if (seg.value <= 0) return null;
              const pct = (seg.value / total) * 100;
              return (
                <div
                  key={seg.label}
                  className={`ui-breakdown__seg ui-breakdown__seg--${seg.tone}`}
                  style={{ width: `${Math.max(pct, 2)}%` }}
                  title={`${seg.label}: ${formatValue(seg.value)} (${pct.toFixed(1)}%)`}
                />
              );
            })}
          </div>
          <ul className="ui-breakdown__legend">
            {segments.map((seg) => {
              const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
              return (
                <li key={seg.label} className="ui-breakdown__legend-item">
                  <span className={`ui-breakdown__dot ui-breakdown__seg--${seg.tone}`} aria-hidden="true" />
                  <span className="ui-breakdown__legend-label">{seg.label}</span>
                  <strong className="ui-breakdown__legend-value">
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

