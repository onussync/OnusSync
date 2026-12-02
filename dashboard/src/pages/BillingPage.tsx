import { useState } from 'react';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Icon } from '../components/ui/Icons';
import { PageHeader } from '../components/ui/PageHeader';
import { Spinner } from '../components/ui/Spinner';
import { useAuth } from '../features/auth/useAuth';
import { useTenant } from '../features/businesses/useTenant';
import { BILLING_PREVIEW, canManageBilling, formatBillingAmount, formatBillingDate, formatBillingPrice, planPrice } from '../features/billing/preview';
import type { BillingInterval } from '../features/billing/types';
import { ROUTES } from '../config/routes';
import { Link } from 'react-router-dom';
import './BillingPage.css';

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'active' || status === 'succeeded' || status === 'paid') return 'success';
  if (status === 'trialing' || status === 'pending' || status === 'open' || status === 'past_due') return 'warning';
  if (status === 'failed' || status === 'suspended' || status === 'uncollectible') return 'danger';
  return 'neutral';
}

function PaymentHistory() {
  const payments = BILLING_PREVIEW.payments;
  return (
    <Card>
      <CardHeader title="Payment history" subtitle="Payments recorded for this business subscription." />
      {payments.length === 0 ? (
        <CardBody className="billing-empty"><Icon name="creditCard" size={24} /><strong>No payments yet</strong><span>Completed payment records will appear here.</span></CardBody>
      ) : (
        <div className="billing-table-wrap">
          <table className="billing-table">
            <thead><tr><th>Date</th><th>Method</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>{payments.map((payment) => (
              <tr key={payment.id}>
                <td>{formatBillingDate(payment.paidAt ?? payment.createdAt)}</td>
                <td>{payment.provider}</td>
                <td>{formatBillingAmount(payment.amountCents, payment.currency)}</td>
                <td><Badge tone={statusTone(payment.status)}>{payment.status}</Badge></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <CardBody className="billing-footnote">Payment records shown here are preview content.</CardBody>
    </Card>
  );
}

function InvoiceHistory() {
  const invoices = BILLING_PREVIEW.invoices;
  return (
    <Card>
      <CardHeader title="Invoices" subtitle="View issued invoices for this business subscription." />
      {invoices.length === 0 ? (
        <CardBody className="billing-empty"><Icon name="fileText" size={24} /><strong>No invoices yet</strong><span>Issued invoices will appear here.</span></CardBody>
      ) : (
        <div className="billing-table-wrap">
          <table className="billing-table">
            <thead><tr><th>Invoice</th><th>Issued</th><th>Amount</th><th>Status</th><th>Download</th></tr></thead>
            <tbody>{invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td>{invoice.invoiceNumber}</td>
                <td>{formatBillingDate(invoice.issuedAt)}</td>
                <td>{formatBillingAmount(invoice.amountCents, invoice.currency)}</td>
                <td><Badge tone={statusTone(invoice.status)}>{invoice.status}</Badge></td>
                <td><Button variant="secondary" size="sm" disabled={!invoice.downloadAvailable} aria-label={`Download invoice ${invoice.invoiceNumber}`} title="Invoice download endpoint is not available yet"><Icon name="fileText" size={14} />Unavailable</Button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <CardBody className="billing-footnote">Invoice download is a placeholder until the tenant invoice download endpoint is available.</CardBody>
    </Card>
  );
}

export function BillingPage() {
  const { status: authStatus } = useAuth();
  const { activeBusinessId, activeMembership, isLoadingBusinesses } = useTenant();
  const [interval, setInterval] = useState<BillingInterval>('monthly');
  const [selectedPlanId, setSelectedPlanId] = useState(BILLING_PREVIEW.subscription.planId);

  if (authStatus === 'loading' || (isLoadingBusinesses && !activeMembership)) {
    return <Card><CardBody className="billing-state"><Spinner label="Loading billing workspace" /><p>Loading your workspace…</p></CardBody></Card>;
  }

  if (!activeBusinessId || !activeMembership || activeMembership.businessId !== activeBusinessId) {
    return (
      <Card accent>
        <CardHeader title="Choose a business" subtitle="Billing is managed separately for each business workspace." />
        <CardBody className="billing-state"><Icon name="building" size={28} /><p>Select a business workspace to view its subscription.</p><Link to={ROUTES.businesses}>Open Business Profile</Link></CardBody>
      </Card>
    );
  }

  const preview = BILLING_PREVIEW;
  const subscription = preview.subscription;
  const currentPlan = preview.plans.find((plan) => plan.id === subscription.planId);
  const owner = canManageBilling(activeMembership.role);
  const usedPercent = Math.min(100, Math.round(preview.sharedUsage.aiRequestsUsed / preview.sharedUsage.aiRequestsLimit * 100));

  return (
    <div className="billing-page">
      <PageHeader
        eyebrow="Workspace billing"
        title="Billing & Subscription"
        subtitle={`Subscription, usage, payment history, and invoices for ${activeMembership.businessName}.`}
        actions={
          <Badge tone="info">
            <Icon name="building" size={13} />
            One subscription per business
          </Badge>
        }
      />

      <Alert tone="warning" title="Preview data · live billing is not connected">
        <p>Plans, payment history, and subscription details below are visual-development examples. Customer billing endpoints and payment checkout are not available yet; no changes or charges can be made.</p>
      </Alert>

      {!owner && <Alert tone="info" title="Read-only access">Only the business owner can manage this subscription. Your current role can review billing details but cannot change plans, pay, or cancel.</Alert>}

      <div className="billing-grid">
        <Card accent className="billing-current">
          <CardHeader title="Current subscription" subtitle={activeMembership.businessName} actions={<Badge tone={statusTone(subscription.status)}>{subscription.status.replace('_', ' ')}</Badge>} />
          <CardBody>
            <div className="billing-current__plan"><div><span className="billing-label">Current plan</span><h3>{subscription.planName}</h3></div><strong>{formatBillingPrice(subscription.unitPriceCents, subscription.currency, subscription.billingInterval)}</strong></div>
            <div className="billing-meta-grid">
              <div><span className="billing-label">Billing interval</span><strong>{subscription.billingInterval === 'yearly' ? 'Yearly' : 'Monthly'}</strong></div>
              <div><span className="billing-label">Current period</span><strong>{formatBillingDate(subscription.currentPeriodStart)} – {formatBillingDate(subscription.currentPeriodEnd)}</strong></div>
              <div><span className="billing-label">Renewal</span><strong>{subscription.renewalAt ? `Renews ${formatBillingDate(subscription.renewalAt)}` : 'No renewal scheduled'}</strong></div>
              <div><span className="billing-label">Management</span><strong>Manual billing</strong></div>
            </div>
            <div className="billing-renewal"><Icon name="clock" size={16} /><span>{subscription.cancelledAt ? `Cancellation scheduled · access through ${formatBillingDate(subscription.currentPeriodEnd)}` : `Renews on ${formatBillingDate(subscription.renewalAt)} unless cancelled`}</span></div>
            <div className="billing-current__actions">
              <Button disabled title="Checkout is unavailable until a payment provider and customer checkout endpoint are implemented"><Icon name="creditCard" size={15} />Pay now</Button>
              <Button variant="secondary" disabled title="Subscription management endpoint is not available yet">Cancel subscription</Button>
            </div>
          </CardBody>
        </Card>

        <Card className="billing-usage">
          <CardHeader title="Shared AI usage" subtitle="Website widget and Android app use the same allowance." />
          <CardBody>
            <div className="billing-usage__count"><strong>{preview.sharedUsage.aiRequestsUsed.toLocaleString()}</strong><span>of {preview.sharedUsage.aiRequestsLimit.toLocaleString()} AI requests</span></div>
            <div className="billing-progress" role="progressbar" aria-label="Shared AI request usage" aria-valuemin={0} aria-valuemax={preview.sharedUsage.aiRequestsLimit} aria-valuenow={preview.sharedUsage.aiRequestsUsed}><span style={{ width: `${usedPercent}%` }} /></div>
            <div className="billing-usage__sources">{preview.sharedUsage.sources.map((source) => <span key={source}><Icon name={source === 'Android app' ? 'smartphone' : 'message'} size={15} />{source}</span>)}</div>
            <p className="billing-muted">Usage resets with the subscription period. Counts shown are preview examples.</p>
          </CardBody>
        </Card>
      </div>

      <section className="billing-plans" aria-labelledby="billing-plans-heading">
        <div className="billing-section-heading"><div><h2 id="billing-plans-heading">Available plans</h2><p>Choose the billing interval and compare plans for this business.</p></div>
          <div className="billing-interval" role="group" aria-label="Billing interval">
            <button type="button" aria-pressed={interval === 'monthly'} onClick={() => setInterval('monthly')}>Monthly</button>
            <button type="button" aria-pressed={interval === 'yearly'} onClick={() => setInterval('yearly')}>Yearly <span>Save 2 months</span></button>
          </div>
        </div>
        <div className="billing-plan-grid">
          {preview.plans.filter((plan) => plan.isActive).map((plan) => {
            const current = plan.id === subscription.planId;
            const selected = plan.id === selectedPlanId;
            return (
              <Card key={plan.id} className={`billing-plan${selected ? ' billing-plan--selected' : ''}`}>
                <CardBody>
                  <div className="billing-plan__top"><h3>{plan.name}</h3>{current && <Badge tone="success">Current plan</Badge>}</div>
                  <p>{plan.description}</p>
                  <div className="billing-plan__price">{formatBillingPrice(planPrice(plan, interval), plan.currency, interval)}</div>
                  <ul><li>{plan.aiRequestLimit?.toLocaleString() ?? 'Unlimited'} shared AI requests</li><li>{plan.widgetLimit ?? 'Unlimited'} website widgets</li><li>{plan.staffLimit ?? 'Unlimited'} staff seats</li></ul>
                  <Button variant={selected ? 'secondary' : 'primary'} disabled={!owner || current} onClick={() => setSelectedPlanId(plan.id)}>
                    {current ? 'Current plan' : selected ? 'Selected' : planPrice(plan, interval) < planPrice(currentPlan ?? plan, interval) ? 'Select downgrade' : 'Select upgrade'}
                  </Button>
                </CardBody>
              </Card>
            );
          })}
        </div>
        <div className="billing-plan-confirm"><span>{selectedPlanId === subscription.planId ? 'Your current plan is selected.' : `Selected plan: ${preview.plans.find((plan) => plan.id === selectedPlanId)?.name ?? '—'}. This only stages your choice in this preview.`}<small>Plan changes are unavailable until a tenant subscription API is implemented.</small></span><Button disabled title="Plan change endpoint is not available yet">Confirm plan change</Button></div>
      </section>

      <div className="billing-grid billing-grid--history">
        <PaymentHistory />
        <InvoiceHistory />
      </div>
      <p className="billing-disclaimer"><Icon name="shield" size={15} />Super Admin manages plan definitions and platform-wide billing. Business owners manage subscriptions for their own business; staff access is read-only unless an authorized billing permission is introduced.</p>
    </div>
  );
}
