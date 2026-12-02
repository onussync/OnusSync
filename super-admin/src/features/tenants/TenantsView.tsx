import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../../components/ui/Alert.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { DetailDrawer } from '../../components/ui/DetailDrawer.tsx';
import { FilterToolbar } from '../../components/ui/FilterToolbar.tsx';
import { SearchInput, SelectField } from '../../components/ui/FormControls.tsx';
import { StatusBadge } from '../../components/ui/StatusBadge.tsx';
import { ApiClientError } from '../../services/api-client.ts';
import {
  activatePlatformTenant,
  fetchPlatformTenantDetail,
  fetchPlatformTenants,
  suspendPlatformTenant,
} from '../../services/platform-api.ts';
import type {
  PlatformTenantDetail,
  PlatformTenantSummary,
  TenantStatus,
} from '../../types/platform.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../../utils/pagination.ts';
import { TenantActionModal } from './TenantActionModal.tsx';
import { TenantDetailPanel } from './TenantDetailPanel.tsx';
import { CreateBusinessOwnerForm } from '../accounts/CreateBusinessOwnerForm.tsx';

const PAGE_LIMIT = 50;

interface TenantsViewProps {
  initialStatusFilter?: TenantStatus | '';
  onViewAuditLogs?: (tenantId: string) => void;
}

