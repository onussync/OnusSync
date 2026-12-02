import type { ReactNode } from 'react';

export interface AlertProps {
  tone?: 'success' | 'warning' | 'error' | 'info';
  children: ReactNode;
  className?: string;
}

export function Alert({ tone = 'info', children, className = '' }: AlertProps) {
  const role = tone === 'error' || tone === 'warning' ? 'alert' : 'status';
  return (
    <div role={role} className={`sa-alert ${tone} ${className}`.trim()}>
      {children}
    </div>
  );
}
