import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { fetchPlatformAuditLogs } from '../../services/platform-api.ts';
import type {
  PlatformAuditLogEntry,
  PlatformUserDetail,
  PlatformUserMembership,
  PlatformUserSummary,
} from '../../types/platform.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import type { UserAccessModalState } from './UserAccessModal.tsx';

interface UserDetailPanelProps {
  user: PlatformUserDetail | null;
  currentUserId: string;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRequestModal: (modal: UserAccessModalState) => void;
  onViewAuditLogs: (userId: string) => void;
}

function renderAdminBadge(status: PlatformUserSummary['platformAdminStatus']) {
  if (status === 'active') {
    return <span className="sa-badge active">active admin</span>;
  }
  if (status === 'revoked') {
    return <span className="sa-badge suspended">revoked admin</span>;
  }
  return <span className="sa-badge">standard user</span>;
}

export function UserDetailPanel({
  user,
  currentUserId,
  loading,
  error,
  onClose,
  onRequestModal,
  onViewAuditLogs,
}: UserDetailPanelProps) {
  const [recentLogs, setRecentLogs] = useState<PlatformAuditLogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const logsControllerRef = useRef<AbortController | null>(null);
  const logsSeqRef = useRef(0);

  const loadUserAuditHistory = useCallback(async (userId: string) => {
    logsControllerRef.current?.abort();
    const controller = new AbortController();
    logsControllerRef.current = controller;
    const seq = ++logsSeqRef.current;

    setLogsLoading(true);
    setLogsError(null);
    try {
      const res = await fetchPlatformAuditLogs(
        { targetId: userId, limit: 10, offset: 0 },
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
          : 'Failed to load user audit history.',
      );
    } finally {
      if (!controller.signal.aborted && seq === logsSeqRef.current) {
        setLogsLoading(false);
      }
    }
  }, []);

  const userId = user?.id ?? null;
  const userUpdatedAt = user?.updatedAt ?? null;
  const membershipCount = user?.memberships.length ?? 0;
  const activeSessionCount = user?.activeSessionCount ?? 0;

  useEffect(() => {
    if (!userId) {
      return;
    }
    void Promise.resolve().then(() => {
      void loadUserAuditHistory(userId);
    });
    return () => {
      logsControllerRef.current?.abort();
    };
  }, [userId, userUpdatedAt, membershipCount, activeSessionCount, loadUserAuditHistory]);

  if (!loading && !error && !user) {
    return null;
  }

  const isSelf = user?.id === currentUserId;
  const visibleLogs = user ? recentLogs : [];
  const visibleLogsError = user ? logsError : null;

  return (
    <section className="sa-card" aria-label="User details">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {loading
              ? 'Loading user details...'
              : user
                ? `User Details: ${user.displayName}`
                : 'User Details'}
          </h3>
          {user && (
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
              <span>{user.email}</span> &middot; <span className="sa-mono">{user.id}</span>
            </div>
          )}
        </div>
        <button type="button" className="sa-btn" onClick={onClose}>
          Close
        </button>
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      {user && (
        <div className="sa-stack" style={{ gap: 16 }}>
          <div className="sa-row-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="sa-row-actions">
              {renderAdminBadge(user.platformAdminStatus)}
              <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Active sessions: <strong>{user.activeSessionCount}</strong>
              </span>
              <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Last seen: {formatDateTime(user.lastSeenAt)}
              </span>
            </div>

            <div className="sa-row-actions">
              {user.platformAdminStatus === 'active' ? (
                <button
                  type="button"
                  className="sa-btn danger"
                  disabled={isSelf}
                  title={isSelf ? 'You cannot revoke your own platform admin access' : undefined}
                  onClick={() => onRequestModal({ kind: 'revoke-admin', user })}
                >
                  Revoke Platform Admin
                </button>
              ) : (
                <button
                  type="button"
                  className="sa-btn primary"
                  onClick={() => onRequestModal({ kind: 'grant-admin', user })}
                >
                  Grant Platform Admin
                </button>
              )}

              <button
                type="button"
                className="sa-btn"
                disabled={isSelf || user.activeSessionCount === 0}
                title={
                  isSelf
                    ? 'Use Sign out to end your own session'
                    : user.activeSessionCount === 0
                      ? 'No active sessions'
                      : undefined
                }
                onClick={() => onRequestModal({ kind: 'revoke-sessions', user })}
              >
                Revoke Sessions
              </button>

              <button
                type="button"
                className="sa-btn"
                onClick={() => onViewAuditLogs(user.id)}
              >
                View All Audit Logs
              </button>
            </div>
          </div>

          <div>
            <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h4 style={{ margin: 0, fontSize: 14 }}>
                Tenant Memberships ({user.memberships.length})
              </h4>
              <button
                type="button"
                className="sa-btn primary"
                onClick={() => onRequestModal({ kind: 'add-membership', user })}
              >
                Assign Membership
              </button>
            </div>

            {user.memberships.length === 0 ? (
              <div className="sa-empty" style={{ padding: '12px 0' }}>
                This user does not belong to any tenant business.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Tenant Business</th>
                      <th>Tenant Status</th>
                      <th>Role</th>
                      <th>Assigned</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {user.memberships.map((membership: PlatformUserMembership) => (
                      <tr key={membership.id}>
                        <td>
                          <strong>{membership.businessName}</strong>
                          <div className="sa-mono" style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                            {membership.businessId}
                          </div>
                        </td>
                        <td>
                          <span className={`sa-badge ${membership.businessStatus}`}>
                            {membership.businessStatus}
                          </span>
                        </td>
                        <td>
                          <span className="sa-badge">{membership.role}</span>
                        </td>
                        <td>{formatDateTime(membership.createdAt)}</td>
                        <td>
                          <div className="sa-row-actions">
                            <button
                              type="button"
                              className="sa-btn"
                              onClick={() =>
                                onRequestModal({ kind: 'update-membership', user, membership })
                              }
                            >
                              Change Role
                            </button>
                            <button
                              type="button"
                              className="sa-btn danger"
                              onClick={() =>
                                onRequestModal({ kind: 'remove-membership', user, membership })
                              }
                            >
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Recent User Audit History</h4>
            {visibleLogsError && (
              <div className="sa-alert error" role="alert">
                {visibleLogsError}
              </div>
            )}
            {logsLoading ? (
              <div className="sa-empty" style={{ padding: '12px 0' }}>
                Loading audit history...
              </div>
            ) : visibleLogs.length === 0 ? (
              <div className="sa-empty" style={{ padding: '12px 0' }}>
                No platform audit events recorded for this user yet.
              </div>
            ) : (
              <div className="sa-table-wrap">
                <table className="sa-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Action</th>
                      <th>Actor</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLogs.map((entry) => (
                      <tr key={entry.id}>
                        <td>{formatDateTime(entry.createdAt)}</td>
                        <td>
                          <span className="sa-mono" style={{ fontSize: 12 }}>
                            {entry.action}
                          </span>
                        </td>
                        <td>{entry.actorEmail}</td>
                        <td>{entry.reason ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

