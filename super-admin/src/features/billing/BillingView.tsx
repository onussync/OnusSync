import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  activatePlatformBillingPlan,
  cancelPlatformSubscription,
  changePlatformSubscriptionPlan,
  createPlatformBillingPlan,
  createPlatformBillingSubscription,
  deactivatePlatformBillingPlan,
  extendPlatformSubscription,
  fetchPlatformBillingInvoices,
  fetchPlatformBillingOverview,
  fetchPlatformBillingPayments,
  fetchPlatformBillingPlans,
  fetchPlatformBillingSubscriptions,
  fetchPlatformTenants,
  reactivatePlatformSubscription,
  suspendPlatformSubscription,
  updatePlatformBillingPlan,
} from '../../services/platform-api.ts';
import type {
  BillingInvoiceRecord,
  BillingInvoiceStatus,
  BillingPaymentRecord,
  BillingPaymentStatus,
  PlatformBillingOverviewResponse,
  PlatformTenantSummary,
  SubscriptionPlanRecord,
  SubscriptionStatus,
  TenantSubscriptionRecord,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { formatCurrencyCents, formatDateTime } from '../../utils/validation.ts';
import {
  BillingActionModal,
  type BillingActionModalPayload,
  type BillingActionModalState,
} from './BillingActionModal.tsx';
import { BillingPlanModal, type PlanFormPayload } from './BillingPlanModal.tsx';

type BillingTab = 'overview' | 'plans' | 'subscriptions' | 'payments' | 'invoices';
const PAGE_LIMIT = 25;

interface BillingViewProps {
  onViewAuditLogs: (targetId: string) => void;
}

export function BillingView({ onViewAuditLogs }: BillingViewProps) {
  const [activeTab, setActiveTab] = useState<BillingTab>('overview');
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);

  // Overview
  const [overview, setOverview] = useState<PlatformBillingOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Plans
  const [plans, setPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [plansTotal, setPlansTotal] = useState(0);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [planModal, setPlanModal] = useState<{ open: boolean; plan: SubscriptionPlanRecord | null }>({
    open: false,
    plan: null,
  });

  // Subscriptions
  const [subscriptions, setSubscriptions] = useState<TenantSubscriptionRecord[]>([]);
  const [subsTotal, setSubsTotal] = useState(0);
  const [subsOffset, setSubsOffset] = useState(0);
  const [subSearchInput, setSubSearchInput] = useState('');
  const [appliedSubSearch, setAppliedSubSearch] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState<SubscriptionStatus | ''>('');
  const [subPlanFilter, setSubPlanFilter] = useState('');
  const [subFromFilter, setSubFromFilter] = useState('');
  const [subToFilter, setSubToFilter] = useState('');
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsError, setSubsError] = useState<string | null>(null);
  const [selectedSubscription, setSelectedSubscription] =
    useState<TenantSubscriptionRecord | null>(null);

  // Payments
  const [payments, setPayments] = useState<BillingPaymentRecord[]>([]);
  const [paymentsTotal, setPaymentsTotal] = useState(0);
  const [paymentsOffset, setPaymentsOffset] = useState(0);
  const [paymentBusinessFilter, setPaymentBusinessFilter] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<BillingPaymentStatus | ''>('');
  const [paymentFromFilter, setPaymentFromFilter] = useState('');
  const [paymentToFilter, setPaymentToFilter] = useState('');
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);
  const [selectedPayment, setSelectedPayment] = useState<BillingPaymentRecord | null>(null);

  // Invoices
  const [invoices, setInvoices] = useState<BillingInvoiceRecord[]>([]);
  const [invoicesTotal, setInvoicesTotal] = useState(0);
  const [invoicesOffset, setInvoicesOffset] = useState(0);
  const [invoiceBusinessFilter, setInvoiceBusinessFilter] = useState('');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<BillingInvoiceStatus | ''>('');
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<BillingInvoiceRecord | null>(null);

  // Shared modal state
  const [actionModal, setActionModal] = useState<BillingActionModalState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const loadOverviewAndPlans = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;

    setOverviewLoading(true);
    setOverviewError(null);
    setPlansLoading(true);
    setPlansError(null);
    try {
      const [ov, pl] = await Promise.all([
        fetchPlatformBillingOverview({ signal: controller.signal }),
        fetchPlatformBillingPlans({ limit: 100, offset: 0 }, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setOverview(ov);
      setPlans(pl.plans);
      setPlansTotal(pl.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== seqRef.current) return;
      const msg =
        err instanceof ApiClientError ? `${err.message} (${err.code})` : 'Failed to load billing overview.';
      setOverviewError(msg);
      setPlansError(msg);
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setOverviewLoading(false);
        setPlansLoading(false);
      }
    }
  }, []);

  const loadSubscriptions = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;

    setSubsLoading(true);
    setSubsError(null);
    try {
      const res = await fetchPlatformBillingSubscriptions(
        {
          status: subStatusFilter,
          ...(subPlanFilter ? { planId: subPlanFilter } : {}),
          ...(appliedSubSearch ? { search: appliedSubSearch } : {}),
          ...(subFromFilter ? { from: subFromFilter } : {}),
          ...(subToFilter ? { to: subToFilter } : {}),
          limit: PAGE_LIMIT,
          offset: subsOffset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setSubscriptions(res.subscriptions);
      setSubsTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== seqRef.current) return;
      setSubsError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load subscriptions.',
      );
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setSubsLoading(false);
      }
    }
  }, [subStatusFilter, subPlanFilter, appliedSubSearch, subFromFilter, subToFilter, subsOffset]);

  const loadPayments = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;

    setPaymentsLoading(true);
    setPaymentsError(null);
    try {
      const res = await fetchPlatformBillingPayments(
        {
          ...(paymentBusinessFilter ? { businessId: paymentBusinessFilter } : {}),
          status: paymentStatusFilter,
          ...(paymentFromFilter ? { from: paymentFromFilter } : {}),
          ...(paymentToFilter ? { to: paymentToFilter } : {}),
          limit: PAGE_LIMIT,
          offset: paymentsOffset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setPayments(res.payments);
      setPaymentsTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== seqRef.current) return;
      setPaymentsError(
        err instanceof ApiClientError ? `${err.message} (${err.code})` : 'Failed to load payments.',
      );
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setPaymentsLoading(false);
      }
    }
  }, [paymentBusinessFilter, paymentStatusFilter, paymentFromFilter, paymentToFilter, paymentsOffset]);

  const loadInvoices = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;

    setInvoicesLoading(true);
    setInvoicesError(null);
    try {
      const res = await fetchPlatformBillingInvoices(
        {
          ...(invoiceBusinessFilter ? { businessId: invoiceBusinessFilter } : {}),
          status: invoiceStatusFilter,
          limit: PAGE_LIMIT,
          offset: invoicesOffset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setInvoices(res.invoices);
      setInvoicesTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== seqRef.current) return;
      setInvoicesError(
        err instanceof ApiClientError ? `${err.message} (${err.code})` : 'Failed to load invoices.',
      );
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setInvoicesLoading(false);
      }
    }
  }, [invoiceBusinessFilter, invoiceStatusFilter, invoicesOffset]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlatformTenants({ limit: 100, offset: 0 }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setTenants(res.tenants);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => {
      if (activeTab === 'overview' || activeTab === 'plans') {
        void loadOverviewAndPlans();
      } else if (activeTab === 'subscriptions') {
        void loadSubscriptions();
      } else if (activeTab === 'payments') {
        void loadPayments();
      } else {
        void loadInvoices();
      }
    });
    return () => controllerRef.current?.abort();
  }, [activeTab, loadOverviewAndPlans, loadSubscriptions, loadPayments, loadInvoices]);

  async function handleSavePlan(payload: PlanFormPayload) {
    if (submitting) return;
    setSubmitting(true);
    setModalError(null);
    try {
      const res = planModal.plan
        ? await updatePlatformBillingPlan(planModal.plan.id, payload)
        : await createPlatformBillingPlan(payload);
      setActionBanner(
        `${planModal.plan ? 'Updated' : 'Created'} plan "${res.plan.name}". Audit ID: ${res.auditLogId}`,
      );
      setPlanModal({ open: false, plan: null });
      await loadOverviewAndPlans();
    } catch (err) {
      setModalError(
        err instanceof ApiClientError ? `${err.message} (${err.code})` : 'Failed to save plan.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmAction(payload: BillingActionModalPayload) {
    if (submitting) return;
    setSubmitting(true);
    setModalError(null);
    try {
      let message = '';
      if (payload.kind === 'assign-subscription') {
        const res = await createPlatformBillingSubscription(payload);
        message = `Assigned ${res.subscription.planName} to ${res.subscription.businessName}. Audit ID: ${res.auditLogId}`;
        setSelectedSubscription(res.subscription);
      } else if (payload.kind === 'change-plan') {
        const res = await changePlatformSubscriptionPlan(payload.subscriptionId, {
          planId: payload.planId,
          billingInterval: payload.billingInterval,
          reason: payload.reason,
        });
        message = `Changed plan to ${res.subscription.planName}. Audit ID: ${res.auditLogId}`;
        setSelectedSubscription(res.subscription);
      } else if (payload.kind === 'extend-subscription') {
        const res = await extendPlatformSubscription(payload.subscriptionId, {
          extendDays: payload.extendDays,
          reason: payload.reason,
        });
        message = `Extended subscription by ${payload.extendDays} day(s). Audit ID: ${res.auditLogId}`;
        setSelectedSubscription(res.subscription);
      } else if (payload.kind === 'cancel-subscription') {
        const res = await cancelPlatformSubscription(payload.subscriptionId, payload.reason);
        message = `Cancelled subscription for ${res.subscription.businessName}. Audit ID: ${res.auditLogId}`;
        setSelectedSubscription(res.subscription);
      } else if (payload.kind === 'reactivate-subscription') {
        const res = await reactivatePlatformSubscription(payload.subscriptionId, payload.reason);
        message = `Reactivated subscription for ${res.subscription.businessName}. Audit ID: ${res.auditLogId}`;
        setSelectedSubscription(res.subscription);
      } else if (payload.kind === 'suspend-subscription') {
        const res = await suspendPlatformSubscription(payload.subscriptionId, payload.reason);
        message = `Suspended subscription for ${res.subscription.businessName}. Audit ID: ${res.auditLogId}`;
        setSelectedSubscription(res.subscription);
      } else if (payload.kind === 'activate-plan') {
        const res = await activatePlatformBillingPlan(payload.planId, payload.reason);
        message = `Activated plan "${res.plan.name}". Audit ID: ${res.auditLogId}`;
      } else {
        const res = await deactivatePlatformBillingPlan(payload.planId, payload.reason);
        message = `Deactivated plan "${res.plan.name}". Audit ID: ${res.auditLogId}`;
      }

      setActionBanner(message);
      setActionModal(null);
      setModalError(null);
      if (activeTab === 'subscriptions') {
        await loadSubscriptions();
      } else {
        await loadOverviewAndPlans();
      }
    } catch (err) {
      setModalError(
        err instanceof ApiClientError ? `${err.message} (${err.code})` : 'Billing action failed.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const activePlans = plans.filter((p) => p.isActive);
  const subsPage = computePaginationInfo(subsOffset, PAGE_LIMIT, subsTotal);
  const payPage = computePaginationInfo(paymentsOffset, PAGE_LIMIT, paymentsTotal);
  const invPage = computePaginationInfo(invoicesOffset, PAGE_LIMIT, invoicesTotal);

  return (
    <div className="sa-stack">
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Billing &amp; Subscriptions</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          Manage subscription plans, manual tenant subscriptions, payment history, and invoices.
        </p>
      </div>

      <div className="sa-alert info" role="status">
        <strong>Payment Gateway Not Configured:</strong> No payment gateway is integrated.
        Subscription assignments and lifecycle changes are manual administrative records; MRR/ARR
        and automated invoice generation are pending gateway integration.
      </div>

      {actionBanner && (
        <div className="sa-alert info" role="status">
          {actionBanner}
        </div>
      )}

      <div className="sa-row-actions" role="tablist" aria-label="Billing sections">
        {(
          [
            ['overview', 'Overview'],
            ['plans', 'Subscription Plans'],
            ['subscriptions', 'Tenant Subscriptions'],
            ['payments', 'Payment History'],
            ['invoices', 'Invoices'],
          ] as Array<[BillingTab, string]>
        ).map(([tabId, label]) => (
          <button
            key={tabId}
            type="button"
            role="tab"
            aria-selected={activeTab === tabId}
            className={`sa-btn ${activeTab === tabId ? 'primary' : ''}`}
            onClick={() => setActiveTab(tabId)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'overview' && (
        <div className="sa-card">
          {overviewError && (
            <div className="sa-alert error" role="alert">
              <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
                <span>{overviewError}</span>
                <button type="button" className="sa-btn" onClick={() => void loadOverviewAndPlans()}>
                  Retry
                </button>
              </div>
            </div>
          )}
          {overviewLoading && !overview ? (
            <div className="sa-empty">Loading billing overview...</div>
          ) : (
            overview && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 12,
                }}
              >
                <div className="sa-card" style={{ padding: 14 }}>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Subscribed Tenants
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 700 }}>
                    {overview.subscriptions.subscribedTenants}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                    Active: {overview.subscriptions.active} &middot; Trial:{' '}
                    {overview.subscriptions.trialing}
                  </div>
                </div>
                <div className="sa-card" style={{ padding: 14 }}>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Past-Due / Suspended / Cancelled
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 700 }}>
                    {overview.subscriptions.pastDue} / {overview.subscriptions.suspended} /{' '}
                    {overview.subscriptions.cancelled}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                    Total records: {overview.subscriptions.total}
                  </div>
                </div>
                <div className="sa-card" style={{ padding: 14 }}>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>MRR / ARR</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>Unavailable</div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                    Gateway integration required
                  </div>
                </div>
                <div className="sa-card" style={{ padding: 14 }}>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Payments (Succeeded / Failed)
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 700 }}>
                    {overview.payments.succeeded} / {overview.payments.failed}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                    Pending: {overview.payments.pending} &middot; Open invoices:{' '}
                    {overview.invoices.open}
                  </div>
                </div>
              </div>
            )
          )}
        </div>
      )}

      {activeTab === 'plans' && (
        <div className="sa-card">
          <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Subscription Plans ({plansTotal})</h3>
            <button
              type="button"
              className="sa-btn primary"
              onClick={() => {
                setModalError(null);
                setPlanModal({ open: true, plan: null });
              }}
            >
              Create Plan
            </button>
          </div>
          {plansError && (
            <div className="sa-alert error" role="alert">
              {plansError}
            </div>
          )}
          {plansLoading ? (
            <div className="sa-empty">Loading plans...</div>
          ) : plans.length === 0 ? (
            <div className="sa-empty">No subscription plans created yet.</div>
          ) : (
            <div className="sa-table-wrap">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Plan</th>
                    <th>Pricing</th>
                    <th>Limits (AI / Widgets / Staff)</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map((plan) => (
                    <tr key={plan.id}>
                      <td>
                        <strong>{plan.name}</strong>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {plan.description ?? '—'}
                        </div>
                      </td>
                      <td>
                        <div>
                          {formatCurrencyCents(plan.monthlyPriceCents, plan.currency)} / mo
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                          {formatCurrencyCents(plan.yearlyPriceCents, plan.currency)} / yr
                        </div>
                      </td>
                      <td>
                        {plan.aiRequestLimit ?? '∞'} reqs &middot; {plan.widgetLimit ?? '∞'} widgets
                        &middot; {plan.staffLimit ?? '∞'} staff
                      </td>
                      <td>
                        <span className={`sa-badge ${plan.isActive ? 'active' : 'suspended'}`}>
                          {plan.isActive ? 'active' : 'inactive'}
                        </span>
                      </td>
                      <td>
                        <div className="sa-row-actions">
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => {
                              setModalError(null);
                              setPlanModal({ open: true, plan });
                            }}
                          >
                            Edit
                          </button>
                          {plan.isActive ? (
                            <button
                              type="button"
                              className="sa-btn danger"
                              onClick={() => {
                                setModalError(null);
                                setActionModal({ kind: 'deactivate-plan', plan });
                              }}
                            >
                              Deactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="sa-btn primary"
                              onClick={() => {
                                setModalError(null);
                                setActionModal({ kind: 'activate-plan', plan });
                              }}
                            >
                              Activate
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === 'subscriptions' && (
        <>
          <div className="sa-card">
            <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>Tenant Subscriptions ({subsTotal})</h3>
              <button
                type="button"
                className="sa-btn primary"
                disabled={activePlans.length === 0 || tenants.length === 0}
                onClick={() => {
                  setModalError(null);
                  setActionModal({ kind: 'assign-subscription' });
                }}
              >
                Assign Subscription
              </button>
            </div>

            <form
              className="sa-toolbar"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                setSubsOffset(0);
                setAppliedSubSearch(subSearchInput.trim());
              }}
              style={{ flexWrap: 'wrap' }}
            >
              <input
                className="sa-input"
                style={{ minWidth: 200, flex: '1 1 200px' }}
                type="search"
                aria-label="Search subscriptions"
                placeholder="Search tenant or plan..."
                value={subSearchInput}
                onChange={(e) => setSubSearchInput(e.target.value)}
              />
              <select
                className="sa-select"
                style={{ width: 150 }}
                aria-label="Filter by subscription status"
                value={subStatusFilter}
                onChange={(e) => {
                  setSubStatusFilter(e.target.value as SubscriptionStatus | '');
                  setSubsOffset(0);
                }}
              >
                <option value="">All statuses</option>
                <option value="trialing">trialing</option>
                <option value="active">active</option>
                <option value="past_due">past_due</option>
                <option value="suspended">suspended</option>
                <option value="cancelled">cancelled</option>
                <option value="expired">expired</option>
              </select>
              <select
                className="sa-select"
                style={{ width: 160 }}
                aria-label="Filter by plan"
                value={subPlanFilter}
                onChange={(e) => {
                  setSubPlanFilter(e.target.value);
                  setSubsOffset(0);
                }}
              >
                <option value="">All plans</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                className="sa-input"
                type="date"
                aria-label="Subscription from date"
                value={subFromFilter}
                onChange={(e) => {
                  setSubFromFilter(e.target.value);
                  setSubsOffset(0);
                }}
              />
              <input
                className="sa-input"
                type="date"
                aria-label="Subscription to date"
                value={subToFilter}
                onChange={(e) => {
                  setSubToFilter(e.target.value);
                  setSubsOffset(0);
                }}
              />
              <button type="submit" className="sa-btn primary">
                Search
              </button>
            </form>

            {subsError && (
              <div className="sa-alert error" role="alert" style={{ marginTop: 12 }}>
                {subsError}
              </div>
            )}

            {subsLoading ? (
              <div className="sa-empty">Loading subscriptions...</div>
            ) : subscriptions.length === 0 ? (
              <div className="sa-empty">No tenant subscriptions matched the current filters.</div>
            ) : (
              <>
                <div className="sa-table-wrap" style={{ marginTop: 12 }}>
                  <table className="sa-table">
                    <thead>
                      <tr>
                        <th>Business</th>
                        <th>Plan &amp; Price</th>
                        <th>Status</th>
                        <th>Period End / Renewal</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subscriptions.map((sub) => (
                        <tr key={sub.id}>
                          <td>
                            <strong>{sub.businessName}</strong>
                            <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                              Mode: {sub.managementMode}
                            </div>
                          </td>
                          <td>
                            <div>{sub.planName}</div>
                            <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                              {formatCurrencyCents(sub.unitPriceCents, sub.currency)} (
                              {sub.billingInterval})
                            </div>
                          </td>
                          <td>
                            <span
                              className={`sa-badge ${
                                sub.status === 'active' || sub.status === 'trialing'
                                  ? 'active'
                                  : 'suspended'
                              }`}
                            >
                              {sub.status}
                            </span>
                          </td>
                          <td>{formatDateTime(sub.currentPeriodEnd)}</td>
                          <td>
                            <button
                              type="button"
                              className="sa-btn"
                              onClick={() => setSelectedSubscription(sub)}
                            >
                              Inspect
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="sa-pagination" style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Page {subsPage.currentPage} of {subsPage.totalPages} ({subsTotal} total)
                  </div>
                  <div className="sa-row-actions">
                    <button
                      type="button"
                      className="sa-btn"
                      disabled={!subsPage.hasPrevious}
                      onClick={() => setSubsOffset(getPreviousOffset(subsOffset, PAGE_LIMIT))}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="sa-btn"
                      disabled={!subsPage.hasNext}
                      onClick={() => setSubsOffset(getNextOffset(subsOffset, PAGE_LIMIT, subsTotal))}
                    >
                      Next
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {selectedSubscription && (
            <section className="sa-card" aria-label="Subscription details">
              <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16 }}>
                    Subscription: {selectedSubscription.businessName}
                  </h3>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Plan: <strong>{selectedSubscription.planName}</strong> &middot; Status:{' '}
                    <strong>{selectedSubscription.status}</strong> &middot; Mode:{' '}
                    {selectedSubscription.managementMode}
                  </div>
                </div>
                <button
                  type="button"
                  className="sa-btn"
                  onClick={() => setSelectedSubscription(null)}
                >
                  Close
                </button>
              </div>

              <div style={{ fontSize: 12, marginBottom: 12, color: 'var(--color-text-muted)' }}>
                Started: {formatDateTime(selectedSubscription.startedAt)} &middot; Period:{' '}
                {formatDateTime(selectedSubscription.currentPeriodStart)} &rarr;{' '}
                {formatDateTime(selectedSubscription.currentPeriodEnd)} &middot; Renewal:{' '}
                {formatDateTime(selectedSubscription.renewalAt)}
              </div>

              <div className="sa-row-actions" style={{ flexWrap: 'wrap' }}>
                {selectedSubscription.status !== 'cancelled' &&
                  selectedSubscription.status !== 'expired' && (
                    <>
                      <button
                        type="button"
                        className="sa-btn primary"
                        disabled={activePlans.length === 0}
                        onClick={() => {
                          setModalError(null);
                          setActionModal({
                            kind: 'change-plan',
                            subscription: selectedSubscription,
                          });
                        }}
                      >
                        Change Plan
                      </button>
                      <button
                        type="button"
                        className="sa-btn"
                        onClick={() => {
                          setModalError(null);
                          setActionModal({
                            kind: 'extend-subscription',
                            subscription: selectedSubscription,
                          });
                        }}
                      >
                        Extend Period
                      </button>
                      {selectedSubscription.status !== 'suspended' && (
                        <button
                          type="button"
                          className="sa-btn danger"
                          onClick={() => {
                            setModalError(null);
                            setActionModal({
                              kind: 'suspend-subscription',
                              subscription: selectedSubscription,
                            });
                          }}
                        >
                          Suspend
                        </button>
                      )}
                      <button
                        type="button"
                        className="sa-btn danger"
                        onClick={() => {
                          setModalError(null);
                          setActionModal({
                            kind: 'cancel-subscription',
                            subscription: selectedSubscription,
                          });
                        }}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                {selectedSubscription.status !== 'active' && (
                  <button
                    type="button"
                    className="sa-btn primary"
                    onClick={() => {
                      setModalError(null);
                      setActionModal({
                        kind: 'reactivate-subscription',
                        subscription: selectedSubscription,
                      });
                    }}
                  >
                    Reactivate
                  </button>
                )}
                <button
                  type="button"
                  className="sa-btn"
                  onClick={() => onViewAuditLogs(selectedSubscription.id)}
                >
                  View Audit Logs
                </button>
              </div>
            </section>
          )}
        </>
      )}

      {activeTab === 'payments' && (
        <div className="sa-card">
          <div className="sa-toolbar" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
            <select
              className="sa-select"
              style={{ width: 190 }}
              aria-label="Filter payments by business"
              value={paymentBusinessFilter}
              onChange={(e) => {
                setPaymentBusinessFilter(e.target.value);
                setPaymentsOffset(0);
              }}
            >
              <option value="">All businesses</option>
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              className="sa-select"
              style={{ width: 160 }}
              aria-label="Filter payments by status"
              value={paymentStatusFilter}
              onChange={(e) => {
                setPaymentStatusFilter(e.target.value as BillingPaymentStatus | '');
                setPaymentsOffset(0);
              }}
            >
              <option value="">All payment statuses</option>
              <option value="succeeded">succeeded</option>
              <option value="pending">pending</option>
              <option value="failed">failed</option>
              <option value="refunded">refunded</option>
            </select>
            <input
              className="sa-input"
              type="date"
              aria-label="Payment from date"
              value={paymentFromFilter}
              onChange={(e) => {
                setPaymentFromFilter(e.target.value);
                setPaymentsOffset(0);
              }}
            />
            <input
              className="sa-input"
              type="date"
              aria-label="Payment to date"
              value={paymentToFilter}
              onChange={(e) => {
                setPaymentToFilter(e.target.value);
                setPaymentsOffset(0);
              }}
            />
          </div>

          {paymentsError && (
            <div className="sa-alert error" role="alert">
              {paymentsError}
            </div>
          )}
          {paymentsLoading ? (
            <div className="sa-empty">Loading payment history...</div>
          ) : payments.length === 0 ? (
            <div className="sa-empty">
              No payment records exist yet. Configure a payment gateway to record live transactions.
            </div>
          ) : (
            <>
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Business</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Provider / Ref</th>
                      <th>Date</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td>{p.businessName}</td>
                        <td>{formatCurrencyCents(p.amountCents, p.currency)}</td>
                        <td>
                          <span className={`sa-badge ${p.status === 'succeeded' ? 'active' : 'suspended'}`}>
                            {p.status}
                          </span>
                        </td>
                        <td>
                          {p.provider} {p.providerTransactionRef ? `(${p.providerTransactionRef})` : ''}
                        </td>
                        <td>{formatDateTime(p.paidAt ?? p.createdAt)}</td>
                        <td>
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => setSelectedPayment(p)}
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="sa-pagination" style={{ marginTop: 12 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  Page {payPage.currentPage} of {payPage.totalPages} ({paymentsTotal} total)
                </div>
                <div className="sa-row-actions">
                  <button
                    type="button"
                    className="sa-btn"
                    disabled={!payPage.hasPrevious}
                    onClick={() => setPaymentsOffset(getPreviousOffset(paymentsOffset, PAGE_LIMIT))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="sa-btn"
                    disabled={!payPage.hasNext}
                    onClick={() =>
                      setPaymentsOffset(getNextOffset(paymentsOffset, PAGE_LIMIT, paymentsTotal))
                    }
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}

          {selectedPayment && (
            <div className="sa-card" style={{ marginTop: 14, padding: 14 }}>
              <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
                <strong>Payment {selectedPayment.id}</strong>
                <button type="button" className="sa-btn" onClick={() => setSelectedPayment(null)}>
                  Close
                </button>
              </div>
              <div style={{ fontSize: 12, marginTop: 8 }}>
                Business: {selectedPayment.businessName} &middot; Amount:{' '}
                {formatCurrencyCents(selectedPayment.amountCents, selectedPayment.currency)} &middot;
                Status: {selectedPayment.status} &middot; Failure:{' '}
                {selectedPayment.failureReason ?? '—'}
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'invoices' && (
        <div className="sa-card">
          <div className="sa-toolbar" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
            <select
              className="sa-select"
              style={{ width: 190 }}
              aria-label="Filter invoices by business"
              value={invoiceBusinessFilter}
              onChange={(e) => {
                setInvoiceBusinessFilter(e.target.value);
                setInvoicesOffset(0);
              }}
            >
              <option value="">All businesses</option>
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              className="sa-select"
              style={{ width: 160 }}
              aria-label="Filter invoices by status"
              value={invoiceStatusFilter}
              onChange={(e) => {
                setInvoiceStatusFilter(e.target.value as BillingInvoiceStatus | '');
                setInvoicesOffset(0);
              }}
            >
              <option value="">All invoice statuses</option>
              <option value="draft">draft</option>
              <option value="open">open</option>
              <option value="paid">paid</option>
              <option value="void">void</option>
              <option value="uncollectible">uncollectible</option>
            </select>
          </div>

          {invoicesError && (
            <div className="sa-alert error" role="alert">
              {invoicesError}
            </div>
          )}
          {invoicesLoading ? (
            <div className="sa-empty">Loading invoices...</div>
          ) : invoices.length === 0 ? (
            <div className="sa-empty">
              No invoices recorded. Automated invoice generation is pending payment gateway
              integration.
            </div>
          ) : (
            <>
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Invoice #</th>
                      <th>Business</th>
                      <th>Amount / Tax</th>
                      <th>Status</th>
                      <th>Issued</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td className="sa-mono">{inv.invoiceNumber}</td>
                        <td>{inv.businessName}</td>
                        <td>
                          {formatCurrencyCents(inv.amountCents, inv.currency)} (tax{' '}
                          {formatCurrencyCents(inv.taxCents, inv.currency)})
                        </td>
                        <td>
                          <span className={`sa-badge ${inv.status === 'paid' ? 'active' : ''}`}>
                            {inv.status}
                          </span>
                        </td>
                        <td>{formatDateTime(inv.issuedAt)}</td>
                        <td>
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => setSelectedInvoice(inv)}
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="sa-pagination" style={{ marginTop: 12 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  Page {invPage.currentPage} of {invPage.totalPages} ({invoicesTotal} total)
                </div>
                <div className="sa-row-actions">
                  <button
                    type="button"
                    className="sa-btn"
                    disabled={!invPage.hasPrevious}
                    onClick={() => setInvoicesOffset(getPreviousOffset(invoicesOffset, PAGE_LIMIT))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="sa-btn"
                    disabled={!invPage.hasNext}
                    onClick={() =>
                      setInvoicesOffset(getNextOffset(invoicesOffset, PAGE_LIMIT, invoicesTotal))
                    }
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}

          {selectedInvoice && (
            <div className="sa-card" style={{ marginTop: 14, padding: 14 }}>
              <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
                <strong>Invoice {selectedInvoice.invoiceNumber}</strong>
                <button type="button" className="sa-btn" onClick={() => setSelectedInvoice(null)}>
                  Close
                </button>
              </div>
              <div style={{ fontSize: 12, marginTop: 8 }}>
                Business: {selectedInvoice.businessName} &middot; Status: {selectedInvoice.status}{' '}
                &middot; Due: {formatDateTime(selectedInvoice.dueAt)} &middot; File:{' '}
                {selectedInvoice.downloadAvailable ? 'Available' : 'Not generated'}
              </div>
            </div>
          )}
        </div>
      )}

      {planModal.open && (
        <BillingPlanModal
          existingPlan={planModal.plan}
          submitting={submitting}
          apiError={modalError}
          onCancel={() => {
            if (!submitting) {
              setPlanModal({ open: false, plan: null });
              setModalError(null);
            }
          }}
          onConfirm={handleSavePlan}
        />
      )}

      {actionModal && (
        <BillingActionModal
          modal={actionModal}
          tenants={tenants}
          activePlans={activePlans}
          submitting={submitting}
          apiError={modalError}
          onCancel={() => {
            if (!submitting) {
              setActionModal(null);
              setModalError(null);
            }
          }}
          onConfirm={handleConfirmAction}
        />
      )}
    </div>
  );
}

