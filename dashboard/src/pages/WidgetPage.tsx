import { useEffect, useRef, useState } from 'react';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Icon } from '../components/ui/Icons';
import { SelectField } from '../components/ui/SelectField';
import { Spinner } from '../components/ui/Spinner';
import { assistantRequest } from '../features/assistants/api.ts';
import type { UserMembershipSummary } from '../features/auth/types';
import { useTenant } from '../features/businesses/useTenant';
import { listWidgetInstallations } from '../features/widget/api.ts';
import { CreateInstallationForm, type AssistantOptionsState } from '../features/widget/components/CreateInstallationForm';
import { InstallationDetails } from '../features/widget/components/InstallationDetails';
import { ReactWebSdkCard } from '../features/widget/components/ReactWebSdkCard';
import { getWidgetEmbedConfig } from '../features/widget/embed.ts';
import type { WidgetInstallation, WidgetTemplate } from '../features/widget/types.ts';
import { getAssistantLabel } from '../features/widget/validation.ts';
import { apiRequest } from '../services/api/client.ts';
import './WidgetPage.css';

const TEMPLATES: { id: WidgetTemplate; name: string; description: string }[] = [
  { id: 'system', name: 'Follow system', description: 'Automatically match each visitor’s light or dark system setting.' },
  { id: 'professional-dark', name: 'Professional Dark', description: 'Dark navy surfaces with a bright blue accent.' },
  { id: 'professional-light', name: 'Professional Light', description: 'Light surfaces with clear borders and blue actions.' },
  { id: 'minimal', name: 'Minimal', description: 'Compact, flatter surfaces with a simple launcher.' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type TemplateNotice = { installationId: string; kind: 'saved' } | { installationId: string; kind: 'error'; message: string };

export function WidgetPage() {
  const { activeBusinessId, activeMembership } = useTenant();

  if (!activeBusinessId || !activeMembership || activeMembership.businessId !== activeBusinessId) {
    return <main className="widget-page"><Spinner label="Loading widget settings" /></main>;
  }

  // Keyed by workspace: switching business remounts, so no state leaks across tenants.
  return <WidgetWorkspace key={`${activeMembership.membershipId}:${activeBusinessId}`} membership={activeMembership} />;
}

function WidgetWorkspace({ membership }: { membership: UserMembershipSummary }) {
  const { businessId, membershipId, businessName, role } = membership;
  const isOwner = role === 'owner';
  const embedConfig = getWidgetEmbedConfig();

  const [installations, setInstallations] = useState<WidgetInstallation[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [installationId, setInstallationId] = useState('');
  const [templateDraft, setTemplateDraft] = useState<{ installationId: string; template: WidgetTemplate } | null>(null);
  const [templateNotice, setTemplateNotice] = useState<TemplateNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const [assistants, setAssistants] = useState<AssistantOptionsState>({ kind: 'loading' });
  const [assistantsRevision, setAssistantsRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<WidgetInstallation | null>(null);
  const createdNoticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    listWidgetInstallations(businessId, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setInstallations(next);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Unable to load widget installations.');
      });
    return () => controller.abort();
  }, [businessId, revision]);

  // Assistant names for the details view and the create form (owners and operators may list).
  useEffect(() => {
    const controller = new AbortController();
    assistantRequest({ businessId, membershipId, businessName, role }, controller.signal, 'list')
      .then((result) => {
        if (!controller.signal.aborted) setAssistants({ kind: 'loaded', assistants: 'assistants' in result ? result.assistants : [] });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setAssistants({ kind: 'error', message: error instanceof Error ? error.message : 'Unable to load assistants.' });
      });
    return () => controller.abort();
  }, [businessId, membershipId, businessName, role, assistantsRevision]);

  useEffect(() => {
    if (created) createdNoticeRef.current?.focus();
  }, [created]);

  const selectedInstallation = installations?.find((item) => item.id === installationId) ?? installations?.[0] ?? null;
  const template = templateDraft && templateDraft.installationId === selectedInstallation?.id
    ? templateDraft.template
    : selectedInstallation?.template ?? 'system';
  const notice = templateNotice?.installationId === selectedInstallation?.id ? templateNotice : null;
  const assistantName = (assistantId: string) => {
    if (assistants.kind !== 'loaded') return null;
    const assistant = assistants.assistants.find((item) => item.id === assistantId);
    return assistant ? getAssistantLabel(assistant) : null;
  };

  function retryInstallations() {
    setLoadError(null);
    setRevision((value) => value + 1);
  }

  function retryAssistants() {
    setAssistants({ kind: 'loading' });
    setAssistantsRevision((value) => value + 1);
  }

  function handleCreated(installation: WidgetInstallation) {
    setCreating(false);
    setCreated(installation);
    // Show the new installation immediately, then refresh the list from the server.
    setInstallations((current) => [installation, ...(current ?? []).filter((item) => item.id !== installation.id)]);
    setInstallationId(installation.id);
    setRevision((value) => value + 1);
  }

  async function saveTemplate() {
    if (!selectedInstallation || !isOwner) return;
    const target = selectedInstallation.id;
    setSaving(true);
    setTemplateNotice(null);
    try {
      const response = await apiRequest<unknown>(
        `/businesses/${encodeURIComponent(businessId)}/widget-installations/${encodeURIComponent(target)}`,
        { method: 'PATCH', body: { template } },
      );
      if (!isRecord(response) || response.businessId !== businessId || !isRecord(response.installation) ||
        response.installation.id !== target || response.installation.template !== template) {
        throw new Error('Saved widget template could not be verified.');
      }
      setInstallations((current) => current?.map((item) => item.id === target ? { ...item, template } : item) ?? current);
      setTemplateDraft(null);
      setTemplateNotice({ installationId: target, kind: 'saved' });
    } catch (error) {
      setTemplateNotice({ installationId: target, kind: 'error', message: error instanceof Error ? error.message : 'Unable to save the widget template.' });
    } finally {
      setSaving(false);
    }
  }

  if (installations === null && !loadError) {
    return <main className="widget-page"><Spinner label="Loading widget settings" /></main>;
  }

  const activeCount = installations?.filter((item) => item.status === 'active').length ?? 0;

  return (
    <main className="widget-page">
      <header className="widget-page__heading">
        <div>
          <h1>Web Apps</h1>
          <p>Manage website chat widget installations and web SDK integrations for {businessName}.</p>
        </div>
        {isOwner && !creating && (
          <Button onClick={() => { setCreating(true); setCreated(null); }}>
            <Icon name="plus" size={16} />Create installation
          </Button>
        )}
      </header>

      <section className="web-integration__section" aria-labelledby="chat-widget-section-heading">
        <div className="web-integration__section-header">
          <div className="web-integration__title">
            <span className="web-integration__icon" aria-hidden="true">
              <Icon name="globe" size={18} />
            </span>
            <div>
              <h2 id="chat-widget-section-heading">Chat Widget</h2>
              <p>Script tag widget for embedding visitor chat on your websites.</p>
            </div>
          </div>
          <Badge tone={activeCount > 0 ? 'success' : 'neutral'}>
            {activeCount > 0 ? `${activeCount} active` : 'Inactive'}
          </Badge>
        </div>

      {created && (
        <div ref={createdNoticeRef} tabIndex={-1} className="widget-page__notice">
          <Alert tone="success" title="Installation created">
            <span>“{created.name}” is ready. Installation ID: <code>{created.id}</code>. Copy the embed script below and add it to your website.</span>
          </Alert>
        </div>
      )}

      {creating && (
        <CreateInstallationForm
          membership={membership}
          assistants={assistants}
          onRetryAssistants={retryAssistants}
          onCancel={() => setCreating(false)}
          onCreated={handleCreated}
        />
      )}

      {loadError && (
        <Alert tone={installations ? 'warning' : 'danger'} title={installations ? 'The installation list could not be refreshed' : undefined}>
          <span>{loadError}</span> <Button size="sm" variant="secondary" onClick={retryInstallations}>Retry</Button>
        </Alert>
      )}
      {installations && installations.length === 0 && (
        <Card>
          <CardBody>
            <p>
              No widget installations exist for this business yet.
              {isOwner ? ' Create one to get an embed script for your website.' : ' A business owner can create one.'}
            </p>
          </CardBody>
        </Card>
      )}
      {installations && installations.length > 0 && selectedInstallation && (
        <>
          <Card>
            <CardHeader title="Website installation" subtitle="Each installation can use its own chat template." />
            <CardBody className="widget-page__installation">
              <SelectField id="widget-installation" label="Installation" value={selectedInstallation.id} onChange={(event) => setInstallationId(event.target.value)}>
                {installations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </SelectField>
              <InstallationDetails
                key={selectedInstallation.id}
                installation={selectedInstallation}
                assistantName={assistantName(selectedInstallation.assistantId)}
                embedConfig={embedConfig}
              />
            </CardBody>
          </Card>

          <section className="widget-page__templates" aria-label="Choose a widget template">
            {TEMPLATES.map((option) => (
              <label key={option.id} className={`widget-template ${template === option.id ? 'widget-template--selected' : ''}`}>
                <span className="widget-template__heading">
                  <strong>{option.name}</strong>
                  <input type="radio" name="widget-template" value={option.id} checked={template === option.id} onChange={() => { setTemplateDraft({ installationId: selectedInstallation.id, template: option.id }); setTemplateNotice(null); }} disabled={!isOwner || saving} />
                  {template === option.id && <span className="widget-template__selected-label">Selected</span>}
                </span>
                <span className={`widget-template__preview widget-template__preview--${option.id}`} aria-hidden="true">
                  <span className="widget-template__sample-header"><span>Support assistant</span><b>×</b></span>
                  <span className="widget-template__sample-message"><span>Hello! How can I help?</span></span>
                  <span className="widget-template__sample-reply"><span>Ask about your services</span></span>
                  <span className="widget-template__sample-input"><span>Write a message…</span><b>➤</b></span>
                </span>
                <span className="widget-template__copy"><span>{option.description}</span></span>
              </label>
            ))}
          </section>

          {!isOwner && <Alert tone="warning">Business owner permission thevai; current template view-only.</Alert>}
          {notice?.kind === 'error' && <Alert tone="danger">{notice.message}</Alert>}
          {notice?.kind === 'saved' && <Alert tone="success">Template saved. New visitor sessions use this template.</Alert>}
          {isOwner && <div className="widget-page__actions"><span>Changes apply to new visitor sessions.</span><Button onClick={() => void saveTemplate()} disabled={saving || template === selectedInstallation.template}>{saving ? 'Saving…' : 'Save template'}</Button></div>}
        </>
      )}
      </section>

      <section className="web-integration__section" aria-label="React Web SDK integration">
        <ReactWebSdkCard businessName={businessName} isOwner={isOwner} />
      </section>
    </main>
  );
}
