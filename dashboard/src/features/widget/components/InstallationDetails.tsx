import { useEffect, useRef, useState } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { TextareaField } from '../../../components/ui/TextareaField';
import { buildEmbedSnippet, MAX_QUICK_REPLIES, MAX_QUICK_REPLY_LENGTH, parseQuickRepliesInput, type WidgetEmbedConfig } from '../embed';
import type { WidgetInstallation } from '../types';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    window.clearTimeout(timer.current);
    try {
      // navigator.clipboard is only available in secure contexts (HTTPS or localhost).
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    timer.current = window.setTimeout(() => setState('idle'), 2500);
  }

  return (
    <span className="widget-details__copy">
      <Button variant="secondary" size="sm" onClick={() => void copy()} aria-label={label}>
        {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <span role="status" className="widget-details__copy-status">
        {state === 'copied' ? `${label}: copied.` : state === 'failed' ? 'Copy failed. Select the text and copy it manually.' : ''}
      </span>
    </span>
  );
}

interface InstallationDetailsProps {
  installation: WidgetInstallation;
  /** Assistant display name, or null when assistants could not be loaded. */
  assistantName: string | null;
  embedConfig: WidgetEmbedConfig;
}

const DEFAULT_ACCENT = '#0ea5e9';

export function InstallationDetails({ installation, assistantName, embedConfig }: InstallationDetailsProps) {
  // Look-and-feel options are written into the embed script only; nothing is saved on the server.
  const [accentColor, setAccentColor] = useState<string | null>(null);
  const [quickRepliesText, setQuickRepliesText] = useState('');
  const quickReplies = parseQuickRepliesInput(quickRepliesText);
  const { snippet, missing } = buildEmbedSnippet(installation.id, embedConfig, { accentColor, quickReplies });

  return (
    <div className="widget-details">
      <dl className="widget-details__grid">
        <div className="widget-details__item widget-details__item--wide">
          <dt>Installation ID</dt>
          <dd className="widget-details__id-row">
            <code data-testid="widget-installation-id">{installation.id}</code>
            <CopyButton value={installation.id} label="Copy installation ID" />
          </dd>
        </div>
        <div className="widget-details__item">
          <dt>Status</dt>
          <dd>
            <Badge tone={installation.status === 'active' ? 'success' : 'neutral'}>
              {installation.status === 'active' ? 'Active' : 'Disabled'}
            </Badge>
          </dd>
        </div>
        <div className="widget-details__item">
          <dt>Assistant</dt>
          <dd>{assistantName ?? <code>{installation.assistantId}</code>}</dd>
        </div>
        <div className="widget-details__item widget-details__item--wide">
          <dt>Allowed websites</dt>
          <dd>
            <ul className="widget-details__origins">
              {installation.allowedOrigins.map((origin) => <li key={origin}><code>{origin}</code></li>)}
            </ul>
          </dd>
        </div>
      </dl>

      <section className="widget-details__embed" aria-labelledby={`widget-embed-${installation.id}`}>
        <div className="widget-details__embed-heading">
          <div>
            <h3 id={`widget-embed-${installation.id}`}>Embed script</h3>
            <p>Add this tag to pages served from one of the allowed websites. Re-copy it after changing the brand color or quick replies.</p>
          </div>
          <CopyButton value={snippet} label="Copy embed script" />
        </div>
        <div className="widget-details__appearance">
          <div className="ui-field">
            <label htmlFor="widget-accent-color" className="ui-field__label">Brand color</label>
            <div className="widget-details__color-row">
              <input
                id="widget-accent-color"
                type="color"
                className="widget-details__color"
                value={accentColor ?? DEFAULT_ACCENT}
                onChange={(event) => setAccentColor(event.target.value.toLowerCase())}
              />
              <code>{accentColor ?? 'Template default'}</code>
              {accentColor && <Button variant="ghost" size="sm" onClick={() => setAccentColor(null)}>Reset</Button>}
            </div>
          </div>
          <TextareaField
            id="widget-quick-replies"
            label="Quick replies"
            rows={3}
            value={quickRepliesText}
            placeholder={'Track my order\nReturn policy'}
            hint={`One per line, up to ${MAX_QUICK_REPLIES} (${MAX_QUICK_REPLY_LENGTH} characters each). Shown as tap-to-ask buttons before the visitor types.${quickReplies.length ? ` Using ${quickReplies.length}.` : ''}`}
            onChange={(event) => setQuickRepliesText(event.target.value)}
          />
        </div>
        <pre className="widget-details__snippet"><code data-testid="widget-embed-snippet">{snippet}</code></pre>
        {missing.length > 0 && (
          <Alert tone="warning" title="Embed URLs are not configured">
            Replace the {missing.map((item) => (item === 'scriptUrl' ? '<widget-host>' : '<api-host>')).join(' and ')} placeholder
            {missing.length > 1 ? 's' : ''} before using this script. Deployment settings:{' '}
            {missing.map((item) => (item === 'scriptUrl' ? 'VITE_WIDGET_SCRIPT_URL' : 'VITE_WIDGET_API_BASE_URL')).join(', ')}.
          </Alert>
        )}
      </section>
    </div>
  );
}
