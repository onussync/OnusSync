import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import './ui.css';

export interface DetailDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function DetailDrawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
}: DetailDrawerProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    closeBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="sa-ui-drawer-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="sa-ui-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sa-ui-drawer__header">
          <div>
            <h2 className="sa-ui-drawer__title">{title}</h2>
            {subtitle && <div className="sa-ui-drawer__subtitle">{subtitle}</div>}
          </div>
          <Button
            ref={closeBtnRef}
            variant="ghost"
            size="sm"
            icon
            aria-label="Close detail panel"
            onClick={onClose}
          >
            ✕
          </Button>
        </header>
        <div className="sa-ui-drawer__body">{children}</div>
        {footer && <footer className="sa-ui-drawer__footer">{footer}</footer>}
      </aside>
    </div>
  );
}
