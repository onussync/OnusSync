import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  fetchPlatformAuditLogs,
  fetchPlatformTenantMembers,
} from '../../services/platform-api.ts';
import type {
  PlatformAuditLogEntry,
  PlatformTenantDetail,
  PlatformTenantMember,
  PlatformTenantSummary,
} from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import { BusinessAccountPanel } from '../accounts/BusinessAccountPanel.tsx';

interface TenantDetailPanelProps {
  tenant: PlatformTenantDetail | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRequestAction: (tenant: PlatformTenantSummary, action: 'suspend' | 'activate') => void;
  onViewAuditLogs: (tenantId: string) => void;
}

export function TenantDetailPanel({
  tenant,
  loading,
  error,
  onClose,
  onRequestAction,
  onViewAuditLogs,
}: TenantDetailPanelProps) {
  const [recentLogs, setRecentLogs] = useState<PlatformAuditLogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const logsControllerRef = useRef<AbortController | null>(null);
  const logsSeqRef = useRef(0);

  const [members, setMembers] = useState<PlatformTenantMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const membersControllerRef = useRef<AbortController | null>(null);
  const membersSeqRef = useRef(0);

  const loadTenantMembers = useCallback(async (businessId: string) => {
    membersControllerRef.current?.abort();
    const controller = new AbortController();
    membersControllerRef.current = controller;
    const seq = ++membersSeqRef.current;

    setMembersLoading(true);
    setMembersError(null);
    try {
      const res = await fetchPlatformTenantMembers(businessId, { signal: controller.signal });
      if (controller.signal.aborted || seq !== membersSeqRef.current) {
        return;
      }
      setMembers(res.members);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== membersSeqRef.current) {
        return;
      }
      setMembersError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load tenant staff and members.',
      );
    } finally {
      if (!controller.signal.aborted && seq === membersSeqRef.current) {
        setMembersLoading(false);
      }
    }
  }, []);

  const loadTenantAuditHistory = useCallback(async (businessId: string) => {
    logsControllerRef.current?.abort();
    const controller = new AbortController();
    logsControllerRef.current = controller;
    const seq = ++logsSeqRef.current;

    setLogsLoading(true);
    setLogsError(null);
    try {
      const res = await fetchPlatformAuditLogs(
        { targetId: businessId, limit: 10, offset: 0 },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== logsSeqRef.current) {
        return;
      }
      setRecentLogs(res.auditLogs);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== logsSeqRef.current) {
        return;
      }
      setLogsError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load tenant audit history.',
      );
    } finally {
      if (!controller.signal.aborted && seq === logsSeqRef.current) {
        setLogsLoading(false);
      }
    }
  }, []);

  const tenantId = tenant?.id ?? null;
  const tenantUpdatedAt = tenant?.updatedAt ?? null;

  useEffect(() => {
    if (!tenantId) {
      return;
    }
    void Promise.resolve().then(() => {
      void loadTenantAuditHistory(tenantId);
      void loadTenantMembers(tenantId);
    });
    return () => {
      logsControllerRef.current?.abort();
      membersControllerRef.current?.abort();
    };
  }, [tenantId, tenantUpdatedAt, loadTenantAuditHistory, loadTenantMembers]);

  const visibleLogs = tenant ? recentLogs : [];
  const visibleLogsError = tenant ? logsError : null;
  const visibleMembers = tenant ? members : [];
  const visibleMembersError = tenant ? membersError : null;

  if (!loading && !error && !tenant) {
    return null;
  }

  return (
    <section className="sa-card" aria-label="Tenant details">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {loading
              ? 'Loading tenant details...'
              : tenant
                ? `Tenant Details: ${tenant.name}`
                : 'Tenant Details'}
          </h3>
          {tenant && (
            <div className="sa-mono" style={{ color: 'var(--color-text-muted)', marginTop: 4 }}>
              ID: {tenant.id}
            </div>
          )}
        </div>
        <div className="sa-row-actions">
          {tenant && (
            <>
              <button
                type="button"
                className="sa-btn"
                onClick={() => onViewAuditLogs(tenant.id)}
              >
                Open in Audit Logs
              </button>
              {tenant.status === 'active' ? (
                <button
                  type="button"
                  className="sa-btn danger"
                  onClick={() => onRequestAction(tenant, 'suspend')}
                >
                  Suspend
                </button>
              ) : (
                <button
                  type="button"
                  className="sa-btn primary"
                  onClick={() => onRequestAction(tenant, 'activate')}
                >
                  Activate
                </button>
              )}
            </>
          )}
          <button type="button" className="sa-btn" onClick={onClose} aria-label="Close tenant details">
            Close
          </button>
        </div>
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      {tenant && (
        <>
          <div className="sa-grid" style={{ marginBottom: 20 }}>
            <div>
              <div className="sa-stat-label">Status</div>
              <div style={{ marginTop: 6 }}>
                <span className={`sa-badge ${tenant.status}`}>{tenant.status}</span>
              </div>
              {tenant.suspendedAt && (
                <div className="sa-stat-sub">Suspended: {formatDateTime(tenant.suspendedAt)}</div>
              )}
              {tenant.suspendedReason && (
                <div className="sa-stat-sub">Reason: {tenant.suspendedReason}</div>
              )}
            </div>

            <div>
              <div className="sa-stat-label">Lifecycle Timestamps</div>
              <div className="sa-stat-sub" style={{ marginTop: 6 }}>
                Created: {formatDateTime(tenant.createdAt)}
              </div>
              <div className="sa-stat-sub">Updated: {formatDateTime(tenant.updatedAt)}</div>
            </div>

            <div>
              <div className="sa-stat-label">Members / Locations</div>
              <div className="sa-stat-value" style={{ fontSize: 20 }}>
                {tenant.memberCount} / {tenant.locationCount}
              </div>
            </div>

            <div>
              <div className="sa-stat-label">Assistants / Documents</div>
              <div className="sa-stat-value" style={{ fontSize: 20 }}>
                {tenant.assistantCount} / {tenant.documentCount}
              </div>
            </div>

            <div>
              <div className="sa-stat-label">Conversations / Leads / Bookings</div>
              <div className="sa-stat-value" style={{ fontSize: 20 }}>
                {tenant.conversationCount} / {tenant.leadCount} / {tenant.bookingCount}
              </div>
            </div>
          </div>

          <BusinessAccountPanel businessId={tenant.id} />

          <div className="sa-detail-section" aria-label="Tenant staff and members">
            <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <div>
                <h4 style={{ margin: 0, fontSize: 14 }}>Tenant Staff &amp; Members</h4>
                <div className="sa-stat-sub">
                  Read-only roster of owner, operator, and staff memberships for this tenant
                </div>
              </div>
              <button
                type="button"
                className="sa-btn"
                disabled={membersLoading}
                onClick={() => void loadTenantMembers(tenant.id)}
              >
                {membersLoading ? 'Refreshing...' : 'Refresh Members'}
              </button>
            </div>

            {visibleMembersError && (
              <div className="sa-alert error" role="alert">
                {visibleMembersError}
              </div>
            )}

            <div className="sa-table-wrap">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Role</th>
                    <th>Account Status</th>
                    <th>Membership Status</th>
                    <th>Active Sessions / Last Seen</th>
                    <th>Joined</th>
                  </tr>
                </thead>
                <tbody>
                  {membersLoading && (
                    <tr>
                      <td colSpan={6} style={{ color: 'var(--color-text-muted)' }}>
                        Loading tenant staff and members...
                      </td>
                    </tr>
                  )}
                  {!membersLoading && visibleMembers.length === 0 && !visibleMembersError && (
                    <tr>
                      <td colSpan={6} style={{ color: 'var(--color-text-muted)' }}>
                        No staff or members assigned to this tenant.
                      </td>
                    </tr>
                  )}
                  {!membersLoading &&
                    visibleMembers.map((member) => {
                      const roleLabel =
                        member.role === 'operator' && member.invitationType === 'staff'
                          ? 'operator (staff)'
                          : member.role;
                      return (
                        <tr key={member.membershipId}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{member.displayName}</div>
                            <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
                              {member.email}
                            </div>
                          </td>
                          <td>
                            <span className="sa-badge">{roleLabel}</span>
                          </td>
                          <td>
                            <span
                              className={`sa-badge ${
                                member.accountStatus === 'active' ? 'active' : 'pending'
                              }`}
                            >
                              {member.accountStatus === 'active' ? 'Active' : 'Pending activation'}
                            </span>
                          </td>
                          <td>
                            <span className={`sa-badge ${member.membershipStatus}`}>
                              {member.membershipStatus}
                            </span>
                            {member.deactivatedAt && (
                              <div className="sa-stat-sub">
                                Deactivated: {formatDateTime(member.deactivatedAt)}
                              </div>
                            )}
                          </td>
                          <td>
                            <div>{member.activeSessionCount} active</div>
                            <div className="sa-stat-sub">
                              {member.lastSeenAt ? formatDateTime(member.lastSeenAt) : 'Never seen'}
                            </div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(member.createdAt)}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="sa-detail-section">
            <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <h4 style={{ margin: 0, fontSize: 14 }}>Recent Audit History</h4>
              <button
                type="button"
                className="sa-btn"
                disabled={logsLoading}
                onClick={() => void loadTenantAuditHistory(tenant.id)}
              >
                {logsLoading ? 'Refreshing...' : 'Refresh History'}
              </button>
            </div>

            {visibleLogsError && (
              <div className="sa-alert error" role="alert">
                {visibleLogsError}
              </div>
            )}

            <div className="sa-table-wrap">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {logsLoading && (
                    <tr>
                      <td colSpan={4} style={{ color: 'var(--color-text-muted)' }}>
                        Loading tenant audit history...
                      </td>
                    </tr>
                  )}
                  {!logsLoading && visibleLogs.length === 0 && !visibleLogsError && (
                    <tr>
                      <td colSpan={4} style={{ color: 'var(--color-text-muted)' }}>
                        No audit events recorded for this tenant.
                      </td>
                    </tr>
                  )}
                  {!logsLoading &&
                    visibleLogs.map((entry) => (
                      <tr key={entry.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(entry.createdAt)}</td>
                        <td>
                          <div>{entry.actorDisplayName}</div>
                          <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
                            {entry.actorEmail}
                          </div>
                        </td>
                        <td>
                          <span className="sa-mono">{entry.action}</span>
                        </td>
                        <td>{entry.reason ?? '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

