import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { Icon } from '../components/ui/Icons';
import { PageHeader } from '../components/ui/PageHeader';
import { SelectField } from '../components/ui/SelectField';
import { Spinner } from '../components/ui/Spinner';
import { useAuth } from '../features/auth/useAuth';
import type { UserMembershipSummary } from '../features/auth/types';
import { useTenant } from '../features/businesses/useTenant';
import { assistantRequest } from '../features/assistants/api';
import type { Assistant } from '../features/assistants/types';
import { listBusinessLocations } from '../features/locations/api';
import type { BusinessLocation } from '../features/locations/types';
import { ConversationApi } from '../features/conversations/api';
import { ConversationThread } from '../features/conversations/components/ConversationThread';
import { canStart, logicalRequest } from '../features/conversations/validation';
import type { Conversation, ConversationStatus } from '../features/conversations/types';
import './ConversationsPage.css';

type StatusFilter = 'all' | ConversationStatus;

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'pending_human', label: 'Pending human' },
  { value: 'human_active', label: 'Human active' },
  { value: 'closed', label: 'Closed' },
];

function conversationTone(status: Conversation['status']) {
  if (status === 'active') return 'success';
  if (status === 'pending_human') return 'warning';
  if (status === 'closed') return 'danger';
  return 'neutral';
}

