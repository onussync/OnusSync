import { StatCard } from '../../../components/ui/StatCard';
import type { IconName } from '../../../components/ui/Icons';
import { summarizeStaff } from '../summary';
import type { StaffMember } from '../types';

const METRICS: ReadonlyArray<{
  key: 'total' | 'owners' | 'operators';
  label: string;
  detail: string;
  icon: IconName;
  tone: 'primary' | 'accent' | 'neutral';
}> = [
  { key: 'total', label: 'Total Members', detail: 'People in this workspace', icon: 'users', tone: 'primary' },
  { key: 'owners', label: 'Owners', detail: 'Business administration', icon: 'shield', tone: 'accent' },
  { key: 'operators', label: 'Operators', detail: 'Conversation operations', icon: 'message', tone: 'neutral' },
];

export function StaffSummary({ members }: { members: readonly StaffMember[] | null }) {
  const summary = members ? summarizeStaff(members) : null;
  return (
    <div className="staff-page__summary" role="group" aria-label="Staff summary">
      {METRICS.map((metric) => (
        <StatCard
          key={metric.key}
          label={metric.label}
          value={summary ? summary[metric.key] : '—'}
          hint={metric.detail}
          icon={metric.icon}
          tone={metric.tone}
        />
      ))}
    </div>
  );
}
