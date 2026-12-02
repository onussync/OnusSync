import type { ReactNode } from 'react';
import './ui.css';

export interface StatCardProps {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function StatCard({
  label,
  value,
  sub,
  action,
  className = '',
}: StatCardProps) {
  return (
    <article className={`sa-ui-stat-card ${className}`.trim()}>
      <div className="sa-stat-label">{label}</div>
      <div className="sa-ui-stat-card__value">{value}</div>
      {sub && <div className="sa-stat-sub">{sub}</div>}
      {action}
    </article>
  );
}
