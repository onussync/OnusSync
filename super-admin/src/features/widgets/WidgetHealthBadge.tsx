import type { PlatformWidgetHealthStatus } from '../../types/platform.ts';

export function WidgetHealthBadge({ status }: { status: PlatformWidgetHealthStatus }) {
  if (status === 'healthy') {
    return <span className="sa-badge active">healthy</span>;
  }
  return <span className="sa-badge suspended">{status}</span>;
}

