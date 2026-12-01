import type { PlatformAssistantHealthStatus } from '../../types/platform.ts';

export function AssistantHealthBadge({ status }: { status: PlatformAssistantHealthStatus }) {
  if (status === 'healthy') {
    return <span className="sa-badge active">healthy</span>;
  }
  if (status === 'degraded' || status === 'suspended') {
    return <span className="sa-badge suspended">{status}</span>;
  }
  return <span className="sa-badge">{status}</span>;
}