export function TenantsView({
  initialStatusFilter = '',
  onViewAuditLogs,
}: TenantsViewProps) {
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TenantStatus | ''>(initialStatusFilter);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [createBusinessOpen, setCreateBusinessOpen] = useState(false);

  const [selectedTenant, setSelectedTenant] = useState<PlatformTenantDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<{
    tenant: PlatformTenantSummary;
    action: 'suspend' | 'activate';
  } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const listControllerRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailControllerRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const loadTenants = useCallback(async () => {
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchPlatformTenants(
        {
          status: statusFilter,
          search: appliedSearch,
          limit: PAGE_LIMIT,
          offset,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setTenants(res.tenants);
      setTotal(res.pagination.total);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load tenants.',
      );
    } finally {
      if (!controller.signal.aborted && seq === listSeqRef.current) {
        setLoading(false);
      }
    }
  }, [statusFilter, appliedSearch, offset]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadTenants();
    });
    return () => {
      listControllerRef.current?.abort();
    };
  }, [loadTenants]);

  useEffect(() => {
    return () => {
      detailControllerRef.current?.abort();
    };
  }, []);

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    setAppliedSearch(searchInput);
  }

  function handleStatusChange(nextStatus: TenantStatus | '') {
    setOffset(0);
    setStatusFilter(nextStatus);
  }

  function handleResetFilters() {
    setSearchInput('');
    setAppliedSearch('');
    setStatusFilter('');
    setOffset(0);
  }

  async function handleInspectTenant(businessId: string) {
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    const seq = ++detailSeqRef.current;

    setSelectedTenant((prev) => (prev && prev.id === businessId ? prev : null));
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchPlatformTenantDetail(businessId, { signal: controller.signal });
      if (controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setSelectedTenant(res.tenant);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== detailSeqRef.current) {
        return;
      }
      setDetailError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load tenant details.',
      );
    } finally {
      if (!controller.signal.aborted && seq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }

  function openActionModal(tenant: PlatformTenantSummary, action: 'suspend' | 'activate') {
    setModalError(null);
    setModalState({ tenant, action });
  }

  async function handleConfirmAction(reason: string) {
    if (!modalState || submittingAction) {
      return;
    }
    setSubmittingAction(true);
    setModalError(null);
    setActionBanner(null);

    try {
      const res =
        modalState.action === 'suspend'
          ? await suspendPlatformTenant(modalState.tenant.id, reason)
          : await activatePlatformTenant(modalState.tenant.id, reason);

      setActionBanner(
        `Tenant "${res.tenant.name}" is now ${res.tenant.status}. Audit log ID: ${res.auditLogId}`,
      );
      setModalState(null);
      setModalError(null);
      if (selectedTenant && selectedTenant.id === res.tenant.id) {
        setSelectedTenant(res.tenant);
      }
      await loadTenants();
    } catch (err) {
      setModalError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to update tenant status.',
      );
    } finally {
      setSubmittingAction(false);
    }
  }

  const pagination = computePaginationInfo(offset, PAGE_LIMIT, total);

  const columns: ReadonlyArray<DataTableColumn<PlatformTenantSummary>> = [
    {
      key: 'business',
      header: 'Business',
      render: (tenant) => (
        <>
          <div style={{ fontWeight: 600 }}>{tenant.name}</div>
          <div className="sa-mono" style={{ color: 'var(--color-text-muted)' }}>
            {tenant.id}
          </div>
        </>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (tenant) => (
        <StatusBadge tone={tenant.status === 'active' ? 'success' : 'error'}>
          {tenant.status}
        </StatusBadge>
      ),
    },
    { key: 'members', header: 'Members', render: (tenant) => tenant.memberCount },
    { key: 'locations', header: 'Locations', render: (tenant) => tenant.locationCount },
    { key: 'assistants', header: 'Assistants', render: (tenant) => tenant.assistantCount },
    { key: 'docs', header: 'Docs', render: (tenant) => tenant.documentCount },
    { key: 'conversations', header: 'Conversations', render: (tenant) => tenant.conversationCount },
    {
      key: 'actions',
      header: 'Actions',
      render: (tenant) => (
        <div className="sa-row-actions">
          <Button size="sm" onClick={() => void handleInspectTenant(tenant.id)}>
            Details
          </Button>
          {tenant.status === 'active' ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => openActionModal(tenant, 'suspend')}
            >
              Suspend
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              onClick={() => openActionModal(tenant, 'activate')}
            >
              Activate
            </Button>
          )}
        </div>
      ),
    },
  ];

  const closeDetailDrawer = () => {
    detailControllerRef.current?.abort();
    setSelectedTenant(null);
    setDetailError(null);
  };

  return (
    <div>
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20 }}>Tenant Directory</h2>
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 4 }}>
            Aggregate tenant counts and lifecycle controls (no transcript or PII access)
          </div>
        </div>
        <div className="sa-row-actions">
          <Button variant="primary" onClick={() => setCreateBusinessOpen((value) => !value)}>
            {createBusinessOpen ? 'Close create form' : 'Create business + owner'}
          </Button>
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Total matching: {total}</div>
        </div>
      </div>

      {createBusinessOpen && <CreateBusinessOwnerForm
        onCancel={() => setCreateBusinessOpen(false)}
        onCreated={(businessId, message) => {
          setCreateBusinessOpen(false);
          setActionBanner(message);
          void loadTenants();
          void handleInspectTenant(businessId);
        }}
      />}

      {actionBanner && <Alert tone="success">{actionBanner}</Alert>}

      {error && <Alert tone="error">{error}</Alert>}

      <div className="sa-card" style={{ marginBottom: 20 }}>
        <FilterToolbar
          onSubmit={handleSearchSubmit}
          actions={
            <>
              <Button type="submit" variant="primary">
                Search
              </Button>
              <Button onClick={handleResetFilters}>Reset</Button>
            </>
          }
        >
          <SearchInput
            id="tenant-search"
            aria-label="Search business name"
            placeholder="Search business name..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onClear={() => {
              setSearchInput('');
              setOffset(0);
              setAppliedSearch('');
            }}
          />
          <SelectField
            id="tenant-status-filter"
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => handleStatusChange(e.target.value as TenantStatus | '')}
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </SelectField>
        </FilterToolbar>

        <DataTable
          columns={columns}
          rows={tenants}
          rowKey={(tenant) => tenant.id}
          loading={loading}
          emptyTitle="No businesses found."
          selectedRowKey={selectedTenant?.id ?? null}
          ariaLabel="Tenant directory"
        />

        <div
          className="sa-pagination"
          style={{ marginTop: 16 }}
        >
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
            Page {pagination.currentPage} of {pagination.totalPages}
          </div>
          <div className="sa-row-actions">
            <Button
              disabled={loading || !pagination.hasPrevious}
              onClick={() => setOffset((prev) => getPreviousOffset(prev, PAGE_LIMIT))}
            >
              Previous
            </Button>
            <Button
              disabled={loading || !pagination.hasNext}
              onClick={() => setOffset((prev) => getNextOffset(prev, PAGE_LIMIT, total))}
            >
              Next
            </Button>
          </div>
        </div>
      </div>

      <DetailDrawer
        open={Boolean(selectedTenant || detailLoading || detailError)}
        onClose={closeDetailDrawer}
        title={selectedTenant ? selectedTenant.name : 'Tenant Details'}
        subtitle={selectedTenant ? selectedTenant.id : undefined}
      >
        <TenantDetailPanel
          tenant={selectedTenant}
          loading={detailLoading}
          error={detailError}
          onClose={closeDetailDrawer}
          onRequestAction={openActionModal}
          onViewAuditLogs={(tenantId) => onViewAuditLogs?.(tenantId)}
        />
      </DetailDrawer>

      {modalState && (
        <TenantActionModal
          tenant={modalState.tenant}
          action={modalState.action}
          submitting={submittingAction}
          apiError={modalError}
          onCancel={() => {
            setModalState(null);
            setModalError(null);
          }}
          onConfirm={handleConfirmAction}
        />
      )}
    </div>
  );
}
