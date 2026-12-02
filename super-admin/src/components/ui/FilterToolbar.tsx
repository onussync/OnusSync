import type { FormEvent, ReactNode } from 'react';
import './ui.css';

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
  className = '',
}: FilterToolbarProps) {
  if (onSubmit) {
    return (
      <form className={`sa-ui-toolbar ${className}`.trim()} onSubmit={onSubmit}>
        <div className="sa-ui-toolbar__fields">{children}</div>
        {actions && <div className="sa-ui-toolbar__actions">{actions}</div>}
      </form>
    );
  }

  return (
    <div className={`sa-ui-toolbar ${className}`.trim()}>
      <div className="sa-ui-toolbar__fields">{children}</div>
      {actions && <div className="sa-ui-toolbar__actions">{actions}</div>}
    </div>
  );
}
