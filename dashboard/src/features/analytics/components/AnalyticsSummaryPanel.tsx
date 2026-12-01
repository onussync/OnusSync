import { useEffect, useId, useState, type FormEvent } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { FormField } from '../../../components/ui/FormField';
import { Icon, type IconName } from '../../../components/ui/Icons';
import { Spinner } from '../../../components/ui/Spinner';
import type { UserMembershipSummary } from '../../auth/types';
import { formatAnalyticsError, getAnalyticsSummary } from '../api';
import { defaultAnalyticsQuery, describeRange, isEmptySummary, validateAnalyticsRange } from '../dateRange';
import type { AnalyticsQuery, AnalyticsSummary, CountMap, OptionalMetric } from '../types';
import './AnalyticsSummaryPanel.css';

const UNAVAILABLE = 'Unavailable';

function formatCount(value: number): string {
  return value.toLocaleString();
}

function formatMs(value: number | null): string {
  return value === null ? UNAVAILABLE : `${Math.round(value).toLocaleString()} ms`;
}

function label(key: string): string {
  const text = key.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

interface Tile {
  label: string;
  value: string;
  note?: string;
  unavailable?: boolean;
}

function optionalTile(name: string, metric: OptionalMetric, format: (value: number) => string): Tile {
  return metric.available
    ? { label: name, value: format(metric.value) }
    : { label: name, value: UNAVAILABLE, note: metric.reason, unavailable: true };
}

function mapTiles(map: CountMap): Tile[] {
  return Object.entries(map).map(([key, value]) => ({ label: label(key), value: formatCount(value) }));
}

function MetricSection({ title, tiles }: { title: string; tiles: Tile[] }) {
  const headingId = useId();
  return (
    <section className="analytics-section" aria-labelledby={headingId}>
      <h3 id={headingId}>{title}</h3>
      <dl className="analytics-tiles">
        {tiles.map((tile) => (
          <div key={tile.label} className="analytics-tile" data-unavailable={tile.unavailable ? 'true' : undefined}>
            <dt>{tile.label}</dt>
            <dd>{tile.value}</dd>
            {tile.note && <dd className="analytics-tile__note">{tile.note}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}

interface Kpi {
  label: string;
  value: number;
  note: string;
  icon: IconName;
}

/** Headline numbers shown above the detailed sections; derived from the same summary. */
function KpiRow({ summary }: { summary: AnalyticsSummary }) {
  const kpis: Kpi[] = [
    { label: 'Conversations started', value: summary.conversations.started, note: `${formatCount(summary.conversations.handoffsRequested)} handoffs requested`, icon: 'message' },
    { label: 'AI responses', value: summary.ai.responses, note: `${formatCount(summary.ai.grounded)} grounded`, icon: 'sparkles' },
    { label: 'Leads captured', value: summary.leads.total, note: 'In selected range', icon: 'users' },
    { label: 'Bookings created', value: summary.bookings.total, note: 'In selected range', icon: 'clock' },
  ];
  return (
    <dl className="analytics-kpis" aria-label="Key metrics">
      {kpis.map((kpi) => (
        <div key={kpi.label} className="analytics-kpi">
          <span className="analytics-kpi__icon" aria-hidden="true">
            <Icon name={kpi.icon} size={16} />
          </span>
          <dt>{kpi.label}</dt>
          <dd className="analytics-kpi__value">{formatCount(kpi.value)}</dd>
          <dd className="analytics-kpi__note">{kpi.note}</dd>
        </div>
      ))}
    </dl>
  );
}

function SummaryView({ summary }: { summary: AnalyticsSummary }) {
  const range = describeRange(summary.range);
  const { ai } = summary;
  const noLatency = 'No live model responses in this range. Cache hits and mock responses are excluded.';
  const latency = (name: string, value: number | null): Tile =>
    value === null ? { label: name, value: UNAVAILABLE, note: noLatency, unavailable: true } : { label: name, value: formatMs(value) };

  return (
    <div className="analytics-summary">
      <p className="analytics-caption">
        {range.from} to {range.to} ({summary.range.timezone}, inclusive) · Channels: {summary.filters.channels.join(', ') || 'none'} ·
        Generated {new Date(summary.generatedAt).toLocaleString()} · {summary.metricsVersion}
      </p>
      <KpiRow summary={summary} />
      {isEmptySummary(summary) && (
        <Alert tone="info" title="No activity in this range">
          No conversations, AI responses, leads, bookings, or failures were recorded for this period.
          {!summary.filters.includePlayground && ' Only visitor conversations are counted; include staff playground conversations to see test activity.'}
        </Alert>
      )}
      <MetricSection
        title="Conversations"
        tiles={[
          { label: 'Started', value: formatCount(summary.conversations.started) },
          { label: 'Handoffs requested', value: formatCount(summary.conversations.handoffsRequested) },
          ...mapTiles(summary.conversations.byStatus),
        ]}
      />
      <MetricSection
        title="Messages"
        tiles={[
          { label: 'Customer', value: formatCount(summary.messages.user) },
          { label: 'Assistant', value: formatCount(summary.messages.assistant) },
          { label: 'Operator', value: formatCount(summary.messages.operator) },
        ]}
      />
      <MetricSection
        title="AI responses"
        tiles={[
          { label: 'Responses', value: formatCount(ai.responses) },
          { label: 'Completed', value: formatCount(ai.byStatus.completed) },
          { label: 'Abstained', value: formatCount(ai.byStatus.abstained) },
          { label: 'Grounded', value: formatCount(ai.grounded) },
          { label: 'Exact cache hits', value: formatCount(ai.cacheHits.exact) },
          { label: 'Semantic cache hits', value: formatCount(ai.cacheHits.semantic) },
        ]}
      />
      <MetricSection
        title="Tokens and latency"
        tiles={[
          { label: 'Input tokens', value: formatCount(ai.tokens.input) },
          { label: 'Output tokens', value: formatCount(ai.tokens.output) },
          { label: 'Total tokens', value: formatCount(ai.tokens.total), note: `${formatCount(ai.tokens.responsesWithUsage)} responses reported usage` },
          latency('Average latency', ai.latencyMs.avg),
          latency('p50 latency', ai.latencyMs.p50),
          latency('p95 latency', ai.latencyMs.p95),
          latency('Max latency', ai.latencyMs.max),
          { label: 'Latency sample', value: `${formatCount(ai.latencyMs.sampleSize)} live responses` },
          optionalTile('Estimated AI cost', ai.estimatedCostUsd, (v) => `$${v.toFixed(4)}`),
        ]}
      />
      <MetricSection title="Leads" tiles={[{ label: 'Total', value: formatCount(summary.leads.total) }, ...mapTiles(summary.leads.byStatus)]} />
      <MetricSection title="Bookings" tiles={[{ label: 'Total', value: formatCount(summary.bookings.total) }, ...mapTiles(summary.bookings.byStatus)]} />
      <MetricSection
        title="Failures"
        tiles={[
          { label: 'Tool actions', value: formatCount(summary.failures.toolActions) },
          { label: 'Webhook deliveries', value: formatCount(summary.failures.webhookDeliveries) },
          { label: 'Document ingestion', value: formatCount(summary.failures.documentIngestion) },
          optionalTile('Failed AI requests', summary.failures.aiRequests, formatCount),
        ]}
      />
    </div>
  );
}

type Result = { key: string; summary: AnalyticsSummary } | { key: string; error: string };

/** Tenant analytics for the active workspace. Mount with `key={businessId}` so a switch starts clean. */
export function AnalyticsSummaryPanel({ membership }: { membership: UserMembershipSummary }) {
  const [draft, setDraft] = useState<AnalyticsQuery>(() => defaultAnalyticsQuery());
  const [applied, setApplied] = useState<AnalyticsQuery>(draft);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const requestKey = `${applied.from}|${applied.to}|${applied.includePlayground}|${revision}`;

  useEffect(() => {
    const controller = new AbortController();
    getAnalyticsSummary(membership, applied, controller.signal).then(
      (summary) => { if (!controller.signal.aborted) setResult({ key: requestKey, summary }); },
      (error: unknown) => { if (!controller.signal.aborted) setResult({ key: requestKey, error: formatAnalyticsError(error) }); },
    );
    return () => controller.abort();
  }, [membership, applied, requestKey]);

  // Results are matched to the request that produced them, so numbers for an older range
  // are never shown under a newer selection.
  const current = result?.key === requestKey ? result : null;
  const loading = current === null;

  function apply(event: FormEvent) {
    event.preventDefault();
    const issue = validateAnalyticsRange(draft);
    setRangeError(issue);
    if (issue) return;
    setApplied({ ...draft });
  }

  return (
    <Card className="analytics-panel">
      <CardHeader
        title="Tenant analytics"
        subtitle="Aggregate counts for this workspace only. No message content, contact details, or trace data."
        actions={<Button variant="secondary" size="sm" disabled={loading} onClick={() => setRevision((n) => n + 1)}>Refresh</Button>}
      />
      <CardBody>
        <form className="analytics-filters" onSubmit={apply} noValidate>
          <FormField id="analytics-from" label="From (UTC)" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <FormField id="analytics-to" label="To (UTC, inclusive)" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          <label className="analytics-filters__toggle">
            <input type="checkbox" checked={draft.includePlayground} onChange={(e) => setDraft({ ...draft, includePlayground: e.target.checked })} />
            <span>Include staff playground conversations</span>
          </label>
          <Button type="submit">Apply range</Button>
        </form>
        {rangeError && <Alert tone="warning" title="Invalid date range">{rangeError}</Alert>}
        <div aria-live="polite" aria-busy={loading}>
          {loading ? (
            <Spinner label="Loading analytics" />
          ) : 'error' in current ? (
            <Alert tone="danger" title="Unable to load analytics">
              {current.error}{' '}
              <Button variant="secondary" size="sm" onClick={() => setRevision((n) => n + 1)}>Retry</Button>
            </Alert>
          ) : (
            <SummaryView summary={current.summary} />
          )}
        </div>
      </CardBody>
    </Card>
  );
}
