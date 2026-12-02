import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../../../components/ui/Alert';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Icon } from '../../../components/ui/Icons';
import { Skeleton } from '../../../components/ui/Skeleton';
import { ROUTES } from '../../../config/routes';
import { getLaunchChecklist } from '../api';
import type { LaunchChecklistResponse, LaunchChecklistStepKey } from '../types';

const STEP_ROUTE: Record<LaunchChecklistStepKey, string> = {
  account_created: ROUTES.staff,
  business_configured: ROUTES.businesses,
  assistant_created: ROUTES.assistants,
  knowledge_base_ready: ROUTES.knowledge,
  chatbot_configured: ROUTES.widget,
  website_integration_verified: ROUTES.widget,
  test_conversation_successful: ROUTES.conversations,
  chatbot_live: ROUTES.widget,
};

export function LaunchChecklistCard({ businessId }: { businessId: string }) {
  const [checklist, setChecklist] = useState<LaunchChecklistResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    getLaunchChecklist(businessId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setChecklist(data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to load launch checklist.');
        }
      });

    return () => controller.abort();
  }, [businessId, revision]);

  return (
    <Card>
      <CardHeader
        title="Launch checklist"
        subtitle="Real-time readiness verified from your workspace configuration and live traffic."
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {checklist && (
              <Badge tone={checklist.isLive ? 'success' : 'info'}>
                {checklist.isLive ? 'Chatbot Live' : `${checklist.completedCount} / ${checklist.totalCount} complete`}
              </Badge>
            )}
            <Button variant="ghost" size="sm" onClick={() => setRevision((n) => n + 1)}>
              Refresh
            </Button>
          </div>
        }
      />
      <CardBody>
        {error ? (
          <Alert tone="danger" title="Unable to load launch checklist">
            {error}
          </Alert>
        ) : !checklist ? (
          <div className="ui-skeleton-stack">
            <Skeleton height={36} />
            <Skeleton height={36} />
            <Skeleton height={36} />
          </div>
        ) : (
          <ol
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'grid',
              gap: '0.625rem',
            }}
          >
            {checklist.steps.map((step) => (
              <li
                key={step.key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '1rem',
                  padding: '0.625rem 0.75rem',
                  borderRadius: '0.5rem',
                  border: '1px solid var(--color-border-subtle, rgba(148, 163, 184, 0.2))',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
                  <Badge tone={step.completed ? 'success' : 'neutral'}>
                    {step.completed ? <Icon name="check" size={12} /> : step.stepNumber}
                  </Badge>
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {step.stepNumber}. {step.title}
                    </div>
                    <div style={{ fontSize: '0.85rem', opacity: 0.8 }}>{step.detail}</div>
                  </div>
                </div>
                <Link
                  to={STEP_ROUTE[step.key]}
                  style={{ fontSize: '0.85rem', fontWeight: 500, whiteSpace: 'nowrap' }}
                >
                  {step.completed ? 'Review' : 'Configure'}
                </Link>
              </li>
            ))}
          </ol>
        )}
      </CardBody>
    </Card>
  );
}

