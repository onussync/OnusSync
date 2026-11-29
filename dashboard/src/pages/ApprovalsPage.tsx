import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { SelectField } from '../components/ui/SelectField';
import { Spinner } from '../components/ui/Spinner';
import { TextareaField } from '../components/ui/TextareaField';
import { ROUTES } from '../config/routes';
import { ApprovalsApi, formatApprovalError } from '../features/approvals/api';
import {
  APPROVAL_STATUSES,
  type ApprovalAuditEvent,
  type ApprovalRequest,
  type ApprovalStatus,
} from '../features/approvals/types';
import { useTenant } from '../features/businesses/useTenant';
import { listBusinessLocations } from '../features/locations/api';
import type { BusinessLocation } from '../features/locations/types';
import { OperationsApi } from '../features/operations/api';
import type { AppointmentResource, AppointmentSlot, BookingRequest } from '../features/operations/types';
import './ApprovalsPage.css';

function approvalTone(status: ApprovalStatus) {
  if (status === 'pending') return 'warning';
  if (status === 'approved') return 'success';
  if (status === 'rejected' || status === 'expired' || status === 'cancelled') return 'danger';
  return 'neutral';
}

function resumeTone(status: ApprovalRequest['resumeStatus']) {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'pending') return 'warning';
  return 'neutral';
}

function isPastExpiry(expiresAt: string): boolean {
  const ms = Date.parse(expiresAt);
  return Number.isFinite(ms) && ms <= Date.now();
}

