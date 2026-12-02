import { useCallback, useEffect, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import { fetchPlatformAccountDetails, resendPlatformAccountInvitation, revokePlatformAccountInvitation } from '../../services/platform-api.ts';
import type { PlatformAccountDetails } from '../../types/platform.ts';

export function BusinessAccountPanel({ businessId }: { businessId: string }) {
  const [account, setAccount] = useState<PlatformAccountDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await fetchPlatformAccountDetails(businessId, { signal });
      if (!signal?.aborted) { setAccount(result); setError(null); }
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to load account onboarding history.');
    }
  }, [businessId]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  async function resend(invitationId: string) {
    setBusyId(invitationId); setNotice(null); setError(null);
    try {
      const result = await resendPlatformAccountInvitation(businessId, invitationId);
      setNotice(result.deliveryConfigured ? 'Invitation resent.' : 'Invitation token was rotated, but email delivery is unavailable. Configure email delivery and resend again.');
      await load();
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to resend invitation.');
    } finally { setBusyId(null); }
  }

  async function revoke(invitationId: string) {
    if (!window.confirm('Revoke this invitation? Its current link will stop working.')) return;
    setBusyId(invitationId); setNotice(null); setError(null);
    try {
      await revokePlatformAccountInvitation(businessId, invitationId);
      setNotice('Invitation revoked.');
      await load();
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to revoke invitation.');
    } finally { setBusyId(null); }
  }

  return (
    <div className="sa-detail-section" aria-label="Business account onboarding">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div><h4 style={{ margin: 0 }}>Owner invitation and account history</h4><div className="sa-stat-sub">Business status: {account?.business.status ?? 'loading'} · Owner: {account?.owner ? `${account.owner.displayName ?? ''} ${account.owner.email ?? ''}` : 'not assigned'}</div></div>
        <button type="button" className="sa-btn" disabled={Boolean(busyId)} onClick={() => void load()}>{busyId ? 'Updating…' : 'Refresh'}</button>
      </div>
      {error && <div className="sa-alert error" role="alert">{error}</div>}
      {notice && <div className="sa-alert success" role="status">{notice}</div>}
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Email delivery</th><th>Created / expiry</th><th>Actions</th></tr></thead>
          <tbody>
            {(account?.invitations ?? []).filter((item) => item.invitationType === 'business_owner').map((item) => (
              <tr key={item.id}>
                <td>{item.email}</td><td>{item.role}</td><td>{item.status}{item.acceptedAt ? ` · activated ${new Date(item.acceptedAt).toLocaleString()}` : ''}</td>
                <td>{item.deliveryStatus}</td><td>{new Date(item.createdAt).toLocaleString()}<br />expires {new Date(item.expiresAt).toLocaleString()}</td>
                <td><div className="sa-row-actions">
                  {item.status !== 'accepted' && <button type="button" className="sa-btn" disabled={Boolean(busyId)} onClick={() => void resend(item.id)}>{busyId === item.id ? 'Sending…' : 'Resend'}</button>}
                  {item.status === 'pending' && <button type="button" className="sa-btn danger" disabled={Boolean(busyId)} onClick={() => void revoke(item.id)}>Revoke</button>}
                </div></td>
              </tr>
            ))}
            {account && account.invitations.filter((item) => item.invitationType === 'business_owner').length === 0 && <tr><td colSpan={6}>No owner invitation found.</td></tr>}
          </tbody>
        </table>
      </div>
      <h4>Account creation and activation history</h4>
      <ul>{(account?.accountHistory ?? []).map((event) => <li key={event.id}>{new Date(event.createdAt).toLocaleString()} · {event.actorName} · {event.action}</li>)}{account?.accountHistory.length === 0 && <li>No account history is available.</li>}</ul>
    </div>
  );
}
