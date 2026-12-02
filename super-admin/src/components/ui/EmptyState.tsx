import type { ReactNode } from 'react';

export interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  title,
  description,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div className={`sa-empty-state ${className}`.trim()}>
      <strong style={{ color: 'var(--color-text)' }}>{title}</strong>
      {description && <span style={{ fontSize: 'var(--text-xs)' }}>{description}</span>}
      {action}
    </div>
  );
}
