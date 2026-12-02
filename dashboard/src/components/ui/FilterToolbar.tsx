import type { FormEvent, ReactNode } from 'react';
import { cn } from '../../utils/cn';
import './FilterToolbar.css';

export interface FilterToolbarProps {
  children: ReactNode;
  actions?: ReactNode;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  className?: string;
}

export function FilterToolbar({
  children,
  actions,
  onSubmit,
  className,
}: FilterToolbarProps) {
  if (onSubmit) {
    return (
      <form className={cn('ui-filter-toolbar', className)} onSubmit={onSubmit}>
        <div className="ui-filter-toolbar__fields">{children}</div>
        {actions && <div className="ui-filter-toolbar__actions">{actions}</div>}
      </form>
    );
  }

  return (
    <div className={cn('ui-filter-toolbar', className)}>
      <div className="ui-filter-toolbar__fields">{children}</div>
      {actions && <div className="ui-filter-toolbar__actions">{actions}</div>}
    </div>
  );
}
