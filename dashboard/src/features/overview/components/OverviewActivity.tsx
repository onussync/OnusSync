import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../../../components/ui/Alert';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Icon } from '../../../components/ui/Icons';
import { Spinner } from '../../../components/ui/Spinner';
import { ROUTES } from '../../../config/routes';
import { ApprovalsApi, formatApprovalError } from '../../approvals/api';
import { describeApprovalStatus } from '../../approvals/status';
import type { ApprovalRequest } from '../../approvals/types';
import type { UserMembershipSummary } from '../../auth/types';
import { ConversationApi, formatConversationError } from '../../conversations/api';
import type { Conversation } from '../../conversations/types';
import {
  approvalLink,
  conversationLink,
  describeConversationStatus,
  formatActivityTime,
  OVERVIEW_ACTIVITY_LIMIT,
} from '../activity';
import './OverviewActivity.css';

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

/**
 * Loads one read-only list for the active workspace. The caller keys the component by
 * business, so a workspace switch unmounts it and aborts any in-flight request.
 */
function useActivityList<T>(load: (signal: AbortSignal) => Promise<T>, formatError: (error: unknown) => string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ revision: number; value: Load<T> } | null>(null);
  // Loader and formatter are fixed for the mount (the component is keyed by workspace).
  const fns = useRef({ load, formatError });

  useEffect(() => {
    const controller = new AbortController();
    const { load, formatError } = fns.current;
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ revision, value: { status: 'ready', data } }); },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ revision, value: { status: 'error', message: formatError(error) } });
      },
    );
    return () => controller.abort();
  }, [revision]);

  const state: Load<T> = result?.revision === revision ? result.value : { status: 'loading' };
  return { state, retry: () => setRevision((n) => n + 1) };
}

function ActivityBody<T>({
  state,
  retry,
  loadingLabel,
  errorTitle,
  children,
}: {
  state: Load<T>;
  retry: () => void;
  loadingLabel: string;
  errorTitle: string;
  children: (data: T) => ReactNode;
}) {
  if (state.status === 'loading') {
    return (
      <div className="overview-activity__state">
        <Spinner size="sm" label={loadingLabel} />
        <span>{loadingLabel}...</span>
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <Alert tone="danger" title={errorTitle}>
        <span className="overview-activity__error">{state.message}</span>{' '}
        <Button variant="secondary" size="sm" onClick={retry}>Retry</Button>
      </Alert>
    );
  }
  return <>{children(state.data)}</>;
}

function PendingApprovalsCard({ membership }: { membership: UserMembershipSummary }) {
  const { state, retry } = useActivityList(
    (signal) => new ApprovalsApi(membership, signal).listApprovals({ status: 'pending', limit: OVERVIEW_ACTIVITY_LIMIT }),
    formatApprovalError,
  );
  const total = state.status === 'ready' ? state.data.total : null;

  return (
    <Card className="overview-activity__card">
      <CardHeader
        title="Pending approvals"
        subtitle="Booking confirmations waiting for a staff decision."
        actions={total !== null ? <Badge tone={total > 0 ? 'warning' : 'neutral'}>{total} pending</Badge> : undefined}
      />
      <CardBody>
        <ActivityBody state={state} retry={retry} loadingLabel="Loading pending approvals" errorTitle="Unable to load approvals">
          {({ approvals }: { approvals: ApprovalRequest[] }) =>
            approvals.length === 0 ? (
              <p className="overview-activity__empty">
                <Icon name="check" size={15} />
                <span>No approvals waiting. You are all caught up.</span>
              </p>
            ) : (
              <ul className="overview-activity__list" aria-label="Pending approvals">
                {approvals.map((approval) => {
                  const view = describeApprovalStatus(approval);
                  return (
                    <li key={approval.id}>
                      <Link to={approvalLink(approval.id)} className="overview-activity__row">
                        <span className="overview-activity__icon" aria-hidden="true"><Icon name="clock" size={15} /></span>
                        <span className="overview-activity__main">
                          <span className="overview-activity__title">Booking confirmation</span>
                          <span className="overview-activity__meta">
                            Requested {formatActivityTime(approval.createdAt)} · Expires {formatActivityTime(approval.expiresAt)}
                          </span>
                        </span>
                        <Badge tone={view.tone}>{view.label}</Badge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )
          }
        </ActivityBody>
        <Link to={ROUTES.approvals} className="overview-activity__more">
          View all approvals <Icon name="arrowRight" size={13} />
        </Link>
      </CardBody>
    </Card>
  );
}

function RecentConversationsCard({ membership }: { membership: UserMembershipSummary }) {
  const { state, retry } = useActivityList(
    (signal) => new ConversationApi(membership, signal).list(0),
    formatConversationError,
  );

  return (
    <Card className="overview-activity__card">
      <CardHeader title="Recent conversations" subtitle="Latest visitor, mobile, and playground activity in this workspace." />
      <CardBody>
        <ActivityBody state={state} retry={retry} loadingLabel="Loading recent conversations" errorTitle="Unable to load conversations">
          {({ conversations }: { conversations: Conversation[] }) =>
            conversations.length === 0 ? (
              <p className="overview-activity__empty">
                <Icon name="message" size={15} />
                <span>No conversations yet.</span>
              </p>
            ) : (
              <ul className="overview-activity__list" aria-label="Recent conversations">
                {conversations.slice(0, OVERVIEW_ACTIVITY_LIMIT).map((conversation) => {
                  const view = describeConversationStatus(conversation.status);
                  return (
                    <li key={conversation.id}>
                      <Link to={conversationLink(conversation)} className="overview-activity__row">
                        <span className="overview-activity__icon" aria-hidden="true"><Icon name="message" size={15} /></span>
                        <span className="overview-activity__main">
                          <span className="overview-activity__title">
                            {{ visitor: 'Visitor chat', mobile: 'Mobile chat', playground: 'Playground chat' }[conversation.channel]}
                          </span>
                          <span className="overview-activity__meta">
                            {conversation.messageCount} {conversation.messageCount === 1 ? 'message' : 'messages'} · Updated {formatActivityTime(conversation.updatedAt)}
                          </span>
                        </span>
                        <Badge tone={view.tone}>{view.label}</Badge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )
          }
        </ActivityBody>
        <Link to={ROUTES.conversations} className="overview-activity__more">
          Open inbox <Icon name="arrowRight" size={13} />
        </Link>
      </CardBody>
    </Card>
  );
}

/** Read-only activity cards for the Overview page. Mount with `key={businessId}`. */
export function OverviewActivity({ membership }: { membership: UserMembershipSummary }) {
  return (
    <div className="overview-activity">
      <PendingApprovalsCard membership={membership} />
      <RecentConversationsCard membership={membership} />
    </div>
  );
}
