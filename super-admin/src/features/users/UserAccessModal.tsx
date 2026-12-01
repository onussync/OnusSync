import { useEffect, useState, type FormEvent } from 'react';
import type {
  BusinessRole,
  PlatformTenantSummary,
  PlatformUserMembership,
  PlatformUserSummary,
} from '../../types/platform.ts';
import { isValidUuid } from '../../utils/validation.ts';

export type UserAccessModalState =
  | { kind: 'grant-admin'; user: PlatformUserSummary }
  | { kind: 'revoke-admin'; user: PlatformUserSummary }
  | { kind: 'revoke-sessions'; user: PlatformUserSummary }
  | { kind: 'add-membership'; user: PlatformUserSummary }
  | { kind: 'update-membership'; user: PlatformUserSummary; membership: PlatformUserMembership }
  | { kind: 'remove-membership'; user: PlatformUserSummary; membership: PlatformUserMembership };

export type UserAccessModalPayload =
  | { kind: 'grant-admin'; reason?: string }
  | { kind: 'revoke-admin'; reason: string }
  | { kind: 'revoke-sessions'; reason: string }
  | { kind: 'add-membership'; businessId: string; role: BusinessRole; reason?: string }
  | { kind: 'update-membership'; membershipId: string; role: BusinessRole; reason: string }
  | { kind: 'remove-membership'; membershipId: string; reason: string };

interface UserAccessModalProps {
  modal: UserAccessModalState;
  tenants: PlatformTenantSummary[];
  submitting: boolean;
  apiError: string | null;
  onCancel: () => void;
  onConfirm: (payload: UserAccessModalPayload) => Promise<void>;
}

const MODAL_TITLES: Record<UserAccessModalState['kind'], string> = {
  'grant-admin': 'Grant Platform Admin Access',
  'revoke-admin': 'Revoke Platform Admin Access',
  'revoke-sessions': 'Revoke All Active Sessions',
  'add-membership': 'Assign Tenant Membership',
  'update-membership': 'Update Tenant Membership Role',
  'remove-membership': 'Remove Tenant Membership',
};

export function UserAccessModal({
  modal,
  tenants,
  submitting,
  apiError,
  onCancel,
  onConfirm,
}: UserAccessModalProps) {
  const [reason, setReason] = useState('');
  const [businessId, setBusinessId] = useState(tenants[0]?.id ?? '');
  const [role, setRole] = useState<BusinessRole>(
    modal.kind === 'update-membership'
      ? modal.membership.role === 'owner'
        ? 'operator'
        : 'owner'
      : 'operator',
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !submitting) {
        onCancel();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [submitting, onCancel]);

  const reasonRequired =
    modal.kind === 'revoke-admin' ||
    modal.kind === 'revoke-sessions' ||
    modal.kind === 'update-membership' ||
    modal.kind === 'remove-membership';

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const trimmedReason = reason.trim();
    if (reasonRequired && !trimmedReason) {
      setValidationError('A reason is required before confirming this action.');
      return;
    }
    if (trimmedReason.length > 500) {
      setValidationError('Reason must be at most 500 characters.');
      return;
    }

    if (modal.kind === 'add-membership') {
      const trimmedBusinessId = businessId.trim();
      if (!isValidUuid(trimmedBusinessId)) {
        setValidationError('Select a valid tenant business.');
        return;
      }
      setValidationError(null);
      await onConfirm({
        kind: 'add-membership',
        businessId: trimmedBusinessId,
        role,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      });
      return;
    }

    setValidationError(null);

    if (modal.kind === 'grant-admin') {
      await onConfirm({
        kind: 'grant-admin',
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      });
    } else if (modal.kind === 'revoke-admin') {
      await onConfirm({ kind: 'revoke-admin', reason: trimmedReason });
    } else if (modal.kind === 'revoke-sessions') {
      await onConfirm({ kind: 'revoke-sessions', reason: trimmedReason });
    } else if (modal.kind === 'update-membership') {
      await onConfirm({
        kind: 'update-membership',
        membershipId: modal.membership.id,
        role,
        reason: trimmedReason,
      });
    } else {
      await onConfirm({
        kind: 'remove-membership',
        membershipId: modal.membership.id,
        reason: trimmedReason,
      });
    }
  }

  const displayedError = validationError ?? apiError;
  const isDangerAction =
    modal.kind === 'revoke-admin' ||
    modal.kind === 'revoke-sessions' ||
    modal.kind === 'remove-membership';

  return (
    <div
      className="sa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-access-modal-title"
    >
      <div className="sa-modal">
        <h3 id="user-access-modal-title" style={{ margin: '0 0 8px' }}>
          {MODAL_TITLES[modal.kind]}
        </h3>
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--color-text-muted)' }}>
          User: <strong>{modal.user.displayName}</strong> ({modal.user.email})
          {(modal.kind === 'update-membership' || modal.kind === 'remove-membership') && (
            <>
              {' '}
              &mdash; Tenant: <strong>{modal.membership.businessName}</strong>
            </>
          )}
        </p>

        {displayedError && (
          <div className="sa-alert error" role="alert">
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {modal.kind === 'add-membership' && (
            <div className="sa-field">
              <label htmlFor="user-membership-business">Tenant Business</label>
              {tenants.length > 0 ? (
                <select
                  id="user-membership-business"
                  className="sa-select"
                  value={businessId}
                  disabled={submitting}
                  onChange={(e) => setBusinessId(e.target.value)}
                >
                  {tenants.map((tenant) => (
                    <option key={tenant.id} value={tenant.id}>
                      {tenant.name} ({tenant.status})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="user-membership-business"
                  className="sa-input sa-mono"
                  type="text"
                  placeholder="Business UUID"
                  value={businessId}
                  disabled={submitting}
                  onChange={(e) => setBusinessId(e.target.value)}
                />
              )}
            </div>
          )}

          {(modal.kind === 'add-membership' || modal.kind === 'update-membership') && (
            <div className="sa-field">
              <label htmlFor="user-membership-role">Tenant Role</label>
              <select
                id="user-membership-role"
                className="sa-select"
                value={role}
                disabled={submitting}
                onChange={(e) => setRole(e.target.value as BusinessRole)}
              >
                <option value="operator">operator</option>
                <option value="owner">owner</option>
              </select>
            </div>
          )}

          <div className="sa-field">
            <label htmlFor="user-access-reason">
              Audit Reason {reasonRequired ? '(required)' : '(optional)'}
            </label>
            <textarea
              id="user-access-reason"
              className="sa-textarea"
              rows={3}
              maxLength={500}
              required={reasonRequired}
              autoFocus={modal.kind !== 'add-membership'}
              aria-invalid={Boolean(displayedError)}
              disabled={submitting}
              placeholder="Provide context for the platform audit log"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="sa-row-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="sa-btn" onClick={onCancel} disabled={submitting}>
              Cancel
            </button>
            <button
              type="submit"
              className={`sa-btn ${isDangerAction ? 'danger' : 'primary'}`}
              disabled={submitting}
            >
              {submitting ? 'Applying...' : 'Confirm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

