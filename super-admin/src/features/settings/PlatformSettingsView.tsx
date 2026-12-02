import { useEffect, useMemo, useState } from 'react';
import {
  fetchPlatformSettings,
  fetchPlatformSettingsCategory,
  fetchPlatformSettingsHistory,
  resetPlatformSettingsCategory,
  updatePlatformSettingsCategory,
} from '../../services/platform-api.ts';
import type {
  PlatformSettingCategoryId,
  PlatformSettingHistoryEntry,
  PlatformSettingItem,
  PlatformSettingsCategory,
  PlatformSettingsResponse,
} from '../../types/platform.ts';
import { formatDateTime } from '../../utils/validation.ts';
import './PlatformSettingsView.css';

const CATEGORY_ORDER: PlatformSettingCategoryId[] = [
  'general', 'branding', 'registration', 'tenant-defaults', 'ai-providers',
  'widget', 'email-notifications', 'security', 'api-integrations', 'billing',
];

function displayValue(value: string | number | boolean | null): string {
  if (value === null) return '—';
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
  return String(value);
}

function validateDraft(settings: PlatformSettingItem[], draft: Record<string, string | number | boolean>): string | null {
  for (const setting of settings) {
    if (!(setting.key in draft)) continue;
    const value = draft[setting.key];
    if (setting.key === 'platformDisplayName' && (typeof value !== 'string' || value.trim().length < 2 || value.trim().length > 80)) {
      return 'Platform display name must be 2–80 characters.';
    }
    if (setting.key === 'supportEmail' && (typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))) {
      return 'Enter a valid support email address.';
    }
    if (setting.key === 'supportWebsiteUrl' && typeof value === 'string' && value.trim()) {
      try {
        const parsed = new URL(value.trim());
        if (!['http:', 'https:'].includes(parsed.protocol)) return 'Support website must use http or https.';
      } catch {
        return 'Enter a valid support website URL.';
      }
    }
    if (setting.key === 'maintenanceMessage' && (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 500)) {
      return 'Maintenance announcement must be 1–500 characters.';
    }
    if ((setting.key === 'mobileUiDefaultPrimaryColor' || setting.key === 'mobileUiDefaultSecondaryColor') && (typeof value !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(value.trim()))) {
      return 'Brand colors must be 6-digit hex codes (e.g. #1A56DB).';
    }
    if (setting.key === 'mobileUiDefaultHeaderTitle' && (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 80)) {
      return 'Mobile UI default header title must be 1–80 characters.';
    }
  }
  return null;
}

