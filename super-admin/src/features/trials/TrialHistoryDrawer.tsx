import { useEffect, useState } from 'react';
import { Alert } from '../../components/ui/Alert.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DetailDrawer } from '../../components/ui/DetailDrawer.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Skeleton } from '../../components/ui/Skeleton.tsx';
import { StatusBadge } from '../../components/ui/StatusBadge.tsx';
import { fetchPlatformTrialHistory } from '../../services/platform-api.ts';
import type { PlatformTrialHistoryResponse, TrialRecord } from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import {
  describeActor,
  describeTrialError,
  formatDaysDelta,
  TRIAL_SOURCE_LABELS,
  TRIAL_STATUS_LABELS,
  TRIAL_STATUS_TONES,
} from './trial-rules.ts';

interface TrialHistoryDrawerProps {
  trial: TrialRecord | null;
  /** Bumped by the parent after an extension so an open drawer refetches. */
  refreshKey: number;
  onClose: () => void;
}

export function TrialHistoryDrawer({ trial, refreshKey, onClose }: TrialHistoryDrawerProps) {
  const [data, setData] = useState<PlatformTrialHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const subscriptionId = trial?.subscriptionId ?? null;

  useEffect(() => {
    if (!subscriptionId) return undefined;
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      setLoading(true);
      setError(null);
    });
    fetchPlatformTrialHistory(subscriptionId, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setData(null);
        setError(describeTrialError(err, 'Failed to load trial history.'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [subscriptionId, refreshKey, attempt]);

  // Ignore data fetched for a previously opened trial.
  const current = data && data.trial.subscriptionId === subscriptionId ? data : null;
  const shown = current?.trial ?? trial;

  return (
    <DetailDrawer
      open={trial !== null}
      onClose={onClose}
      title={trial ? `Trial history — ${trial.businessName}` : 'Trial history'}
      subtitle={shown ? `${TRIAL_SOURCE_LABELS[shown.source]} trial · ${shown.planName ?? 'No plan'}` : undefined}
    >
      {!subscriptionId && trial && (
        <EmptyState title="No history available" description="This trial no longer has a linked subscription." />
      )}
      {error && (
        <Alert tone="error">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <span>{error}</span>
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
          </div>
        </Alert>
      )}
      {loading && !current && (
        <div aria-busy="true" style={{ display: 'grid', gap: 10 }}>
          <Skeleton height={40} />
          <Skeleton height={40} />
        </div>
      )}
      {current && (
        <>
          <div style={{ marginBottom: 12, fontSize: 'var(--text-sm)' }}>
            <StatusBadge tone={TRIAL_STATUS_TONES[current.trial.status]}>{TRIAL_STATUS_LABELS[current.trial.status]}</StatusBadge>{' '}
            Ends {formatDateTime(current.trial.endsAt)} · {current.trial.totalDays} days in total
          </div>
          {current.events.length === 0 ? (
            <EmptyState title="No events yet" description="Assignments and extensions appear here." />
          ) : (
            <ol aria-label="Trial events" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12 }}>
              {current.events.map((event) => (
                <li key={event.id} className="sa-card" style={{ margin: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <strong>{event.eventType === 'assigned' ? 'Trial assigned' : 'Trial extended'}</strong>
                    <span style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-xs)' }}>{formatDateTime(event.createdAt)}</span>
                  </div>
                  <div style={{ fontSize: 'var(--text-sm)', marginTop: 4 }}>
                    {describeActor(event)} · {formatDaysDelta(event.daysDelta)}
                  </div>
                  <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)' }}>
                    {event.previousEndsAt ? `${formatDateTime(event.previousEndsAt)} → ` : 'Ends '}
                    {formatDateTime(event.newEndsAt)}
                  </div>
                  {event.reason && <div style={{ fontSize: 'var(--text-xs)', marginTop: 4 }}>Reason: {event.reason}</div>}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </DetailDrawer>
  );
}
