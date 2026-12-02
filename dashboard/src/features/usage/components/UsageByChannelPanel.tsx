import { useEffect, useState } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Spinner } from '../../../components/ui/Spinner';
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

  const rows: Array<[string, ChannelUsage]> = usage
    ? [
        ['Website widget', usage.channels.byChannel.widget],
        ['Mobile app', usage.channels.byChannel.mobile],
        ...(usage.channels.byChannel.playground.requests > 0
          ? ([['Playground', usage.channels.byChannel.playground]] as Array<[string, ChannelUsage]>)
          : []),
        ['Total', usage.channels.total],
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
        {!usage && !error && <Spinner />}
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
            <div className="usage-panel__table-wrap">
              <table className="usage-panel__table">
                <thead>
                  <tr><th>Channel</th><th>Requests</th><th>Input tokens</th><th>Output tokens</th><th>Total tokens</th><th>Cost</th></tr>
                </thead>
                <tbody>
                  {rows.map(([name, row]) => (
                    <tr key={name}>
                      <th scope="row">{name}</th>
                      <td>{n(row.requests)}</td><td>{n(row.inputTokens)}</td><td>{n(row.outputTokens)}</td>
                      <td>{n(row.totalTokens)}</td><td>{formatCost(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