export function ApprovalsPage() {
  const { activeMembership, activeBusinessId, isLoadingBusinesses } = useTenant();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get('approval');

  const [statusFilter, setStatusFilter] = useState<ApprovalStatus | 'all'>('all');
  const [locationFilter, setLocationFilter] = useState<string>('all');

  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const approveKeyRef = useRef<{ approvalId: string; key: string } | null>(null);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [locations, setLocations] = useState<BusinessLocation[]>([]);
  const [bookings, setBookings] = useState<BookingRequest[]>([]);
  const [slots, setSlots] = useState<AppointmentSlot[]>([]);
  const [resources, setResources] = useState<AppointmentResource[]>([]);

  const [detail, setDetail] = useState<{
    approval: ApprovalRequest;
    auditEvents: ApprovalAuditEvent[];
  } | null>(null);

  const [dialogMode, setDialogMode] = useState<'approve' | 'reject' | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!activeMembership) return;
    const ctrl = new AbortController();
    const membership = activeMembership;

    async function load() {
      setLoading(true);
      try {
        const approvalsApi = new ApprovalsApi(membership, ctrl.signal);
        const opsApi = new OperationsApi(membership, ctrl.signal);
        const [listRes, locRes, bookingList, slotList, resList] = await Promise.all([
          approvalsApi.listApprovals({
            status: statusFilter === 'all' ? undefined : statusFilter,
            locationId: locationFilter === 'all' ? undefined : locationFilter,
            limit: 50,
            offset: 0,
          }),
          listBusinessLocations(membership.businessId, false, ctrl.signal),
          opsApi.listBookings(),
          opsApi.listSlots(),
          opsApi.listResources(),
        ]);
        if (ctrl.signal.aborted) return;
        if (locRes.businessId !== membership.businessId) {
          throw new Error('Location response belongs to another workspace.');
        }
        setApprovals(listRes.approvals);
        setTotal(listRes.total);
        setLocations(locRes.locations);
        setBookings(bookingList);
        setSlots(slotList);
        setResources(resList);
        setError('');
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setError(formatApprovalError(err));
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void load();
    return () => ctrl.abort();
  }, [activeMembership, statusFilter, locationFilter, revision]);

  useEffect(() => {
    if (!activeMembership || !selectedId) {
      return;
    }
    const ctrl = new AbortController();
    const membership = activeMembership;
    const targetId = selectedId;

    async function loadDetail() {
      setDetailLoading(true);
      try {
        const api = new ApprovalsApi(membership, ctrl.signal);
        const res = await api.getApprovalDetail(targetId);
        if (!ctrl.signal.aborted) {
          setDetail(res);
        }
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setDetail(null);
          setError(formatApprovalError(err));
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setDetailLoading(false);
        }
      }
    }

    void loadDetail();
    return () => ctrl.abort();
  }, [activeMembership, selectedId, revision]);

  if (isLoadingBusinesses) return <Spinner label="Loading workspace" />;
  if (!activeMembership || activeMembership.businessId !== activeBusinessId) {
    return <Alert tone="info">Select a business workspace to review approval requests.</Alert>;
  }

  const membership = activeMembership;

  function selectApproval(id: string) {
    setNotice('');
    setError('');
    setSearchParams({ approval: id });
  }

  function refresh() {
    setError('');
    setRevision((n) => n + 1);
  }

  async function runAction(fn: (api: ApprovalsApi) => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const ctrl = new AbortController();
    try {
      const api = new ApprovalsApi(membership, ctrl.signal);
      await fn(api);
      setRevision((n) => n + 1);
    } catch (err) {
      setError(formatApprovalError(err));
      setRevision((n) => n + 1);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function handleConfirmDecision() {
    if (!detail || !dialogMode) return;
    const approvalId = detail.approval.id;
    const reason = decisionReason.trim() || undefined;

    await runAction(async (api) => {
      if (dialogMode === 'approve') {
        const existingKey =
          approveKeyRef.current?.approvalId === approvalId
            ? approveKeyRef.current.key
            : crypto.randomUUID();
        approveKeyRef.current = { approvalId, key: existingKey };
        const res = await api.approveBooking(approvalId, reason, existingKey);
        approveKeyRef.current = null;
        setNotice(
          res.resumeSucceeded
            ? `Booking ${res.bookingId} confirmed and AI workflow resumed.`
            : `Booking ${res.bookingId} confirmed, but AI workflow resume failed. You can retry resume below.`,
        );
      } else {
        const res = await api.rejectBooking(approvalId, reason);
        setNotice(
          res.resumeSucceeded
            ? `Booking ${res.bookingId} rejected and AI workflow resumed.`
            : `Booking ${res.bookingId} rejected, but AI workflow resume failed. You can retry resume below.`,
        );
      }
      setDialogMode(null);
      setDecisionReason('');
    });
  }

  const bookingMap = new Map(bookings.map((b) => [b.id, b]));
  const slotMap = new Map(slots.map((s) => [s.id, s]));
  const resourceMap = new Map(resources.map((r) => [r.id, r]));
  const locationMap = new Map(locations.map((l) => [l.id, l]));

  const currentDetail = selectedId && detail?.approval.id === selectedId ? detail : null;
  const currentApproval = currentDetail?.approval ?? null;
  const currentBooking = currentApproval ? bookingMap.get(currentApproval.targetResourceId) : undefined;
  const currentSlot = currentBooking ? slotMap.get(currentBooking.slotId) : undefined;
  const currentResource = currentBooking ? resourceMap.get(currentBooking.resourceId) : undefined;
  const currentLocation = currentApproval?.locationId ? locationMap.get(currentApproval.locationId) : undefined;

  const isExpiredOnClient = currentApproval
    ? currentApproval.status === 'expired' ||
      (currentApproval.status === 'pending' && isPastExpiry(currentApproval.expiresAt))
    : false;
  const canDecide = Boolean(currentApproval && currentApproval.status === 'pending' && !isExpiredOnClient);
  const canRetryResume = Boolean(
    currentApproval &&
      (currentApproval.status === 'approved' || currentApproval.status === 'rejected') &&
      currentApproval.threadId &&
      currentApproval.workflowRunId &&
      currentApproval.interruptId &&
      currentApproval.conversationId &&
      currentApproval.resumeStatus !== 'completed',
  );

  return (
    <div className="approvals-page">
      <Card>
        <CardHeader
          title="Booking Approvals"
          subtitle={`Review AI-proposed appointment bookings and suspended LangGraph workflows (${total} total).`}
          actions={
            <Button variant="secondary" disabled={busy || loading} onClick={refresh}>
              Refresh
            </Button>
          }
        />
        <CardBody className="approvals-filters">
          <SelectField
            id="approval-status-filter"
            label="Approval status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ApprovalStatus | 'all')}
          >
            <option value="all">All statuses</option>
            {APPROVAL_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </SelectField>
          <SelectField
            id="approval-location-filter"
            label="Location"
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
          >
            <option value="all">All locations</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.name}
              </option>
            ))}
          </SelectField>
        </CardBody>
      </Card>

      {error && (
        <Alert tone="danger" title="Approval action error">
          {error}
        </Alert>
      )}
      {notice && (
        <Alert tone="success" title="Approval updated">
          {notice}
        </Alert>
      )}

      {loading ? (
        <Spinner label="Loading approvals" />
      ) : (
        <div className="approvals-workspace">
          <Card>
            <CardHeader title="Approval Queue" subtitle={`${approvals.length} shown`} />
            <CardBody className="approvals-list">
              {approvals.length === 0 ? (
                <p>No approval requests match the current filters.</p>
              ) : (
                approvals.map((item) => {
                  const booking = bookingMap.get(item.targetResourceId);
                  const slot = booking ? slotMap.get(booking.slotId) : undefined;
                  const expired = item.status === 'expired' || (item.status === 'pending' && isPastExpiry(item.expiresAt));
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="approval-list-item"
                      aria-pressed={selectedId === item.id}
                      onClick={() => selectApproval(item.id)}
                    >
                      <div className="approval-list-row">
                        <strong>{booking?.customerName ?? `Booking ${item.targetResourceId.slice(0, 8)}`}</strong>
                        <Badge tone={expired ? 'danger' : approvalTone(item.status)}>
                          {expired && item.status === 'pending' ? 'expired' : item.status}
                        </Badge>
                      </div>
                      <span className="approval-meta-line">
                        {slot ? new Date(slot.startsAt).toLocaleString() : 'Slot details pending'}
                      </span>
                      <div className="approval-list-row">
                        <span className="approval-meta-line">
                          Expires {new Date(item.expiresAt).toLocaleString()}
                        </span>
                        <Badge tone={resumeTone(item.resumeStatus)}>resume: {item.resumeStatus}</Badge>
                      </div>
                    </button>
                  );
                })
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Approval Details"
              subtitle={currentApproval ? `Request ${currentApproval.id}` : 'Select an approval request'}
            />
            <CardBody className="approval-detail-grid">
              {!selectedId ? (
                <p>Select an approval from the queue to inspect booking details, consent, and audit history.</p>
              ) : detailLoading ? (
                <Spinner label="Loading approval details" />
              ) : !currentApproval ? (
                <p>Approval details unavailable.</p>
              ) : (
                <>
                  {isExpiredOnClient && (
                    <Alert tone="warning" title="Approval expired">
                      This approval request has passed its expiration time and can no longer be confirmed.
                    </Alert>
                  )}

                  <dl className="approval-kv-grid">
                    <div>
                      <dt>Status</dt>
                      <dd>
                        <Badge tone={approvalTone(currentApproval.status)}>{currentApproval.status}</Badge>
                      </dd>
                    </div>
                    <div>
                      <dt>Workflow Resume</dt>
                      <dd>
                        <Badge tone={resumeTone(currentApproval.resumeStatus)}>
                          {currentApproval.resumeStatus}
                        </Badge>
                      </dd>
                    </div>
                    <div>
                      <dt>Expires At</dt>
                      <dd>{new Date(currentApproval.expiresAt).toLocaleString()}</dd>
                    </div>
                    <div>
                      <dt>Location</dt>
                      <dd>{currentLocation?.name ?? currentApproval.locationId ?? 'Business-wide'}</dd>
                    </div>
                    <div>
                      <dt>Customer</dt>
                      <dd>{currentBooking?.customerName ?? currentApproval.targetResourceId}</dd>
                    </div>
                    <div>
                      <dt>Contact</dt>
                      <dd>
                        {[currentBooking?.customerEmail, currentBooking?.customerPhone].filter(Boolean).join(' · ') ||
                          'Not provided'}
                      </dd>
                    </div>
                    <div>
                      <dt>Customer Consent</dt>
                      <dd>
                        {currentBooking ? (
                          <Badge tone={currentBooking.consentGranted ? 'success' : 'danger'}>
                            {currentBooking.consentGranted ? 'Explicit consent granted' : 'Consent missing'}
                          </Badge>
                        ) : (
                          'Unavailable'
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Booking & Slot</dt>
                      <dd>
                        {currentBooking ? `${currentBooking.status} · ` : ''}
                        {currentResource?.name ?? 'Resource'}
                        {currentSlot
                          ? ` (${new Date(currentSlot.startsAt).toLocaleString()} · ${currentSlot.confirmedCount}/${currentSlot.capacity} confirmed)`
                          : ''}
                      </dd>
                    </div>
                    <div>
                      <dt>Linked Conversation</dt>
                      <dd>
                        {currentApproval.conversationId ? (
                          <Link
                            to={`${ROUTES.conversations}?conversation=${encodeURIComponent(currentApproval.conversationId)}&workspace=${encodeURIComponent(membership.businessId)}`}
                          >
                            Open conversation
                          </Link>
                        ) : (
                          'None'
                        )}
                      </dd>
                    </div>
                    {currentApproval.decisionReason && (
                      <div>
                        <dt>Decision Reason</dt>
                        <dd>{currentApproval.decisionReason}</dd>
                      </div>
                    )}
                  </dl>

                  <TextareaField
                    id="approval-decision-reason"
                    label="Decision reason (optional)"
                    rows={2}
                    maxLength={1000}
                    disabled={busy || !canDecide}
                    value={decisionReason}
                    onChange={(e) => setDecisionReason(e.target.value)}
                  />

                  <div className="approval-actions-bar">
                    <Button
                      disabled={busy || !canDecide}
                      onClick={() => setDialogMode('approve')}
                    >
                      Approve & Confirm Booking
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy || !canDecide}
                      onClick={() => setDialogMode('reject')}
                    >
                      Reject Booking
                    </Button>
                    {canRetryResume && (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async (api) => {
                            const res = await api.retryResume(currentApproval.id);
                            setNotice(
                              res.resumeSucceeded
                                ? 'AI workflow resumed successfully.'
                                : 'AI workflow resume failed again; check AI service availability.',
                            );
                          })
                        }
                      >
                        Retry Workflow Resume
                      </Button>
                    )}
                  </div>

                  <div>
                    <h3>Audit History</h3>
                    {detail && detail.auditEvents.length === 0 ? (
                      <p>No audit events recorded.</p>
                    ) : (
                      <ul className="approval-audit-list">
                        {detail?.auditEvents.map((ev) => (
                          <li key={ev.id} className="approval-audit-item">
                            <div className="approval-list-row">
                              <strong>{ev.eventType.replaceAll('_', ' ')}</strong>
                              <span className="approval-meta-line">
                                {new Date(ev.createdAt).toLocaleString()}
                              </span>
                            </div>
                            <span className="approval-meta-line">
                              {ev.previousStatus ? `${ev.previousStatus} → ${ev.newStatus}` : ev.newStatus}
                              {ev.actorUserId ? ` · actor ${ev.actorUserId.slice(0, 8)}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      <ConfirmDialog
        open={dialogMode !== null}
        title={dialogMode === 'approve' ? 'Approve and confirm booking?' : 'Reject booking request?'}
        description={
          dialogMode === 'approve'
            ? 'This will transactionally confirm the appointment slot, decrement remaining capacity, and resume any suspended AI workflow.'
            : 'This will deny the pending booking request and resume any suspended AI workflow.'
        }
        confirmLabel={dialogMode === 'approve' ? 'Confirm approval' : 'Confirm rejection'}
        loading={busy}
        onCancel={() => {
          if (!busy) setDialogMode(null);
        }}
        onConfirm={() => void handleConfirmDecision()}
      />
    </div>
  );
}

