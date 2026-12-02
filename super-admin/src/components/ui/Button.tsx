import type { ButtonHTMLAttributes, Ref } from 'react';
import './ui.css';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'sm' | 'md';
  icon?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon = false,
  type = 'button',
  className = '',
  children,
  ...rest
}: ButtonProps) {
  const classes = [
    'sa-ui-btn',
    `sa-ui-btn--${variant}`,
    size === 'sm' ? 'sa-ui-btn--sm' : '',
    icon ? 'sa-ui-btn--icon' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
