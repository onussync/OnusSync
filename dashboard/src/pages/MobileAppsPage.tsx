import { useEffect, useRef, useState } from 'react';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Icon } from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { assistantRequest } from '../features/assistants/api.ts';
import type { UserMembershipSummary } from '../features/auth/types';
import { useTenant } from '../features/businesses/useTenant';
import { createMobileApp, listMobileApps, setMobileAppStatus, updateMobileApp } from '../features/mobile-apps/api.ts';
import { MobileAppForm, type AssistantOptions } from '../features/mobile-apps/components/MobileAppForm';
import type { MobileApp, MobileAppFormValues } from '../features/mobile-apps/types.ts';
import {
  emptyMobileAppForm,
  formFromMobileApp,
  hasChanges,
  validateCreateMobileAppForm,
  validateEditMobileAppForm,
} from '../features/mobile-apps/validation.ts';
import { getAssistantLabel } from '../features/widget/validation.ts';
import './MobileAppsPage.css';

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export function MobileAppsPage() {
  const { activeBusinessId, activeMembership } = useTenant();

  if (!activeBusinessId || !activeMembership || activeMembership.businessId !== activeBusinessId) {
    return <main className="mobile-apps-page"><Spinner label="Loading mobile apps" /></main>;
  }

  // Keyed by workspace: switching business remounts, so no state leaks across tenants.
  return <MobileAppsWorkspace key={`${activeMembership.membershipId}:${activeBusinessId}`} membership={activeMembership} />;
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    window.clearTimeout(timer.current);
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    timer.current = window.setTimeout(() => setState('idle'), 2500);
  }

  return (
    <span className="mobile-app-details__copy">
      <Button variant="secondary" size="sm" onClick={() => void copy()} aria-label={label}>{state === 'copied' ? 'Copied' : 'Copy'}</Button>
      <span role="status" className="mobile-app-details__copy-status">
        {state === 'copied' ? `${label}: copied.` : state === 'failed' ? 'Copy failed. Select the text and copy it manually.' : ''}
      </span>
    </span>
  );
}

function StatusBadge({ status }: { status: MobileApp['status'] }) {
  return <Badge tone={status === 'active' ? 'success' : 'neutral'}>{status === 'active' ? 'Active' : 'Disabled'}</Badge>;
}

