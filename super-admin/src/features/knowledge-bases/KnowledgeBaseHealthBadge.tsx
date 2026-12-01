import type { PlatformKnowledgeBaseHealthStatus } from '../../types/platform.ts';

export function KnowledgeBaseHealthBadge({
  status,
}: {
  status: PlatformKnowledgeBaseHealthStatus;
}) {
  if (status === 'healthy') {
    return <span className="sa-badge active">healthy</span>;
  }
  if (status === 'degraded' || status === 'suspended') {
    return <span className="sa-badge suspended">{status}</span>;
  }
  return <span className="sa-badge">{status}</span>;
}

