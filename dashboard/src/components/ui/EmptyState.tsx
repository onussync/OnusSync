import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icons';
import { cn } from '../../utils/cn';
import './EmptyState.css';

interface EmptyStateProps {
  icon?: IconName;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

/** Shared empty state for lists, tables, and detail panes. */
export function EmptyState({
  icon = 'sparkles',
  title,
  description,
  action,
  compact = false,
  className,
}: EmptyStateProps) {
  return (
    <div className={cn('ui-empty-state', compact && 'ui-empty-state--compact', className)}>
      <span className="ui-empty-state__icon" aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <strong className="ui-empty-state__title">{title}</strong>
      {description && <p className="ui-empty-state__description">{description}</p>}
      {action && <div className="ui-empty-state__action">{action}</div>}
    </div>
  );
}