function MobileAppsWorkspace({ membership }: { membership: UserMembershipSummary }) {
  const { businessId, membershipId, businessName, role } = membership;
  const isOwner = role === 'owner';

  const [apps, setApps] = useState<MobileApp[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [assistants, setAssistants] = useState<AssistantOptions>({ kind: 'loading' });
  const [assistantsRevision, setAssistantsRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    listMobileApps(businessId, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setApps(next);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(error, 'Unable to load mobile apps.'));
      });
    return () => controller.abort();
  }, [businessId, revision]);

  useEffect(() => {
    const controller = new AbortController();
    assistantRequest({ businessId, membershipId, businessName, role }, controller.signal, 'list')
      .then((result) => {
        if (!controller.signal.aborted) setAssistants({ kind: 'loaded', assistants: 'assistants' in result ? result.assistants : [] });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setAssistants({ kind: 'error', message: errorMessage(error, 'Unable to load assistants.') });
      });
    return () => controller.abort();
  }, [businessId, membershipId, businessName, role, assistantsRevision]);

  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  const selected = apps?.find((item) => item.id === selectedId) ?? apps?.[0] ?? null;
  const assistantIds = new Set(assistants.kind === 'loaded' ? assistants.assistants.map((item) => item.id) : []);
  const assistantName = (assistantId: string) => {
    if (assistants.kind !== 'loaded') return null;
    const assistant = assistants.assistants.find((item) => item.id === assistantId);
    return assistant ? getAssistantLabel(assistant) : null;
  };

  function replaceApp(app: MobileApp) {
    setApps((current) => [app, ...(current ?? []).filter((item) => item.id !== app.id)]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    setSelectedId(app.id);
  }

  function retryAssistants() {
    setAssistants({ kind: 'loading' });
    setAssistantsRevision((value) => value + 1);
  }

  async function submitCreate(values: MobileAppFormValues) {
    const { errors, payload } = validateCreateMobileAppForm(values, assistantIds);
    if (!payload) return { errors };
    try {
      const app = await createMobileApp(membership, payload);
      replaceApp(app);
      setCreating(false);
      setNotice({ tone: 'success', text: `“${app.name}” is registered. Add its public app ID to your Android app configuration.` });
      setRevision((value) => value + 1);
      return { errors: {} };
    } catch (error) {
      return { errors: {}, message: errorMessage(error, 'Unable to register the app.') };
    }
  }

  async function submitEdit(app: MobileApp, values: MobileAppFormValues) {
    const { errors, payload } = validateEditMobileAppForm(app, values, assistantIds);
    if (!payload) return { errors };
    if (!hasChanges(payload)) {
      setEditing(false);
      return { errors: {} };
    }
    try {
      replaceApp(await updateMobileApp(membership, app.id, payload));
      setEditing(false);
      setNotice({ tone: 'success', text: 'Configuration saved.' });
      return { errors: {} };
    } catch (error) {
      return { errors: {}, message: errorMessage(error, 'Unable to save the configuration.') };
    }
  }

  async function changeStatus(app: MobileApp, status: MobileApp['status']) {
    setStatusBusy(true);
    setStatusError(null);
    try {
      replaceApp(await setMobileAppStatus(membership, app.id, status));
      setConfirmDisable(false);
      setNotice({ tone: 'success', text: status === 'active' ? `“${app.name}” is enabled.` : `“${app.name}” is disabled and its active sessions were signed out.` });
    } catch (error) {
      setStatusError(errorMessage(error, 'Unable to change the app status.'));
    } finally {
      setStatusBusy(false);
    }
  }

  if (apps === null && !loadError) {
    return <main className="mobile-apps-page"><Spinner label="Loading mobile apps" /></main>;
  }

  return (
    <main className="mobile-apps-page">
      <header className="mobile-apps-page__heading">
        <div>
          <h1>Mobile Apps</h1>
          <p>Register the Android apps that let your customers chat with your assistant.</p>
        </div>
        {isOwner && !creating && (
          <Button onClick={() => { setCreating(true); setEditing(false); setNotice(null); }}>
            <Icon name="plus" size={16} />Register app
          </Button>
        )}
      </header>

      {notice && (
        <div ref={noticeRef} tabIndex={-1} className="mobile-apps-page__notice">
          <Alert tone={notice.tone}>{notice.text}</Alert>
        </div>
      )}

      {!isOwner && <Alert tone="info">You can view mobile apps. Only business owners can register or change them.</Alert>}

      {creating && (
        <Card>
          <CardHeader title="Register an Android app" subtitle="A public app ID is generated for you after registration." />
          <CardBody>
            <MobileAppForm
              mode="create"
              idPrefix="mobile-app-create"
              initialValues={emptyMobileAppForm()}
              assistants={assistants}
              onRetryAssistants={retryAssistants}
              onSubmit={submitCreate}
              onCancel={() => setCreating(false)}
            />
          </CardBody>
        </Card>
      )}

      {loadError && (
        <Alert tone={apps ? 'warning' : 'danger'} title={apps ? 'The app list could not be refreshed' : undefined}>
          <span>{loadError}</span>{' '}
          <Button size="sm" variant="secondary" onClick={() => { setLoadError(null); setRevision((value) => value + 1); }}>Retry</Button>
        </Alert>
      )}

      {apps && apps.length === 0 && (
        <Card>
          <CardBody>
            <p>
              No mobile apps are registered for this business yet.
              {isOwner ? ' Register your Android app to get a public app ID for the mobile SDK.' : ' A business owner can register one.'}
            </p>
          </CardBody>
        </Card>
      )}

      {apps && apps.length > 0 && selected && (
        <div className="mobile-apps-page__layout">
          <Card>
            <CardHeader title="Registered apps" subtitle={`${apps.length} Android app${apps.length === 1 ? '' : 's'}`} />
            <CardBody>
              <ul className="mobile-app-list" aria-label="Registered mobile apps">
                {apps.map((app) => (
                  <li key={app.id}>
                    <button
                      type="button"
                      className={`mobile-app-list__item${app.id === selected.id ? ' mobile-app-list__item--selected' : ''}`}
                      aria-current={app.id === selected.id ? 'true' : undefined}
                      onClick={() => { setSelectedId(app.id); setEditing(false); setStatusError(null); }}
                    >
                      <span className="mobile-app-list__name">{app.name}</span>
                      <code>{app.androidPackageName}</code>
                      <span className="mobile-app-list__meta"><StatusBadge status={app.status} /><span>{app.activeDeviceCount} active device{app.activeDeviceCount === 1 ? '' : 's'}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title={selected.name}
              subtitle="Android app"
              actions={isOwner && !editing ? (
                <div className="mobile-app-details__actions">
                  <Button variant="secondary" size="sm" onClick={() => { setEditing(true); setCreating(false); setNotice(null); }}>
                    <Icon name="edit" size={14} />Edit
                  </Button>
                  {selected.status === 'active' ? (
                    <Button variant="danger" size="sm" onClick={() => { setStatusError(null); setConfirmDisable(true); }}>Disable</Button>
                  ) : (
                    <Button size="sm" disabled={statusBusy} onClick={() => void changeStatus(selected, 'active')}>
                      {statusBusy ? 'Enabling…' : 'Enable'}
                    </Button>
                  )}
                </div>
              ) : undefined}
            />
            <CardBody className="mobile-app-details">
              {statusError && !confirmDisable && <Alert tone="danger">{statusError}</Alert>}
              {editing ? (
                <MobileAppForm
                  key={selected.id}
                  mode="edit"
                  idPrefix="mobile-app-edit"
                  initialValues={formFromMobileApp(selected)}
                  assistants={assistants}
                  onRetryAssistants={retryAssistants}
                  onSubmit={(values) => submitEdit(selected, values)}
                  onCancel={() => setEditing(false)}
                />
              ) : (
                <dl className="mobile-app-details__grid">
                  <div className="mobile-app-details__item mobile-app-details__item--wide">
                    <dt>Public app ID</dt>
                    <dd className="mobile-app-details__id-row">
                      <code data-testid="mobile-public-app-id">{selected.publicAppId}</code>
                      <CopyValue value={selected.publicAppId} label="Copy public app ID" />
                    </dd>
                    <dd className="mobile-app-details__hint">Not a secret. Put it in your Android app’s SDK configuration.</dd>
                  </div>
                  <div className="mobile-app-details__item"><dt>Status</dt><dd><StatusBadge status={selected.status} /></dd></div>
                  <div className="mobile-app-details__item"><dt>Active devices</dt><dd>{selected.activeDeviceCount}</dd></div>
                  <div className="mobile-app-details__item mobile-app-details__item--wide">
                    <dt>Android package name</dt><dd><code>{selected.androidPackageName}</code></dd>
                  </div>
                  <div className="mobile-app-details__item"><dt>Assistant</dt><dd>{assistantName(selected.assistantId) ?? <code>{selected.assistantId}</code>}</dd></div>
                  <div className="mobile-app-details__item"><dt>Registered</dt><dd>{new Date(selected.createdAt).toLocaleDateString()}</dd></div>
                  <div className="mobile-app-details__item"><dt>Anonymous users</dt><dd>{selected.config.allowAnonymousUsers ? 'Allowed' : 'Not allowed'}</dd></div>
                  <div className="mobile-app-details__item"><dt>Device integrity check</dt><dd>{selected.config.requireDeviceIntegrity ? 'Required' : 'Not required'}</dd></div>
                </dl>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      {selected && (
        <ConfirmDialog
          open={confirmDisable}
          title={`Disable “${selected.name}”?`}
          description="The app stops serving chats right away and every active session on its devices is signed out. You can enable it again later; users then start new sessions."
          confirmLabel="Disable app"
          loading={statusBusy}
          errorMessage={confirmDisable ? statusError : null}
          onConfirm={() => void changeStatus(selected, 'disabled')}
          onCancel={() => setConfirmDisable(false)}
        />
      )}
    </main>
  );
}
