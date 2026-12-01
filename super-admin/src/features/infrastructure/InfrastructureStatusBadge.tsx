import type {
  InfrastructureOverallStatus,
  InfrastructureServiceStatus,
} from '../../types/platform.ts';

type BadgeStatus = InfrastructureServiceStatus | InfrastructureOverallStatus;

const STATUS_LABELS: Record<BadgeStatus, string> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  unhealthy: 'Unhealthy',
  unknown: 'Unknown',
  not_configured: 'Not configured',
};

const STATUS_COLORS: Record<BadgeStatus, { bg: string; color: string; border: string }> = {
  healthy: {
    bg: 'rgba(16, 185, 129, 0.14)',
    color: 'var(--color-success, #059669)',
    border: 'rgba(16, 185, 129, 0.32)',
  },
  degraded: {
    bg: 'rgba(245, 158, 11, 0.14)',
    color: 'var(--color-warning, #d97706)',
    border: 'rgba(245, 158, 11, 0.35)',
  },
  unhealthy: {
    bg: 'rgba(239, 68, 68, 0.14)',
    color: 'var(--color-danger, #dc2626)',
    border: 'rgba(239, 68, 68, 0.35)',
  },
  unknown: {
    bg: 'rgba(100, 116, 139, 0.14)',
    color: 'var(--color-text-muted)',
    border: 'rgba(100, 116, 139, 0.32)',
  },
  not_configured: {
    bg: 'rgba(148, 163, 184, 0.12)',
    color: 'var(--color-text-muted)',
    border: 'rgba(148, 163, 184, 0.3)',
  },
};

interface InfrastructureStatusBadgeProps {
  status: BadgeStatus;
}

export function InfrastructureStatusBadge({ status }: InfrastructureStatusBadgeProps) {
  const palette = STATUS_COLORS[status];
  return (
    <span
      className="sa-badge"
      style={{
        backgroundColor: palette.bg,
        color: palette.color,
        borderColor: palette.border,
      }}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

