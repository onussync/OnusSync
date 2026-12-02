import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  addPlatformUserMembership,
  fetchPlatformTenants,
  fetchPlatformUserDetail,
  fetchPlatformUsers,
  grantPlatformAdminAccess,
  removePlatformUserMembership,
  revokePlatformAdminAccess,
  revokePlatformUserSessions,
  updatePlatformUserMembershipRole,
} from '../../services/platform-api.ts';
import type {
  PlatformTenantSummary,
  PlatformUserAdminStatus,
  PlatformUserDetail,
  PlatformUserSummary,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';
import {
  UserAccessModal,
  type UserAccessModalPayload,
  type UserAccessModalState,
} from './UserAccessModal.tsx';
import { UserDetailPanel } from './UserDetailPanel.tsx';

const PAGE_LIMIT = 50;

interface UsersViewProps {
  currentUserId: string;
  onViewAuditLogs: (userId: string) => void;
}

function renderAdminBadge(status: PlatformUserAdminStatus) {
  if (status === 'active') {
    return <span className="sa-badge active">active admin</span>;
  }
  if (status === 'revoked') {
    return <span className="sa-badge suspended">revoked admin</span>;
  }
  return <span className="sa-badge">standard</span>;
}

export function UsersView({ currentUserId, onViewAuditLogs }: UsersViewProps) {
  const [users, setUsers] = useState<PlatformUserSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [adminStatusFilter, setAdminStatusFilter] = useState<PlatformUserAdminStatus | ''>('');
  const [tenantFilter, setTenantFilter] = useState('');
  const [businessRoleFilter, setBusinessRoleFilter] = useState<'' | 'owner' | 'operator' | 'staff'>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [selectedUser, setSelectedUser] = useState<PlatformUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<UserAccessModalState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const listControllerRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const loadUsers = useCallback(async () => {
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchPlatformUsers(
        {
          platformAdminStatus: adminStatusFilter,
          businessId: tenantFilter || undefined,
          businessRole: businessRoleFilter || undefined,
          search: appliedSearch,
          limit: PAGE_LIMIT,
          offset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setUsers(res.users);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load platform users.',
      );
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setLoading(false);
      }
    }
  }, [adminStatusFilter, tenantFilter, businessRoleFilter, appliedSearch, offset]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadUsers();
    });
    return () => {
      listControllerRef.current?.abort();
    };
  }, [loadUsers]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPlatformTenants({ limit: 100, offset: 0 }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setTenants(res.tenants);
        }
      })
      .catch(() => {
        // Non-blocking: modal falls back to UUID input if tenant list is unavailable.
      });
    return () => {
      controller.abort();
      detailControllerRef.current?.abort();
    };
  }, []);

  async function handleInspectUser(userId: string) {
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    const seq = ++detailSeqRef.current;

    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchPlatformUserDetail(userId, { signal: controller.signal });
      if (controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setSelectedUser(res.user);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setDetailError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load user details.',
      );
    } finally {
      if (!controller.signal.aborted && seq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    setAppliedSearch(searchInput.trim());
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setAdminStatusFilter('');
    setTenantFilter('');
    setBusinessRoleFilter('');
    setOffset(0);
  }

  async function handleConfirmModal(payload: UserAccessModalPayload) {
    if (!modalState || submittingAction) {
      return;
    }

    setSubmittingAction(true);
    setModalError(null);
    try {
      const targetUserId = modalState.user.id;
      let res;
      let summary = '';

      if (payload.kind === 'grant-admin') {
        res = await grantPlatformAdminAccess(targetUserId, payload.reason);
        summary = `Platform admin access granted to ${res.user.email}.`;
      } else if (payload.kind === 'revoke-admin') {
        res = await revokePlatformAdminAccess(targetUserId, payload.reason);
        summary = `Platform admin access revoked for ${res.user.email} (${res.revokedSessionsCount ?? 0} session(s) ended).`;
      } else if (payload.kind === 'revoke-sessions') {
        res = await revokePlatformUserSessions(targetUserId, payload.reason);
        summary = `Revoked ${res.revokedSessionsCount ?? 0} active session(s) for ${res.user.email}.`;
      } else if (payload.kind === 'add-membership') {
        res = await addPlatformUserMembership(targetUserId, {
          businessId: payload.businessId,
          role: payload.role,
          ...(payload.reason ? { reason: payload.reason } : {}),
        });
        summary = `Assigned ${payload.role} membership to ${res.user.email}.`;
      } else if (payload.kind === 'update-membership') {
        res = await updatePlatformUserMembershipRole(targetUserId, payload.membershipId, {
          role: payload.role,
          reason: payload.reason,
        });
        summary = `Updated membership role to ${payload.role} for ${res.user.email}.`;
      } else {
        res = await removePlatformUserMembership(targetUserId, payload.membershipId, payload.reason);
        summary = `Removed tenant membership from ${res.user.email}.`;
      }

      setActionBanner(`${summary} Audit ID: ${res.auditLogId}`);
      setModalState(null);
      setModalError(null);
      if (selectedUser?.id === res.user.id) {
        setSelectedUser(res.user);
      }
      await loadUsers();
    } catch (err) {
      setModalError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to apply access change.',
      );
    } finally {
      setSubmittingAction(false);
    }
  }

  const pagination = computePaginationInfo(offset, PAGE_LIMIT, total);
  const startItem = total === 0 ? 0 : offset + 1;
  const endItem = Math.min(total, offset + users.length);

  return (
    <div className="sa-stack">
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Users &amp; Access</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          Manage platform administrator privileges, tenant memberships, and active staff sessions.
        </p>
      </div>

      {actionBanner && (
        <div className="sa-alert info" role="status">
          {actionBanner}
        </div>
      )}

      <div className="sa-card">
        <form className="sa-toolbar" onSubmit={handleSearchSubmit}>
          <input
            className="sa-input"
            style={{ minWidth: 240, flex: '1 1 240px' }}
            type="search"
            aria-label="Search users by email or name"
            placeholder="Search by email or display name..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select
            className="sa-select"
            style={{ width: 200 }}
            aria-label="Filter by platform admin status"
            value={adminStatusFilter}
            onChange={(e) => {
              setAdminStatusFilter(e.target.value as PlatformUserAdminStatus | '');
              setOffset(0);
            }}
          >
            <option value="">All platform roles</option>
            <option value="active">Active platform admins</option>
            <option value="revoked">Revoked platform admins</option>
            <option value="none">Standard users</option>
          </select>
          <select
            className="sa-select"
            style={{ width: 200 }}
            aria-label="Filter by tenant"
            value={tenantFilter}
            onChange={(e) => {
              setTenantFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All tenants</option>
            {tenants.map((tenant) => (
              <option key={tenant.id} value={tenant.id}>
                {tenant.name}
              </option>
            ))}
          </select>
          <select
            className="sa-select"
            style={{ width: 180 }}
            aria-label="Filter by business role"
            value={businessRoleFilter}
            onChange={(e) => {
              setBusinessRoleFilter(e.target.value as '' | 'owner' | 'operator' | 'staff');
              setOffset(0);
            }}
          >
            <option value="">All business roles</option>
            <option value="owner">Owner</option>
            <option value="operator">Operator</option>
            <option value="staff">Staff</option>
          </select>
          <button type="submit" className="sa-btn primary">
            Search
          </button>
          {(appliedSearch || adminStatusFilter || tenantFilter || businessRoleFilter) && (
            <button type="button" className="sa-btn" onClick={handleResetFilters}>
              Reset
            </button>
          )}
        </form>

        {error && (
          <div className="sa-alert error" role="alert" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}

        {loading ? (
          <div className="sa-empty">Loading users...</div>
        ) : users.length === 0 ? (
          <div className="sa-empty">No users matched the current filters.</div>
        ) : (
          <>
            <div className="sa-table-wrap" style={{ marginTop: 14 }}>
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Platform Role</th>
                    <th>Memberships</th>
                    <th>Active Sessions</th>
                    <th>Last Seen</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td>
                        <strong>{user.displayName}</strong>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {user.email}
                        </div>
                      </td>
                      <td>{renderAdminBadge(user.platformAdminStatus)}</td>
                      <td>{user.membershipCount}</td>
                      <td>{user.activeSessionCount}</td>
                      <td>{formatDateTime(user.lastSeenAt)}</td>
                      <td>
                        <div className="sa-row-actions">
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={() => void handleInspectUser(user.id)}
                          >
                            Manage Access
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="sa-pagination" style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                Showing {startItem}-{endItem} of {total} users (page{' '}
                {pagination.currentPage} of {pagination.totalPages})
              </div>
              <div className="sa-row-actions">
                <button
                  type="button"
                  className="sa-btn"
                  disabled={!pagination.hasPrevious}
                  onClick={() => setOffset(getPreviousOffset(offset, PAGE_LIMIT))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="sa-btn"
                  disabled={!pagination.hasNext}
                  onClick={() => setOffset(getNextOffset(offset, PAGE_LIMIT, total))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      <UserDetailPanel
        user={selectedUser}
        currentUserId={currentUserId}
        loading={detailLoading}
        error={detailError}
        onClose={() => {
          detailControllerRef.current?.abort();
          setSelectedUser(null);
          setDetailError(null);
        }}
        onRequestModal={(nextModal) => {
          setModalError(null);
          setModalState(nextModal);
        }}
        onViewAuditLogs={onViewAuditLogs}
      />

      {modalState && (
        <UserAccessModal
          modal={modalState}
          tenants={tenants}
          submitting={submittingAction}
          apiError={modalError}
          onCancel={() => {
            if (!submittingAction) {
              setModalState(null);
              setModalError(null);
            }
          }}
          onConfirm={handleConfirmModal}
        />
      )}
    </div>
  );
}

