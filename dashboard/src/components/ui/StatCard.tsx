import type { ReactNode } from 'react';
import { cn } from '../../utils/cn';
import { Icon, type IconName } from './Icons';
import './StatCard.css';

export interface StatCardProps {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: IconName;
  tone?: 'primary' | 'accent' | 'neutral';
  className?: string;
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = 'primary',
  className,
}: StatCardProps) {
  return (
    <article className={cn('ui-stat-card', className)}>
      <div className="ui-stat-card__top">
        <span className="ui-stat-card__label">{label}</span>
        {icon && (
          <span className={cn('ui-stat-card__icon', `ui-stat-card__icon--${tone}`)} aria-hidden="true">
            <Icon name={icon} size={16} />
          </span>
        )}
      </div>
      <div className="ui-stat-card__value">{value}</div>
      {hint && <div className="ui-stat-card__hint">{hint}</div>}
    </article>
  );
}