function SettingEditor({
  setting,
  value,
  onChange,
}: {
  setting: PlatformSettingItem;
  value: string | number | boolean;
  onChange: (value: string | boolean) => void;
}) {
  if (!setting.editable) {
    return (
      <div className="platform-setting-row">
        <div>
          <strong>{setting.label}</strong>
          <p style={{ margin: '4px 0 0', color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)' }}>{setting.description}</p>
        </div>
        <div>
          <span className="sa-badge disabled">Read only</span>
          <div style={{ marginTop: 8 }}>{displayValue(setting.value)}</div>
          <p style={{ margin: '4px 0 0', color: 'var(--color-text-muted)', fontSize: 'var(--text-xs)' }}>{setting.readOnlyReason}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="platform-setting-row">
      <div>
        <label htmlFor={`setting-${setting.key}`} style={{ fontWeight: 600 }}>{setting.label}</label>
        <p style={{ margin: '4px 0 0', color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)' }}>{setting.description}</p>
        {setting.updatedAt && <p style={{ margin: '4px 0 0', color: 'var(--color-text-muted)', fontSize: 'var(--text-xs)' }}>Updated {formatDateTime(setting.updatedAt)}{setting.updatedBy ? ` by ${setting.updatedBy.displayName}` : ''}</p>}
      </div>
      {setting.valueType === 'boolean' ? (
        <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <input
            id={`setting-${setting.key}`}
            type="checkbox"
            checked={value === true}
            onChange={(event) => onChange(event.target.checked)}
          />
          {value === true ? 'Enabled' : 'Disabled'}
        </label>
      ) : setting.key === 'mobileUiDefaultMode' || setting.key === 'mobileUiDefaultTheme' || setting.key === 'mobileUiDefaultLanguage' ? (
        <select
          id={`setting-${setting.key}`}
          className="sa-input"
          value={String(value)}
          onChange={(event) => onChange(event.target.value)}
        >
          {(setting.key === 'mobileUiDefaultMode'
            ? ['prebuilt', 'customizable', 'headless']
            : setting.key === 'mobileUiDefaultTheme'
              ? ['light', 'dark']
              : ['en', 'ta']).map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      ) : (
        <input
          id={`setting-${setting.key}`}
          className="sa-input"
          type={setting.key === 'supportEmail' ? 'email' : setting.key === 'supportWebsiteUrl' ? 'url' : 'text'}
          value={String(value)}
          maxLength={setting.key === 'maintenanceMessage' ? 500 : 254}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
}

export function PlatformSettingsView() {
  const [overview, setOverview] = useState<PlatformSettingsResponse | null>(null);
  const [categoryId, setCategoryId] = useState<PlatformSettingCategoryId>('general');
  const [category, setCategory] = useState<PlatformSettingsCategory | null>(null);
  const [history, setHistory] = useState<PlatformSettingHistoryEntry[]>([]);
  const [draft, setDraft] = useState<Record<string, string | number | boolean>>({});
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isDirty = useMemo(() => Object.keys(draft).some((key) => category?.settings.find((item) => item.key === key)?.value !== draft[key]), [category, draft]);
  const validationError = category ? validateDraft(category.settings, draft) : null;

  async function loadOverview(signal?: AbortSignal) {
    setLoading(true);
    try {
      setOverview(await fetchPlatformSettings({ signal }));
      setError(null);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'Could not load platform settings.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => loadOverview(controller.signal));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetchPlatformSettingsCategory(categoryId, { signal: controller.signal }),
      fetchPlatformSettingsHistory(categoryId, { signal: controller.signal }),
    ]).then(([categoryResponse, historyResponse]) => {
      if (controller.signal.aborted) return;
      setCategory(categoryResponse.category);
      setHistory(historyResponse.history);
      setDraft({});
      setReason('');
      setError(null);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load this settings category.');
    });
    return () => controller.abort();
  }, [categoryId]);

  useEffect(() => {
    if (!isDirty) return undefined;
    const preventLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventLeave);
    return () => window.removeEventListener('beforeunload', preventLeave);
  }, [isDirty]);

  function selectCategory(next: PlatformSettingCategoryId) {
    if (next === categoryId) return;
    if (isDirty && !window.confirm('Discard unsaved platform setting changes?')) return;
    setError(null);
    setFeedback(null);
    setCategoryId(next);
  }

  async function saveChanges() {
    if (!category || !isDirty) return;
    if (validationError) {
      setError(validationError);
      return;
    }
    if (!reason.trim()) {
      setError('Enter a reason for the audited settings change.');
      return;
    }
    if (!window.confirm(`Save ${Object.keys(draft).length} change(s) to ${category.label}?`)) return;
    setSaving(true);
    setError(null);
    try {
      const result = await updatePlatformSettingsCategory(category.id, draft, reason.trim());
      setCategory(result.category);
      setDraft({});
      setReason('');
      setFeedback(`Saved ${result.changes.length} setting change(s).`);
      const historyResponse = await fetchPlatformSettingsHistory(category.id);
      setHistory(historyResponse.history);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save platform settings.');
    } finally {
      setSaving(false);
    }
  }

  async function resetCategory() {
    if (!category) return;
    if (!reason.trim()) {
      setError('Enter a reason before resetting category settings.');
      return;
    }
    if (!window.confirm(`Restore editable ${category.label} settings to their safe defaults? This is audited.`)) return;
    setSaving(true);
    setError(null);
    try {
      const result = await resetPlatformSettingsCategory(category.id, reason.trim());
      setCategory(result.category);
      setDraft({});
      setReason('');
      setFeedback(`Restored ${result.changes.length} setting(s) to defaults.`);
      setHistory((await fetchPlatformSettingsHistory(category.id)).history);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset platform settings.');
    } finally {
      setSaving(false);
    }
  }

  if (loading && !overview) return <div className="sa-card" role="status">Loading platform settings…</div>;
  if (!overview) return <div className="sa-card"><div className="sa-alert sa-alert--error" role="alert">{error ?? 'Platform settings are unavailable.'}</div><button className="sa-btn" type="button" onClick={() => void loadOverview()}>Retry</button></div>;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {error && <div className="sa-alert sa-alert--error" role="alert">{error}</div>}
      {feedback && <div className="sa-alert sa-alert--success" role="status">{feedback}</div>}

      <section className="sa-grid" aria-label="Settings overview">
        {[
          ['Settings categories', overview.overview.totalCategories],
          ['Configured settings', overview.overview.configuredSettings],
          ['Environment managed', overview.overview.environmentManagedSettings],
          ['Needs attention', overview.overview.requiringAttention],
        ].map(([label, value]) => <article className="sa-card" key={label}><div className="sa-stat-label">{label}</div><div className="sa-stat-value">{value}</div></article>)}
      </section>
      <p style={{ margin: 0, color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)' }}>
        Last updated: {overview.overview.lastUpdatedAt ? formatDateTime(overview.overview.lastUpdatedAt) : 'No saved changes'}
      </p>

      <div className="platform-settings-layout">
        <nav className="sa-card platform-settings-nav" aria-label="Platform settings categories">
          {CATEGORY_ORDER.map((id) => {
            const item = overview.categories.find((candidate) => candidate.id === id);
            if (!item) return null;
            return <button key={id} className={`sa-btn ${categoryId === id ? 'primary' : ''}`} type="button" aria-current={categoryId === id ? 'page' : undefined} onClick={() => selectCategory(id)} style={{ textAlign: 'left' }}>{item.label}</button>;
          })}
        </nav>

        <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          <section className="sa-card" aria-label={`${category?.label ?? 'Settings'} category details`}>
            {!category ? <p role="status">Loading category…</p> : <>
              <h2 style={{ marginTop: 0 }}>{category.label}</h2>
              <p style={{ color: 'var(--color-text-muted)' }}>{category.description}</p>
              {category.settings.map((setting) => (
                <SettingEditor
                  key={setting.key}
                  setting={setting}
                  value={draft[setting.key] ?? setting.value}
                  onChange={(value) => setDraft((previous) => ({ ...previous, [setting.key]: value }))}
                />
              ))}
              {category.settings.some((item) => item.editable) && <>
                <label htmlFor="settings-change-reason" style={{ display: 'block', marginTop: 16, fontWeight: 600 }}>Change reason (required for audit)</label>
                <textarea id="settings-change-reason" className="sa-textarea" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                  <button className="sa-btn primary" type="button" disabled={!isDirty || saving || Boolean(validationError)} onClick={() => void saveChanges()}>{saving ? 'Saving…' : 'Save changes'}</button>
                  <button className="sa-btn danger" type="button" disabled={saving} onClick={() => void resetCategory()}>Reset category</button>
                </div>
              </>}
            </>}
          </section>

          <section className="sa-card" aria-label="Settings change history">
            <h2 style={{ marginTop: 0 }}>Change history</h2>
            {history.length === 0 ? <p>No setting changes recorded for this category.</p> : <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-sm)' }}>
                <thead><tr><th align="left">Setting</th><th align="left">Change</th><th align="left">Changed by</th><th align="left">When</th><th align="left">Reason</th></tr></thead>
                <tbody>{history.map((entry) => <tr key={entry.id}>
                  <td style={{ padding: '10px 6px', borderTop: '1px solid var(--color-border)' }}>{entry.settingKey}</td>
                  <td style={{ padding: '10px 6px', borderTop: '1px solid var(--color-border)' }}>{displayValue(entry.previousValue)} → {displayValue(entry.newValue)}</td>
                  <td style={{ padding: '10px 6px', borderTop: '1px solid var(--color-border)' }}>{entry.changedBy.displayName}</td>
                  <td style={{ padding: '10px 6px', borderTop: '1px solid var(--color-border)' }}>{formatDateTime(entry.createdAt)}</td>
                  <td style={{ padding: '10px 6px', borderTop: '1px solid var(--color-border)' }}>{entry.reason}</td>
                </tr>)}</tbody>
              </table>
            </div>}
          </section>
        </div>
      </div>
    </div>
  );
}
