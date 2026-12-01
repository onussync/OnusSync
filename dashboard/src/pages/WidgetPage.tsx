import { useEffect, useMemo, useState } from 'react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { SelectField } from '../components/ui/SelectField';
import { Spinner } from '../components/ui/Spinner';
import { useTenant } from '../features/businesses/useTenant';
import { apiRequest } from '../services/api/client.ts';
import './WidgetPage.css';

type WidgetTemplate = 'system' | 'professional-dark' | 'professional-light' | 'minimal';
interface Installation {
  id: string;
  name: string;
  allowedOrigins: string[];
  template: WidgetTemplate;
}

const TEMPLATES: { id: WidgetTemplate; name: string; description: string }[] = [
  { id: 'system', name: 'Follow system', description: 'Automatically match each visitor’s light or dark system setting.' },
  { id: 'professional-dark', name: 'Professional Dark', description: 'Dark navy surfaces with a bright blue accent.' },
  { id: 'professional-light', name: 'Professional Light', description: 'Light surfaces with clear borders and blue actions.' },
  { id: 'minimal', name: 'Minimal', description: 'Compact, flatter surfaces with a simple launcher.' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseInstallations(value: unknown, businessId: string): Installation[] {
  if (!isRecord(value) || value.businessId !== businessId || !Array.isArray(value.installations)) {
    throw new Error('Widget installation response could not be verified.');
  }
  return value.installations.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
      !Array.isArray(entry.allowedOrigins) || !entry.allowedOrigins.every((origin) => typeof origin === 'string') ||
      !TEMPLATES.some((template) => template.id === entry.template)) {
      throw new Error('Widget installation response could not be verified.');
    }
    return {
      id: entry.id,
      name: entry.name,
      allowedOrigins: entry.allowedOrigins as string[],
      template: entry.template as WidgetTemplate,
    };
  });
}

export function WidgetPage() {
  const { activeBusinessId, activeMembership } = useTenant();
  const [installations, setInstallations] = useState<Installation[] | null>(null);
  const [installationId, setInstallationId] = useState('');
  const [template, setTemplate] = useState<WidgetTemplate>('system');
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!activeBusinessId) return;
    const controller = new AbortController();
    setInstallations(null);
    setLoadingError(null);
    apiRequest<unknown>(`/businesses/${encodeURIComponent(activeBusinessId)}/widget-installations`, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const next = parseInstallations(response, activeBusinessId);
        setInstallations(next);
        setInstallationId((current) => next.some((item) => item.id === current) ? current : next[0]?.id ?? '');
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadingError(error instanceof Error ? error.message : 'Unable to load widget installations.');
      });
    return () => controller.abort();
  }, [activeBusinessId, revision]);

  const selectedInstallation = useMemo(
    () => installations?.find((item) => item.id === installationId) ?? null,
    [installations, installationId],
  );
  const isOwner = activeMembership?.role === 'owner';

  useEffect(() => {
    setTemplate(selectedInstallation?.template ?? 'system');
    setSaved(false);
    setSaveError(null);
  }, [selectedInstallation?.id, selectedInstallation?.template]);

  async function saveTemplate() {
    if (!activeBusinessId || !selectedInstallation || !isOwner) return;
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await apiRequest<unknown>(
        `/businesses/${encodeURIComponent(activeBusinessId)}/widget-installations/${encodeURIComponent(selectedInstallation.id)}`,
        { method: 'PATCH', body: { template } },
      );
      if (!isRecord(response) || response.businessId !== activeBusinessId || !isRecord(response.installation) ||
        response.installation.id !== selectedInstallation.id || response.installation.template !== template) {
        throw new Error('Saved widget template could not be verified.');
      }
      setInstallations((current) => current?.map((item) => item.id === selectedInstallation.id ? { ...item, template } : item) ?? current);
      setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Unable to save the widget template.');
    } finally {
      setSaving(false);
    }
  }

  if (!activeBusinessId || installations === null) {
    return <main className="widget-page"><Spinner label="Loading widget settings" /></main>;
  }

  return (
    <main className="widget-page">
      <header className="widget-page__heading">
        <div><h1>Chat Widget</h1><p>Choose how the visitor chat appears on each website.</p></div>
      </header>
      {loadingError && <Alert tone="danger">{loadingError}<Button onClick={() => setRevision((value) => value + 1)}>Retry</Button></Alert>}
      {!loadingError && installations.length === 0 && (
        <Card><CardBody><p>No widget installations exist for this business yet.</p></CardBody></Card>
      )}
      {!loadingError && installations.length > 0 && (
        <>
          <Card>
            <CardHeader title="Website installation" subtitle="Each installation can use its own chat template." />
            <CardBody>
              <SelectField id="widget-installation" label="Installation" value={installationId} onChange={(event) => setInstallationId(event.target.value)}>
                {installations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </SelectField>
              {selectedInstallation && <p className="widget-page__origins">Allowed websites: {selectedInstallation.allowedOrigins.join(', ')}</p>}
            </CardBody>
          </Card>

          <section className="widget-page__templates" aria-label="Choose a widget template">
            {TEMPLATES.map((option) => (
              <label key={option.id} className={`widget-template ${template === option.id ? 'widget-template--selected' : ''}`}>
                <span className="widget-template__heading">
                  <strong>{option.name}</strong>
                  <input type="radio" name="widget-template" value={option.id} checked={template === option.id} onChange={() => { setTemplate(option.id); setSaved(false); }} disabled={!isOwner || saving} />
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
          {saveError && <Alert tone="danger">{saveError}</Alert>}
          {saved && <Alert tone="success">Template saved. New visitor sessions use this template.</Alert>}
          {isOwner && <div className="widget-page__actions"><span>Changes apply to new visitor sessions.</span><Button onClick={() => void saveTemplate()} disabled={saving || template === selectedInstallation?.template}>{saving ? 'Saving…' : 'Save template'}</Button></div>}
        </>
      )}
    </main>
  );
}
