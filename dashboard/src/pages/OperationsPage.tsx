import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { CheckboxField } from '../components/ui/CheckboxField';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { FormField } from '../components/ui/FormField';
import { SelectField } from '../components/ui/SelectField';
import { Spinner } from '../components/ui/Spinner';
import { TextareaField } from '../components/ui/TextareaField';
import { ROUTES } from '../config/routes';
import { ApprovalsApi } from '../features/approvals/api';
import type { ApprovalRequest } from '../features/approvals/types';
import { useTenant } from '../features/businesses/useTenant';
import { OperationsApi } from '../features/operations/api';
import {
  BOOKING_STATUSES,
  LEAD_STATUSES,
  type AppointmentResource,
  type AppointmentSlot,
  type BookingRequest,
  type BookingRequestStatus,
  type LeadRecord,
  type LeadStatus,
} from '../features/operations/types';
import {
  validateBookingDraft,
  validateLeadDraft,
  validateResourceDraft,
  validateSlotDraft,
} from '../features/operations/validation';
import './OperationsPage.css';

type TabKey = 'leads' | 'slots' | 'bookings';

function bookingTone(status: BookingRequest['status']) {
  if (status === 'pending_approval') return 'warning';
  if (status === 'confirmed') return 'success';
  if (status === 'cancelled' || status === 'denied' || status === 'expired') return 'danger';
  return 'neutral';
}

