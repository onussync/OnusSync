import { useEffect, useState } from 'react';
import { apiRequest } from '../../services/api-client.ts';

// Mobile 09: platform-wide AI usage by channel (website widget, mobile, total) over the last 30
// days. Data comes from the per-request usage ledger; counts and cost are computed server-side.

interface ChannelRow {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost: { configured: boolean; usd: number | null };
}

interface ChannelsResponse {
  range: { from: string; to: string };
  channels: {
    byChannel: { widget: ChannelRow; mobile: ChannelRow; playground: ChannelRow };
    total: ChannelRow;
    refundedRequests: number;
  };
  tenants: Array<{ businessId: string; businessName: string; usage: { total: ChannelRow; byChannel: { widget: ChannelRow; mobile: ChannelRow } } }>;
}

const n = (value: number) => value.toLocaleString();
const cost = (row: ChannelRow) => (row.cost.configured && row.cost.usd !== null ? `$${row.cost.usd.toFixed(4)}` : 'Not configured');

export function AiUsageChannelsPanel() {
  const [data, setData] = useState<ChannelsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<ChannelsResponse>('/platform/ai-usage/channels', { signal: controller.signal })
      .then(setData)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to load channel usage.');
      });
    return () => controller.abort();
  }, []);

  if (error) {
    return <div className="sa-alert error" role="alert">{error}</div>;
  }
  if (!data) {
    return <div className="sa-card">Loading channel usage…</div>;
  }

  const rows: Array<[string, ChannelRow]> = [
    ['Website widget', data.channels.byChannel.widget],
    ['Mobile app', data.channels.byChannel.mobile],
    ['Playground', data.channels.byChannel.playground],
    ['Total', data.channels.total],
  ];

  return (
    <div className="sa-card">
      <h2 style={{ marginTop: 0 }}>AI usage by channel</h2>
      <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 8 }}>
        {new Date(data.range.from).toLocaleDateString()} – {new Date(data.range.to).toLocaleDateString()} · {n(data.channels.refundedRequests)} refunded failed request(s) excluded
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="sa-table">
          <thead>
            <tr><th>Channel</th><th>Requests</th><th>Input tokens</th><th>Output tokens</th><th>Total tokens</th><th>Cost</th></tr>
          </thead>
          <tbody>
            {rows.map(([name, row]) => (
              <tr key={name}>
                <td>{name}</td><td>{n(row.requests)}</td><td>{n(row.inputTokens)}</td>
                <td>{n(row.outputTokens)}</td><td>{n(row.totalTokens)}</td><td>{cost(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.tenants.length > 0 && (
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table className="sa-table">
            <thead>
              <tr><th>Tenant</th><th>Widget requests</th><th>Mobile requests</th><th>Total tokens</th><th>Cost</th></tr>
            </thead>
            <tbody>
              {data.tenants.map((tenant) => (
                <tr key={tenant.businessId}>
                  <td>{tenant.businessName}</td>
                  <td>{n(tenant.usage.byChannel.widget.requests)}</td>
                  <td>{n(tenant.usage.byChannel.mobile.requests)}</td>
                  <td>{n(tenant.usage.total.totalTokens)}</td>
                  <td>{cost(tenant.usage.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