function Workspace({ membership }: { membership: UserMembershipSummary }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('workspace') === membership.businessId ? params.get('conversation') : null;
  const [data, setData] = useState<{
    items: Conversation[];
    assistants: Assistant[];
    locations: BusinessLocation[];
    more: boolean;
  } | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [assistantId, setAssistantId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const request = useRef<{ content: string; key: string } | null>(null);
  const scope = useRef<{ api: ConversationApi; signal: AbortSignal } | null>(null);
  const [deleted, setDeleted] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const api = new ConversationApi(membership, controller.signal);
    scope.current = { api, signal: controller.signal };
    Promise.all([
      api.list(),
      assistantRequest(membership, controller.signal, 'list'),
      listBusinessLocations(membership.businessId, true, controller.signal),
    ])
      .then(([list, a, l]) => {
        if (controller.signal.aborted) return;
        if (l.businessId !== membership.businessId) {
          throw new Error('Location response belongs to another workspace.');
        }
        if ('assistants' in a) {
          setData({
            items: list.conversations,
            assistants: a.assistants,
            locations: l.locations,
            more: list.pagination.hasMore,
          });
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [membership, revision]);

  function refresh() {
    setError('');
    setData(null);
    setRevision((n) => n + 1);
  }

  async function act(operation: (api: ConversationApi) => Promise<void>) {
    const current = scope.current;
    if (!current || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      await operation(current.api);
    } catch (e) {
      if (!current.signal.aborted) {
        setError(e instanceof Error ? e.message : 'Request failed.');
      }
    } finally {
      locked.current = false;
      if (!current.signal.aborted) setBusy(false);
    }
  }

  const assistant = data?.assistants.find((a) => a.id === assistantId);
  const resolvedLocation = assistant?.locationId ?? (locationId || null);
  const filteredItems =
    data?.items.filter((c) => statusFilter === 'all' || c.status === statusFilter) ?? [];

  return (
    <div className="conversations-page">
      <PageHeader
        eyebrow="Customer engagement"
        title="Playground & Inbox"
        subtitle={`Staff testing & live handoffs for ${membership.businessName}.`}
        actions={
          <details className="playground-info">
            <summary>About this playground</summary>
            <p>
              Staff-only testing, not the public widget. Answers use the published assistant&apos;s
              approved knowledge and tools: grounded answers list their sources, abstentions are
              labelled, and each response shows a trace reference (request ID). Booking proposals
              wait for staff approval, and AI replies pause during human handoff.
            </p>
          </details>
        }
      />

      {error && (
        <Alert tone="danger" title="Unable to complete request">
          {error}{' '}
          <Button variant="secondary" size="sm" onClick={refresh}>
            Refresh conversations
          </Button>
        </Alert>
      )}

      {deleted && membership.role === 'owner' && (
        <Alert tone="info">
          Conversation deleted.{' '}
          <Button variant="secondary" size="sm" onClick={() => setPurging(true)}>
            Purge deleted conversation
          </Button>
        </Alert>
      )}

      {!data ? (
        !error && <Spinner label="Loading conversations" />
      ) : (
        <div className="conversations-workspace">
          <Card>
            <CardHeader
              title="Conversations"
              subtitle={`${data.items.length} loaded`}
              actions={
                <Button variant="ghost" size="sm" disabled={busy} onClick={refresh}>
                  <Icon name="refresh" size={14} />
                  <span>Refresh</span>
                </Button>
              }
            />
            <CardBody className="conversations-sidebar">
              <div className="conversations-new-box">
                <SelectField
                  id="playground-assistant"
                  label="Published assistant"
                  value={assistantId}
                  onChange={(e) => {
                    setAssistantId(e.target.value);
                    setLocationId('');
                  }}
                >
                  <option value="">Select an assistant</option>
                  {data.assistants
                    .filter(
                      (a) =>
                        a.publishedVersion &&
                        (!a.locationId ||
                          data.locations.some((l) => l.id === a.locationId && !l.archivedAt)),
                    )
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.publishedVersion?.displayName} · v{a.publishedVersion?.versionNumber}
                        {a.locationId
                          ? ` · ${data.locations.find((l) => l.id === a.locationId)?.name}`
                          : ' · Business'}
                      </option>
                    ))}
                </SelectField>
                <SelectField
                  id="playground-location"
                  label="Location context"
                  disabled={Boolean(assistant?.locationId)}
                  value={resolvedLocation ?? ''}
                  onChange={(e) => setLocationId(e.target.value)}
                >
                  <option value="">Entire business</option>
                  {data.locations
                    .filter((l) => !l.archivedAt)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                </SelectField>
                <Button
                  size="sm"
                  disabled={busy || !canStart(assistant, resolvedLocation, data.locations)}
                  onClick={() =>
                    void act(async (api) => {
                      const logical = logicalRequest(
                        request.current,
                        JSON.stringify([assistantId, resolvedLocation]),
                      );
                      request.current = logical;
                      const c = await api.create(assistantId, resolvedLocation, logical.key);
                      request.current = null;
                      setParams({ conversation: c.id, workspace: membership.businessId });
                      refresh();
                    })
                  }
                >
                  <Icon name="plus" size={14} />
                  <span>New conversation</span>
                </Button>
                {!data.assistants.some((a) => a.publishedVersion) && (
                  <p className="conversations-hint">
                    No published assistants available. An owner must publish an assistant first.
                  </p>
                )}
              </div>

              {data.items.length > 0 && (
                <div className="ui-filter-pills" role="group" aria-label="Filter conversations by status">
                  {STATUS_FILTERS.map((f) => (
                    <button
                      key={f.value}
                      type="button"
                      className="ui-filter-pill"
                      aria-pressed={statusFilter === f.value}
                      onClick={() => setStatusFilter(f.value)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}

              {filteredItems.length === 0 ? (
                <EmptyState
                  compact
                  icon="message"
                  title={data.items.length === 0 ? 'No conversations yet' : 'No matching conversations'}
                  description={
                    data.items.length === 0
                      ? 'Start a new playground session above.'
                      : 'Try selecting a different status filter.'
                  }
                />
              ) : (
                <nav aria-label="Conversation list">
                  {filteredItems.map((c) => (
                    <button
                      type="button"
                      className="conversation-list-item"
                      key={c.id}
                      aria-pressed={selected === c.id}
                      onClick={() =>
                        setParams({ conversation: c.id, workspace: membership.businessId })
                      }
                    >
                      <div className="conversation-list-item__top">
                        <strong>
                          {data.assistants.find((a) => a.id === c.assistantId)?.publishedVersion
                            ?.displayName ?? 'Conversation'}
                        </strong>
                        <Badge tone={conversationTone(c.status)}>
                          {c.status.replaceAll('_', ' ')}
                        </Badge>
                      </div>
                      <span className="conversation-list-item__meta">
                        {c.channel} · {new Date(c.createdAt).toLocaleString()}
                      </span>
                    </button>
                  ))}
                </nav>
              )}

              {data.more && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void act(async (api) => {
                      const next = await api.list(data.items.length);
                      setData({
                        ...data,
                        items: [...data.items, ...next.conversations],
                        more: next.pagination.hasMore,
                      });
                    })
                  }
                >
                  Load more conversations
                </Button>
              )}
            </CardBody>
          </Card>

          {selected ? (
            <ConversationThread
              key={selected}
              membership={membership}
              id={selected}
              onRemoved={(id, purged) => {
                setParams({});
                setDeleted(purged ? null : id);
                refresh();
              }}
            />
          ) : (
            <Card>
              <CardBody className="conversation-empty">
                <EmptyState
                  icon="message"
                  title="Ready to test your assistant?"
                  description="Choose a published assistant and start a staff playground conversation, or select an existing conversation from the inbox."
                />
              </CardBody>
            </Card>
          )}
        </div>
      )}

      <ConfirmDialog
        open={purging}
        title="Permanently purge deleted conversation?"
        description="All stored messages will be permanently removed. This cannot be undone."
        confirmLabel="Purge permanently"
        loading={busy}
        errorMessage={error}
        onCancel={() => setPurging(false)}
        onConfirm={() =>
          void act(async (api) => {
            if (deleted) await api.remove(deleted, true);
            setDeleted(null);
            setPurging(false);
          })
        }
      />
    </div>
  );
}

export function ConversationsPage() {
  const { user } = useAuth();
  const { activeMembership, activeBusinessId, isLoadingBusinesses } = useTenant();
  if (isLoadingBusinesses) return <Spinner label="Loading workspace" />;
  if (!user || !activeMembership || activeMembership.businessId !== activeBusinessId) {
    return <Alert tone="info">Select a business workspace to view conversations.</Alert>;
  }
  return (
    <Workspace
      key={`${user.id}:${activeBusinessId}:${activeMembership.role}`}
      membership={activeMembership}
    />
  );
}