export function OperationsPage() {
  const { activeMembership } = useTenant();
  const [tab, setTab] = useState<TabKey>('leads');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [leadFilter, setLeadFilter] = useState<LeadStatus | 'all'>('all');
  const [resources, setResources] = useState<AppointmentResource[]>([]);
  const [slots, setSlots] = useState<AppointmentSlot[]>([]);
  const [bookings, setBookings] = useState<BookingRequest[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [bookingFilter, setBookingFilter] = useState<BookingRequestStatus | 'all'>('all');
  const [cancelTarget, setCancelTarget] = useState<BookingRequest | null>(null);

  // Lead form (consent defaults to false)
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [leadNotes, setLeadNotes] = useState('');
  const [leadConsent, setLeadConsent] = useState(false);
  const [leadConsentText, setLeadConsentText] = useState('Customer explicitly consented to follow-up.');

  // Resource & slot forms (owner only)
  const [resName, setResName] = useState('');
  const [resServiceType, setResServiceType] = useState('');
  const [slotResourceId, setSlotResourceId] = useState('');
  const [slotStart, setSlotStart] = useState('');
  const [slotEnd, setSlotEnd] = useState('');
  const [slotCapacity, setSlotCapacity] = useState('1');

  // Pending booking form (consent defaults to false)
  const [bookSlotId, setBookSlotId] = useState('');
  const [bookName, setBookName] = useState('');
  const [bookEmail, setBookEmail] = useState('');
  const [bookPhone, setBookPhone] = useState('');
  const [bookNotes, setBookNotes] = useState('');
  const [bookConsent, setBookConsent] = useState(false);

  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!activeMembership) return;
    const ctrl = new AbortController();
    const membership = activeMembership;
    async function load() {
      try {
        const api = new OperationsApi(membership, ctrl.signal);
        const approvalsApi = new ApprovalsApi(membership, ctrl.signal);
        const [l, r, s, b, a] = await Promise.all([
          api.listLeads(leadFilter === 'all' ? undefined : leadFilter),
          api.listResources(),
          api.listSlots(),
          api.listBookings(),
          approvalsApi.listApprovals({ limit: 100 }),
        ]);
        if (ctrl.signal.aborted) return;
        setLeads(l);
        setResources(r);
        setSlots(s);
        setBookings(b);
        setApprovals(a.approvals);
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : 'Failed to load operations.');
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => ctrl.abort();
  }, [activeMembership, leadFilter, revision]);

  if (!activeMembership) {
    return (
      <Alert tone="info" title="No active workspace">
        Select a business workspace to manage leads and appointment slots.
      </Alert>
    );
  }

  const isOwner = activeMembership.role === 'owner';
  const availableSlots = slots.filter((s) => s.status === 'available');

  async function runAction(fn: (api: OperationsApi) => Promise<void>) {
    if (!activeMembership || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const ctrl = new AbortController();
    try {
      const api = new OperationsApi(activeMembership, ctrl.signal);
      await fn(api);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Operation failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ops-page">
      <div className="ops-tabs" role="tablist" aria-label="Operations sections">
        <Button variant={tab === 'leads' ? 'primary' : 'secondary'} onClick={() => setTab('leads')}>
          Leads ({leads.length})
        </Button>
        <Button variant={tab === 'slots' ? 'primary' : 'secondary'} onClick={() => setTab('slots')}>
          Resources &amp; Slots ({slots.length})
        </Button>
        <Button variant={tab === 'bookings' ? 'primary' : 'secondary'} onClick={() => setTab('bookings')}>
          Pending Bookings ({bookings.filter((b) => b.status === 'pending_approval').length})
        </Button>
      </div>

      {error && <Alert tone="danger" title="Operations error">{error}</Alert>}
      {notice && <Alert tone="success" title="Updated">{notice}</Alert>}
      {loading && <Spinner label="Loading workspace operations" />}

      {!loading && tab === 'leads' && (
        <div className="ops-grid">
          <Card>
            <CardHeader title="Capture Consented Lead" subtitle="Explicit customer consent is required." />
            <CardBody>
              <form
                className="ops-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const issue = validateLeadDraft({
                    contactName,
                    contactEmail,
                    contactPhone,
                    consentGranted: leadConsent,
                    consentText: leadConsentText,
                  });
                  if (issue) { setError(issue); return; }
                  void runAction(async (api) => {
                    await api.createLead(
                      {
                        contactName: contactName.trim(),
                        ...(contactEmail.trim() ? { contactEmail: contactEmail.trim() } : {}),
                        ...(contactPhone.trim() ? { contactPhone: contactPhone.trim() } : {}),
                        ...(leadNotes.trim() ? { notes: leadNotes.trim() } : {}),
                        consentGranted: true,
                        consentText: leadConsentText.trim(),
                      },
                      `ui-lead-${crypto.randomUUID()}`,
                    );
                    setContactName(''); setContactEmail(''); setContactPhone(''); setLeadNotes('');
                    setLeadConsent(false);
                    setNotice('Consented lead captured.');
                  });
                }}
              >
                <FormField id="lead-name" label="Contact name" value={contactName} onChange={(e) => setContactName(e.target.value)} required />
                <FormField id="lead-email" label="Email" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
                <FormField id="lead-phone" label="Phone" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
                <TextareaField id="lead-notes" label="Notes" rows={2} value={leadNotes} onChange={(e) => setLeadNotes(e.target.value)} />
                <FormField id="lead-consent-text" label="Consent statement" value={leadConsentText} onChange={(e) => setLeadConsentText(e.target.value)} required />
                <CheckboxField
                  id="lead-consent"
                  label="Customer explicitly consented to lead follow-up"
                  checked={leadConsent}
                  onChange={(e) => setLeadConsent(e.target.checked)}
                />
                <Button type="submit" loading={busy} disabled={!leadConsent}>Capture Lead</Button>
              </form>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Lead Directory"
              subtitle="Tenant-scoped captured leads"
              actions={
                <SelectField id="lead-filter" label="Status" value={leadFilter} onChange={(e) => setLeadFilter(e.target.value as LeadStatus | 'all')}>
                  <option value="all">All</option>
                  {LEAD_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </SelectField>
              }
            />
            <CardBody>
              {leads.length === 0 ? <p className="ops-empty">No leads recorded yet.</p> : (
                <ul className="ops-list">
                  {leads.map((lead) => (
                    <li key={lead.id} className="ops-item">
                      <div>
                        <strong>{lead.contactName}</strong> <Badge tone="neutral">{lead.source}</Badge>{' '}
                        <Badge tone={lead.status === 'qualified' ? 'success' : 'neutral'}>{lead.status}</Badge>
                        <div className="ops-meta">{[lead.contactEmail, lead.contactPhone].filter(Boolean).join(' · ')}</div>
                      </div>
                      <SelectField
                        id={`lead-status-${lead.id}`}
                        label="Lead status"
                        value={lead.status}
                        disabled={busy}
                        onChange={(e) =>
                          void runAction(async (api) => {
                            await api.updateLead(lead.id, { status: e.target.value as LeadStatus });
                            setNotice('Lead status updated.');
                          })
                        }
                      >
                        {LEAD_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </SelectField>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      {!loading && tab === 'slots' && (
        <div className="ops-grid">
          {isOwner && (
            <Card>
              <CardHeader title="Create Resource & Fixed Slot" subtitle="Owner-only configuration" />
              <CardBody>
                <form
                  className="ops-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const issue = validateResourceDraft({ name: resName, serviceType: resServiceType });
                    if (issue) { setError(issue); return; }
                    void runAction(async (api) => {
                      await api.createResource({ name: resName.trim(), serviceType: resServiceType.trim() });
                      setResName(''); setResServiceType('');
                      setNotice('Appointment resource created.');
                    });
                  }}
                >
                  <FormField id="res-name" label="Resource name" value={resName} onChange={(e) => setResName(e.target.value)} placeholder="e.g. Concierge Desk" />
                  <FormField id="res-type" label="Service type" value={resServiceType} onChange={(e) => setResServiceType(e.target.value)} placeholder="e.g. Tour" />
                  <Button type="submit" loading={busy}>Create Resource</Button>
                </form>

                <hr className="ops-divider" />

                <form
                  className="ops-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cap = Number(slotCapacity);
                    const issue = validateSlotDraft({ resourceId: slotResourceId, startsAt: slotStart, endsAt: slotEnd, capacity: cap });
                    if (issue) { setError(issue); return; }
                    void runAction(async (api) => {
                      await api.createSlot({
                        resourceId: slotResourceId,
                        startsAt: new Date(slotStart).toISOString(),
                        endsAt: new Date(slotEnd).toISOString(),
                        capacity: cap,
                      });
                      setSlotStart(''); setSlotEnd('');
                      setNotice('Fixed appointment slot created.');
                    });
                  }}
                >
                  <SelectField id="slot-resource" label="Resource" value={slotResourceId} onChange={(e) => setSlotResourceId(e.target.value)}>
                    <option value="">Select resource</option>
                    {resources.filter((r) => r.status === 'active').map((r) => (
                      <option key={r.id} value={r.id}>{r.name} ({r.serviceType})</option>
                    ))}
                  </SelectField>
                  <FormField id="slot-start" label="Starts at" type="datetime-local" value={slotStart} onChange={(e) => setSlotStart(e.target.value)} />
                  <FormField id="slot-end" label="Ends at" type="datetime-local" value={slotEnd} onChange={(e) => setSlotEnd(e.target.value)} />
                  <FormField id="slot-cap" label="Capacity" type="number" min={1} max={100} value={slotCapacity} onChange={(e) => setSlotCapacity(e.target.value)} />
                  <Button type="submit" loading={busy}>Create Fixed Slot</Button>
                </form>
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="Resources & Fixed Slots" subtitle={`${resources.length} resources · ${slots.length} slots`} />
            <CardBody>
              {slots.length === 0 ? <p className="ops-empty">No fixed slots configured yet.</p> : (
                <ul className="ops-list">
                  {slots.map((slot) => {
                    const res = resources.find((r) => r.id === slot.resourceId);
                    const confirmedCount = slot.confirmedCount ?? 0;
                    const remaining = Math.max(0, slot.capacity - confirmedCount);
                    return (
                      <li key={slot.id} className="ops-item">
                        <div>
                          <strong>{res?.name ?? slot.resourceId}</strong>{' '}
                          <Badge tone={slot.status === 'available' ? 'success' : 'neutral'}>{slot.status}</Badge>
                          <div className="ops-meta">
                            {new Date(slot.startsAt).toLocaleString()} – {new Date(slot.endsAt).toLocaleTimeString()} · Capacity {slot.capacity} · Confirmed {confirmedCount} · Remaining {remaining}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      {!loading && tab === 'bookings' && (
        <div className="ops-grid">
          <Card>
            <CardHeader
              title="Request Pending Booking"
              subtitle="Creates a pending_approval request. Staff must approve in Approvals before a slot is confirmed."
            />
            <CardBody>
              <form
                className="ops-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const issue = validateBookingDraft({
                    slotId: bookSlotId,
                    customerName: bookName,
                    customerEmail: bookEmail,
                    customerPhone: bookPhone,
                    consentGranted: bookConsent,
                  });
                  if (issue) { setError(issue); return; }
                  void runAction(async (api) => {
                    await api.createBookingRequest(
                      {
                        slotId: bookSlotId,
                        customerName: bookName.trim(),
                        ...(bookEmail.trim() ? { customerEmail: bookEmail.trim() } : {}),
                        ...(bookPhone.trim() ? { customerPhone: bookPhone.trim() } : {}),
                        ...(bookNotes.trim() ? { notes: bookNotes.trim() } : {}),
                        consentGranted: true,
                      },
                      `ui-book-${crypto.randomUUID()}`,
                    );
                    setBookName(''); setBookEmail(''); setBookPhone(''); setBookNotes('');
                    setBookConsent(false);
                    setNotice('Pending booking request created. Review and confirm it in Approvals.');
                  });
                }}
              >
                <SelectField id="book-slot" label="Available slot" value={bookSlotId} onChange={(e) => setBookSlotId(e.target.value)}>
                  <option value="">Select available slot</option>
                  {availableSlots.map((s) => {
                    const res = resources.find((r) => r.id === s.resourceId);
                    return (
                      <option key={s.id} value={s.id}>
                        {res?.name ?? 'Resource'} · {new Date(s.startsAt).toLocaleString()}
                      </option>
                    );
                  })}
                </SelectField>
                <FormField id="book-name" label="Customer name" value={bookName} onChange={(e) => setBookName(e.target.value)} required />
                <FormField id="book-email" label="Email" type="email" value={bookEmail} onChange={(e) => setBookEmail(e.target.value)} />
                <FormField id="book-phone" label="Phone" value={bookPhone} onChange={(e) => setBookPhone(e.target.value)} />
                <TextareaField id="book-notes" label="Notes" rows={2} value={bookNotes} onChange={(e) => setBookNotes(e.target.value)} />
                <label className="ops-checkbox">
                  <input type="checkbox" checked={bookConsent} onChange={(e) => setBookConsent(e.target.checked)} />
                  <span>Customer explicitly consented to submit a pending booking request</span>
                </label>
                <Button type="submit" loading={busy} disabled={!bookConsent}>Submit Pending Request</Button>
              </form>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Booking Requests"
              subtitle="Pending, confirmed, denied, expired, and cancelled bookings"
              actions={<Link to={ROUTES.approvals}>Review Approvals</Link>}
            />
            <CardBody>
              <SelectField
                id="booking-status-filter"
                label="Filter bookings by status"
                value={bookingFilter}
                onChange={(e) => setBookingFilter(e.target.value as BookingRequestStatus | 'all')}
              >
                <option value="all">All bookings</option>
                {BOOKING_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st.replaceAll('_', ' ')}
                  </option>
                ))}
              </SelectField>
              {bookings.filter((b) => bookingFilter === 'all' || b.status === bookingFilter).length === 0 ? (
                <p className="ops-empty">No booking requests match this filter.</p>
              ) : (
                <ul className="ops-list">
                  {bookings
                    .filter((b) => bookingFilter === 'all' || b.status === bookingFilter)
                    .map((b) => {
                      const slot = slots.find((s) => s.id === b.slotId);
                      const linkedApproval = approvals.find((a) => a.targetResourceId === b.id);
                      const remaining = slot ? Math.max(0, slot.capacity - (slot.confirmedCount ?? 0)) : null;
                      return (
                        <li key={b.id} className="ops-item">
                          <div>
                            <strong>{b.customerName}</strong>{' '}
                            <Badge tone={bookingTone(b.status)}>{b.status.replaceAll('_', ' ')}</Badge>
                            <div className="ops-meta">
                              {[b.customerEmail, b.customerPhone].filter(Boolean).join(' · ')}
                              {slot ? ` · ${new Date(slot.startsAt).toLocaleString()} (${remaining} remaining)` : ''}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                            {linkedApproval && (
                              <Link to={`${ROUTES.approvals}?approval=${encodeURIComponent(linkedApproval.id)}`}>
                                Approval
                              </Link>
                            )}
                            {(b.status === 'pending_approval' || b.status === 'confirmed') && (
                              <Button variant="secondary" disabled={busy} onClick={() => setCancelTarget(b)}>
                                Cancel
                              </Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title={cancelTarget?.status === 'confirmed' ? 'Cancel confirmed booking?' : 'Cancel pending booking request?'}
        description={
          cancelTarget?.status === 'confirmed'
            ? 'This cancels the confirmed booking and releases its reserved slot capacity.'
            : 'This cancels the pending_approval request and any linked pending approval.'
        }
        confirmLabel="Cancel booking"
        loading={busy}
        onCancel={() => setCancelTarget(null)}
        onConfirm={() => {
          const target = cancelTarget;
          setCancelTarget(null);
          if (!target) return;
          void runAction(async (api) => {
            await api.cancelBooking(target.id);
            setNotice(
              target.status === 'confirmed'
                ? 'Confirmed booking cancelled and slot capacity released.'
                : 'Pending booking request cancelled.',
            );
          });
        }}
      />
    </div>
  );
}
