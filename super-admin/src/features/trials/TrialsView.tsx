import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../../components/ui/Alert.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { FilterToolbar } from '../../components/ui/FilterToolbar.tsx';
import { SearchInput, SelectField } from '../../components/ui/FormControls.tsx';
import { StatusBadge } from '../../components/ui/StatusBadge.tsx';
import {
  assignPlatformTrial,
  extendPlatformTrial,
  fetchPlatformBillingPlans,
  fetchPlatformTrials,
  fetchPlatformTrialSettings,
  updatePlatformTrialSettings,
} from '../../services/platform-api.ts';
import type { SubscriptionPlanRecord, TrialRecord, TrialSettings, TrialStatus } from '../../types/platform.ts';
import { computePaginationInfo, getNextOffset, getPreviousOffset, isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { TrialActionModal, type TrialActionPayload, type TrialActionState } from './TrialActionModal.tsx';
import { TrialHistoryDrawer } from './TrialHistoryDrawer.tsx';
import { TrialSettingsCard, type TrialSettingsChange } from './TrialSettingsCard.tsx';
import {
  canExtendTrial,
  describeTrialError,
  formatRemainingDays,
  TRIAL_SOURCE_LABELS,
  TRIAL_STATUS_LABELS,
  TRIAL_STATUS_TONES,
} from './trial-rules.ts';

const PAGE_LIMIT = 25;
const STATUS_OPTIONS: TrialStatus[] = ['active', 'expired', 'converted', 'ended', 'no_subscription'];

export function TrialsView() {
  const [banner, setBanner] = useState<string | null>(null);

  // Settings + plans
  const [settings, setSettings] = useState<TrialSettings | null>(null);
  const [activePlans, setActivePlans] = useState<SubscriptionPlanRecord[]>([]);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // List
  const [trials, setTrials] = useState<TrialRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TrialStatus | ''>('');
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Dialogs
  const [action, setAction] = useState<TrialActionState | null>(null);
  const [historyTrial, setHistoryTrial] = useState<TrialRecord | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);

  const settingsSeq = useRef(0);
  const listSeq = useRef(0);
  const listController = useRef<AbortController | null>(null);

  const loadSettings = useCallback(async () => {
    const seq = ++settingsSeq.current;
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      const [s, plans] = await Promise.all([
        fetchPlatformTrialSettings(),
        fetchPlatformBillingPlans({ isActive: true, limit: 100, offset: 0 }),
      ]);
      if (seq !== settingsSeq.current) return;
      setSettings(s.settings);
      setActivePlans(plans.plans);
    } catch (err) {
      if (seq !== settingsSeq.current) return;
      setSettingsError(describeTrialError(err, 'Failed to load trial settings.'));
    } finally {
      if (seq === settingsSeq.current) setSettingsLoading(false);
    }
  }, []);

  const loadTrials = useCallback(async () => {
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    const seq = ++listSeq.current;
    setListLoading(true);
    setListError(null);
    try {
      const res = await fetchPlatformTrials(
        { status: statusFilter, search: appliedSearch, limit: PAGE_LIMIT, offset },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== listSeq.current) return;
      setTrials(res.trials);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeq.current) return;
      setTrials([]);
      setListError(describeTrialError(err, 'Failed to load trials.'));
    } finally {
      if (!controller.signal.aborted && seq === listSeq.current) setListLoading(false);
    }
  }, [statusFilter, appliedSearch, offset]);

  useEffect(() => {
    void Promise.resolve().then(loadSettings);
  }, [loadSettings]);

  useEffect(() => {
    void Promise.resolve().then(loadTrials);
    return () => listController.current?.abort();
  }, [loadTrials]);

  async function handleSaveSettings(change: TrialSettingsChange) {
    try {
      const res = await updatePlatformTrialSettings(change);
      setSettings(res.settings);
      setBanner('Trial settings saved.');
    } catch (err) {
      throw new Error(describeTrialError(err, 'Failed to save trial settings.'), { cause: err });
    }
  }

  async function handleAction(payload: TrialActionPayload) {
    try {
      if (payload.kind === 'assign') {
        const res = await assignPlatformTrial({
          businessId: payload.businessId,
          planId: payload.planId,
          durationDays: payload.durationDays,
          billingInterval: payload.billingInterval,
          reason: payload.reason,
        });
        setBanner(`Trial assigned to ${res.trial.businessName} for ${res.trial.durationDays} days.`);
      } else {
        const res = await extendPlatformTrial(payload.subscriptionId, {
          extendDays: payload.extendDays,
          reason: payload.reason,
        });
        setBanner(`Trial for ${res.trial.businessName} extended by ${payload.extendDays} days.`);
        setHistoryRefresh((n) => n + 1);
      }
    } catch (err) {
      throw new Error(describeTrialError(err, 'The request failed.'), { cause: err });
    }
    setAction(null);
    void loadTrials();
  }

  const columns: DataTableColumn<TrialRecord>[] = [
    { key: 'business', header: 'Business', render: (t) => <strong>{t.businessName}</strong> },
    { key: 'plan', header: 'Plan', render: (t) => t.planName ?? '—' },
    { key: 'source', header: 'Source', render: (t) => TRIAL_SOURCE_LABELS[t.source] },
    { key: 'started', header: 'Started', render: (t) => formatDateTime(t.startedAt) },
    { key: 'ends', header: 'Expires', render: (t) => formatDateTime(t.endsAt) },
    { key: 'remaining', header: 'Remaining', render: (t) => formatRemainingDays(t) },
    {
      key: 'status',
      header: 'Status',
      render: (t) => <StatusBadge tone={TRIAL_STATUS_TONES[t.status]}>{TRIAL_STATUS_LABELS[t.status]}</StatusBadge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (t) => (
        <div className="sa-row-actions">
          <Button size="sm" disabled={t.subscriptionId === null} onClick={() => setHistoryTrial(t)}>
            History
          </Button>
          <Button size="sm" disabled={!canExtendTrial(t)} onClick={() => setAction({ kind: 'extend', trial: t })}>
            Extend
          </Button>
        </div>
      ),
    },
  ];

  const page = computePaginationInfo(offset, PAGE_LIMIT, total);
  const assignBlockedReason =
    activePlans.length === 0
      ? 'Create or activate a subscription plan first.'
      : settings && !settings.manualAssignmentEnabled
        ? 'Manual trial assignment is disabled in Platform Settings.'
        : null;

  return (
    <div className="sa-stack" style={{ display: 'grid', gap: 16 }}>
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Free Trials</h2>
        <p style={{ margin: 0, color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)' }}>
          Configure automatic trials, assign or extend trials manually, and review trial history.
        </p>
      </div>

      {banner && (
        <Alert tone="success">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <span>{banner}</span>
            <Button size="sm" variant="ghost" onClick={() => setBanner(null)} aria-label="Dismiss message">
              ✕
            </Button>
          </div>
        </Alert>
      )}

      <TrialSettingsCard
        settings={settings}
        activePlans={activePlans}
        loading={settingsLoading}
        loadError={settingsError}
        onRetry={() => void loadSettings()}
        onSave={handleSaveSettings}
      />

      <section className="sa-card" aria-label="Trials">
        <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Trials ({total})</h3>
          <Button
            variant="primary"
            disabled={assignBlockedReason !== null || settingsLoading}
            title={assignBlockedReason ?? undefined}
            onClick={() => setAction({ kind: 'assign' })}
          >
            Assign trial
          </Button>
        </div>
        {assignBlockedReason && !settingsLoading && (
          <Alert tone="info">{assignBlockedReason}</Alert>
        )}

        <FilterToolbar
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setOffset(0);
            setAppliedSearch(searchInput.trim());
          }}
          actions={<Button type="submit" variant="primary">Search</Button>}
        >
          <SearchInput
            id="trial-search"
            label="Search"
            placeholder="Search business name..."
            maxLength={120}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onClear={() => {
              setSearchInput('');
              setAppliedSearch('');
              setOffset(0);
            }}
          />
          <SelectField
            id="trial-status-filter"
            label="Status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as TrialStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {TRIAL_STATUS_LABELS[s]}
              </option>
            ))}
          </SelectField>
        </FilterToolbar>

        <div style={{ marginTop: 12 }}>
          <DataTable
            ariaLabel="Trials"
            columns={columns}
            rows={trials}
            rowKey={(t) => t.claimId}
            loading={listLoading}
            error={listError}
            onRetry={() => void loadTrials()}
            emptyTitle="No trials found"
            emptyDescription={
              appliedSearch || statusFilter
                ? 'No trials match the current filters.'
                : 'Trials appear here once a business receives one.'
            }
          />
        </div>

        {!listError && total > 0 && (
          <div className="sa-pagination" style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
              Page {page.currentPage} of {page.totalPages} ({total} total)
            </div>
            <div className="sa-row-actions">
              <Button disabled={!page.hasPrevious || listLoading} onClick={() => setOffset(getPreviousOffset(offset, PAGE_LIMIT))}>
                Previous
              </Button>
              <Button disabled={!page.hasNext || listLoading} onClick={() => setOffset(getNextOffset(offset, PAGE_LIMIT, total))}>
                Next
              </Button>
            </div>
          </div>
        )}
      </section>

      {action && (
        <TrialActionModal
          action={action}
          activePlans={activePlans}
          defaultDurationDays={settings?.durationDays ?? 14}
          onConfirm={handleAction}
          onCancel={() => setAction(null)}
        />
      )}

      <TrialHistoryDrawer trial={historyTrial} refreshKey={historyRefresh} onClose={() => setHistoryTrial(null)} />
    </div>
  );
}
