import { useEffect, useState } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { BreakdownBar } from '../../../components/ui/BreakdownBar';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { DataTable, type DataTableColumn } from '../../../components/ui/DataTable';
import { Skeleton } from '../../../components/ui/Skeleton';
import type { UserMembershipSummary } from '../../auth/types';
import { getTenantUsage } from '../api';
import type { ChannelUsage, TenantUsage } from '../types';
import './UsageByChannelPanel.css';

const n = (value: number) => value.toLocaleString();

function formatCost(usage: ChannelUsage): string {
  if (usage.cost === undefined) return '—';
  return usage.cost.configured && usage.cost.usd !== null ? `$${usage.cost.usd.toFixed(4)}` : 'Not configured';
}

function allowance(used: number, limit: number | null): string {
  return limit === null ? `${n(used)} (no limit)` : `${n(used)} of ${n(limit)}`;
}

interface ChannelRow {
  name: string;
  usage: ChannelUsage;
}

const COLUMNS: ReadonlyArray<DataTableColumn<ChannelRow>> = [
  { key: 'channel', header: 'Channel', render: (row) => <strong>{row.name}</strong> },
  { key: 'requests', header: 'Requests', align: 'right', render: (row) => n(row.usage.requests) },
  { key: 'input', header: 'Input tokens', align: 'right', render: (row) => n(row.usage.inputTokens) },
  { key: 'output', header: 'Output tokens', align: 'right', render: (row) => n(row.usage.outputTokens) },
  { key: 'total', header: 'Total tokens', align: 'right', render: (row) => n(row.usage.totalTokens) },
  { key: 'cost', header: 'Cost', align: 'right', render: (row) => formatCost(row.usage) },
];

export function UsageByChannelPanel({ membership }: { membership: UserMembershipSummary }) {
  const [usage, setUsage] = useState<TenantUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getTenantUsage(membership, controller.signal)
      .then(setUsage)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to load AI usage.');
      });
    return () => controller.abort();
  }, [membership]);

  const rows: ChannelRow[] = usage
    ? [
        { name: 'Website widget', usage: usage.channels.byChannel.widget },
        { name: 'Mobile app', usage: usage.channels.byChannel.mobile },
        ...(usage.channels.byChannel.playground.requests > 0
          ? [{ name: 'Playground', usage: usage.channels.byChannel.playground }]
          : []),
        { name: 'Total', usage: usage.channels.total },
      ]
    : [];

  return (
    <Card className="usage-panel">
      <CardHeader
        title="AI usage by channel"
        subtitle="Website widget and mobile app share one allowance for the current billing period."
      />
      <CardBody>
        {error && <Alert tone="danger">{error}</Alert>}
        {!usage && !error && (
          <div className="ui-skeleton-stack" aria-busy="true" aria-label="Loading channel usage">
            <Skeleton width="55%" height={16} />
            <Skeleton height={88} />
            <Skeleton height={120} />
          </div>
        )}
        {usage && (
          <>
            <p className="usage-panel__allowance">
              Requests: <strong>{allowance(usage.period.requests, usage.limits.aiRequests)}</strong>
              {' · '}Tokens: <strong>{allowance(usage.period.tokens, usage.limits.aiTokens)}</strong>
              {usage.subscription && <> · Resets {new Date(usage.subscription.resetsAt).toLocaleDateString()}</>}
            </p>
            {usage.subscription && !usage.subscription.serviceable && (
              <Alert tone="warning">The subscription is not active, so AI replies are paused on every channel.</Alert>
            )}
            <BreakdownBar
              title="Requests by channel"
              subtitle="Distribution across active channels"
              segments={[
                { label: 'Website widget', value: usage.channels.byChannel.widget.requests, tone: 'primary' },
                { label: 'Mobile app', value: usage.channels.byChannel.mobile.requests, tone: 'accent' },
                ...(usage.channels.byChannel.playground.requests > 0
                  ? [{ label: 'Playground', value: usage.channels.byChannel.playground.requests, tone: 'neutral' as const }]
                  : []),
              ]}
            />
            <DataTable
              columns={COLUMNS}
              rows={rows}
              rowKey={(row) => row.name}
              ariaLabel="AI usage by channel"
            />
            <p className="usage-panel__note">
              {n(usage.channels.refundedRequests)} failed request(s) were refunded and do not count toward the limit.
              {usage.period.unattributedRequests > 0 &&
                ` ${n(usage.period.unattributedRequests)} request(s) predate per-channel tracking.`}
            </p>
          </>
        )}
      </CardBody>
    </Card>
  );
}
