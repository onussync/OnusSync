import { Link, useNavigate } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { Icon } from '../components/ui/Icons';
import { PageHeader } from '../components/ui/PageHeader';
import { Skeleton } from '../components/ui/Skeleton';
import { getVisibleNavItems, ROUTES } from '../config/routes';
import { AnalyticsSummaryPanel } from '../features/analytics/components/AnalyticsSummaryPanel';
import { UsageByChannelPanel } from '../features/usage/components/UsageByChannelPanel';
import { LaunchChecklistCard } from '../features/businesses/components/LaunchChecklistCard';
import { useTenant } from '../features/businesses/useTenant';
import { OverviewActivity } from '../features/overview/components/OverviewActivity';
import './DashboardHomePage.css';

export function DashboardHomePage() {
  const navigate = useNavigate();
  const {
    businesses,
    activeMembership,
    activeBusiness,
    isLoadingBusinesses,
    isLoadingProfile,
    businessesError,
    profileError,
  } = useTenant();

  const quickShortcuts = getVisibleNavItems(activeMembership?.role).filter(
    (item) => item.path !== ROUTES.overview && item.path !== ROUTES.diagnostics,
  );

  return (
    <div className="dashboard-home">
      <PageHeader
        eyebrow="Workspace overview"
        title={activeBusiness?.name ?? activeMembership?.businessName ?? 'Welcome to OnusSync'}
        subtitle={
          activeBusiness?.description ??
          (activeMembership
            ? 'Monitor live conversations, pending approvals, AI usage, and workspace configuration.'
            : 'Create or select a business workspace to get started.')
        }
        actions={
          activeMembership ? (
            <>
              <Badge tone={activeMembership.role === 'owner' ? 'info' : 'neutral'}>
                {activeMembership.role === 'owner' ? 'Owner' : 'Operator'}
              </Badge>
              <Button variant="secondary" size="sm" onClick={() => navigate(ROUTES.knowledge)}>
                <Icon name="fileText" size={14} />
                <span>Knowledge Base</span>
              </Button>
              <Button size="sm" onClick={() => navigate(ROUTES.conversations)}>
                <Icon name="message" size={14} />
                <span>Open Inbox</span>
              </Button>
            </>
          ) : undefined
        }
      />

      {businessesError && (
        <Alert tone="danger" title="Unable to load workspaces">
          {businessesError}
        </Alert>
      )}

      {profileError && (
        <Alert tone="danger" title="Unable to load active business profile">
          {profileError}
        </Alert>
      )}

      {isLoadingBusinesses && businesses.length === 0 ? (
        <Card>
          <CardBody>
            <div className="ui-skeleton-stack">
              <Skeleton width="35%" height={20} />
              <Skeleton width="65%" height={14} />
              <div className="dashboard-home__meta">
                <Skeleton height={54} />
                <Skeleton height={54} />
                <Skeleton height={54} />
                <Skeleton height={54} />
              </div>
            </div>
          </CardBody>
        </Card>
      ) : !activeMembership ? (
        <Card accent>
          <CardBody>
            <EmptyState
              icon="building"
              title="Create your first business workspace"
              description="Configure your business profile, operating hours, locations, and AI assistants in one isolated tenant workspace."
              action={
                <Button onClick={() => navigate(`${ROUTES.businesses}?mode=create`)}>
                  <span>Create business</span>
                  <Icon name="arrowRight" size={15} />
                </Button>
              }
            />
          </CardBody>
        </Card>
      ) : (
        <Card accent>
          <CardHeader
            title="Workspace configuration"
            subtitle="Active business defaults for hours, timezone, and conversation retention."
            actions={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => navigate(ROUTES.businesses)}
              >
                {activeMembership.role === 'owner' ? 'Manage profile' : 'View profile'}
              </Button>
            }
          />
          <CardBody>
            {isLoadingProfile && !activeBusiness ? (
              <div className="dashboard-home__meta">
                <Skeleton height={52} />
                <Skeleton height={52} />
                <Skeleton height={52} />
                <Skeleton height={52} />
              </div>
            ) : activeBusiness ? (
              <div className="dashboard-home__meta">
                <div className="dashboard-home__field">
                  <span className="dashboard-home__label">Timezone</span>
                  <span className="dashboard-home__value">
                    {activeBusiness.timezone ?? 'Not configured'}
                  </span>
                </div>
                <div className="dashboard-home__field">
                  <span className="dashboard-home__label">Weekly Hours</span>
                  <span className="dashboard-home__value">
                    {activeBusiness.openingHours ? '7-day schedule active' : 'Not configured'}
                  </span>
                </div>
                <div className="dashboard-home__field">
                  <span className="dashboard-home__label">Retention Policy</span>
                  <span className="dashboard-home__value">
                    {activeBusiness.retentionDays !== null
                      ? `${activeBusiness.retentionDays} days`
                      : 'Server default'}
                  </span>
                </div>
                <div className="dashboard-home__field">
                  <span className="dashboard-home__label">Contact Email</span>
                  <span className="dashboard-home__value">
                    {activeBusiness.contactEmail ?? 'Not configured'}
                  </span>
                </div>
              </div>
            ) : null}
          </CardBody>
        </Card>
      )}

      {activeMembership && (
        <LaunchChecklistCard
          key={`checklist:${activeMembership.businessId}`}
          businessId={activeMembership.businessId}
        />
      )}

      {activeMembership && (
        <OverviewActivity
          key={`activity:${activeMembership.businessId}:${activeMembership.role}`}
          membership={activeMembership}
        />
      )}

      {activeMembership && (
        <AnalyticsSummaryPanel
          key={`${activeMembership.businessId}:${activeMembership.role}`}
          membership={activeMembership}
        />
      )}

      {activeMembership && (
        <UsageByChannelPanel
          key={`usage:${activeMembership.businessId}:${activeMembership.role}`}
          membership={activeMembership}
        />
      )}

      <Card>
        <CardHeader
          title="Quick shortcuts"
          subtitle="Jump directly to workspace tools and channel integrations."
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(ROUTES.diagnostics)}
            >
              <Icon name="activity" size={14} />
              <span>System Diagnostics</span>
            </Button>
          }
        />
        <CardBody>
          <div className="dashboard-home__shortcuts">
            {quickShortcuts.map((item) => (
              <Link key={item.path} to={item.path} className="dashboard-home__shortcut">
                <span className="dashboard-home__shortcut-icon" aria-hidden="true">
                  <Icon name={item.icon} size={15} />
                </span>
                <span className="dashboard-home__shortcut-label">{item.label}</span>
                <Icon name="arrowRight" size={13} className="dashboard-home__shortcut-arrow" />
              </Link>
            ))}
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
