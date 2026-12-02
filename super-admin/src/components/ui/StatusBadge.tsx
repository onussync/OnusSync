import type { HTMLAttributes } from 'react';

export type StatusBadgeTone = 'success' | 'warning' | 'error' | 'neutral' | 'info';

const TONE_CLASS: Record<StatusBadgeTone, string> = {
  success: 'ok',
  warning: 'warning',
  error: 'degraded',
  neutral: 'neutral',
  info: 'info',
};

export interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StatusBadgeTone;
}

export function StatusBadge({
  tone = 'neutral',
  className = '',
  children,
  ...rest
}: StatusBadgeProps) {
  return (
    <span className={`sa-badge ${TONE_CLASS[tone]} ${className}`.trim()} {...rest}>
      {children}
    </span>
  );
}
