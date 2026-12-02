import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Icon } from '../components/ui/Icons';
import { Spinner } from '../components/ui/Spinner';
import { FormField } from '../components/ui/FormField';
import { SelectField } from '../components/ui/SelectField';
import { ROUTES } from '../config/routes';
import type { UserMembershipSummary } from '../features/auth/types';
import { useAuth } from '../features/auth/useAuth';
import { useTenant } from '../features/businesses/useTenant';
import { RolePermissions } from '../features/staff/components/RolePermissions';
import { StaffDirectory } from '../features/staff/components/StaffDirectory';
import { StaffSummary } from '../features/staff/components/StaffSummary';
import { canViewStaff } from '../features/staff/permissions';
import { useStaff } from '../features/staff/useStaff';
import { inviteBusinessStaff, resendBusinessStaffInvitation, revokeBusinessStaffInvitation, setBusinessStaffActive } from '../features/staff/api';
import type { StaffMember } from '../features/staff/types';
import { ApiClientError } from '../services/api/client';
import './StaffPage.css';

function AccessDenied() {
  return (
    <Card accent>
      <CardHeader title="Staff directory access denied" subtitle="Only business owners can view staff and workspace access." />
      <CardBody className="staff-page__state">
        <Icon name="shield" size={28} />
        <p>Your current access does not permit viewing this directory. Select a workspace you own or contact its owner.</p>
        <Link to={ROUTES.overview}>Return to overview</Link>
      </CardBody>
    </Card>
  );
}

function OwnerStaffWorkspace({ membership, userId }: { membership: UserMembershipSummary; userId: string }) {
  const { state, retry } = useStaff(membership);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    member: StaffMember;
    action: 'revoke-invitation' | 'deactivate';
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const result = await inviteBusinessStaff(membership, { displayName, email, role: 'operator' });
      setDisplayName('');
      setEmail('');
      setNotice({
        tone: result.invitation.deliveryStatus === 'sent' ? 'success' : 'warning',
        text: result.invitation.deliveryStatus === 'sent'
          ? `Invitation sent to ${result.invitation.email}.`
          : 'The account is recorded, but email delivery is not configured or failed. Configure delivery, then resend the invitation.',
      });
      retry();
    } catch (error) {
      setNotice({ tone: 'danger', text: error instanceof ApiClientError ? error.message : 'Unable to create the staff invitation.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleMemberAction(member: StaffMember, action: 'resend' | 'revoke-invitation' | 'activate' | 'deactivate') {
    if (action === 'revoke-invitation' || action === 'deactivate') {
      setPendingAction({ member, action });
      return;
    }
    setNotice(null);
    try {
      if (action === 'resend' && member.invitation) {
        const result = await resendBusinessStaffInvitation(membership, member.invitation.id);
        setNotice({ tone: result.invitation.deliveryStatus === 'sent' ? 'success' : 'warning', text: result.invitation.deliveryStatus === 'sent' ? `Invitation resent to ${member.email}.` : 'Email delivery failed. Configure delivery and try again.' });
      } else {
        const result = await setBusinessStaffActive(membership, member.membershipId, true);
        setNotice({ tone: 'success', text: `Access restored for ${member.email}.` });
        void result;
      }
      retry();
    } catch (error) {
      setNotice({ tone: 'danger', text: error instanceof ApiClientError ? error.message : 'Unable to update this staff account.' });
    }
  }

  async function confirmDestructiveAction() {
    if (!pendingAction) return;
    const { member, action } = pendingAction;
    setConfirmBusy(true);
    setNotice(null);
    try {
      if (action === 'revoke-invitation' && member.invitation) {
        await revokeBusinessStaffInvitation(membership, member.invitation.id);
        setNotice({ tone: 'success', text: `Invitation for ${member.email} was revoked.` });
      } else if (action === 'deactivate') {
        const result = await setBusinessStaffActive(membership, member.membershipId, false);
        setNotice({ tone: 'success', text: `Access removed. ${result.revokedSessions} active session(s) revoked.` });
      }
      setPendingAction(null);
      retry();
    } catch (error) {
      setNotice({ tone: 'danger', text: error instanceof ApiClientError ? error.message : 'Unable to update this staff account.' });
      setPendingAction(null);
    } finally {
      setConfirmBusy(false);
    }
  }
  if (state.kind === 'forbidden') return <AccessDenied />;
  if (state.kind === 'unauthenticated') {
    return <Alert tone="warning" title="Session expired">Please sign in again to view staff.</Alert>;
  }

  const members = state.kind === 'loaded' ? state.members : null;
  return (
    <div className="staff-page">
      <Card accent>
        <CardBody className="staff-page__hero">
          <span className="staff-page__hero-icon" aria-hidden="true"><Icon name="users" size={25} /></span>
          <div className="staff-page__hero-copy">
            <p className="staff-page__eyebrow">People & permissions</p>
            <h2 className="staff-page__title">Your team. Clear access.</h2>
            <p className="staff-page__description">
              View the people in {membership.businessName} and understand what each workspace role can do.
            </p>
          </div>
          <Badge tone="info"><Icon name="shield" size={13} />Owner access</Badge>
        </CardBody>
      </Card>

      <StaffSummary members={members} />

      <Card>
        <CardHeader title="Invite staff" subtitle={`Add an operator to ${membership.businessName}. Owners and Super Admins cannot be assigned from this form.`} />
        <CardBody>
          <form className="staff-invite-form" onSubmit={(event) => void handleInvite(event)}>
            <FormField id="staff-invite-name" label="Name" autoComplete="name" required maxLength={120} value={displayName} onChange={(event) => setDisplayName(event.target.value)} disabled={submitting} />
            <FormField id="staff-invite-email" label="Email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} disabled={submitting} />
            <SelectField id="staff-invite-role" label="Role" value="operator" disabled>
              <option value="operator">Operator</option>
            </SelectField>
            <Button type="submit" disabled={submitting || state.kind === 'loading'}>{submitting ? 'Sending…' : 'Send invitation'}</Button>
          </form>
          {notice && <Alert tone={notice.tone} title={notice.tone === 'danger' ? 'Invitation action failed' : undefined}>{notice.text}</Alert>}
        </CardBody>
      </Card>

      <Card aria-busy={state.kind === 'loading'}>
        <CardHeader
          title="Team directory"
          subtitle={`Business staff for ${membership.businessName}.`}
          actions={
            <Button variant="secondary" size="sm" onClick={retry} disabled={state.kind === 'loading'}>
              <Icon name="refresh" size={14} />Refresh
            </Button>
          }
        />
        {state.kind === 'loading' ? (
          <CardBody className="staff-page__state">
            <Spinner label="Loading staff directory" />
            <p>Loading workspace members…</p>
          </CardBody>
        ) : state.kind === 'error' ? (
          <CardBody>
            <Alert tone="danger" title="Unable to load staff">
              <div className="staff-page__error">
                <p>{state.message}</p>
                <Button variant="secondary" size="sm" onClick={retry}>Retry</Button>
              </div>
            </Alert>
          </CardBody>
        ) : members && members.length === 0 ? (
          <CardBody className="staff-page__state">
            <Icon name="users" size={28} />
            <h3>No staff members found</h3>
            <p>No memberships were returned for this business. Refresh to check again.</p>
          </CardBody>
        ) : members ? (
          <StaffDirectory members={members} businessName={membership.businessName} currentUserId={userId} onMemberAction={(member, action) => void handleMemberAction(member, action)} />
        ) : null}
        <CardBody className="staff-page__footnote">
          <Icon name="eye" size={17} />
          <p>Only operators can be managed here. Business ownership and billing permissions remain owner controlled.</p>
        </CardBody>
      </Card>

      <RolePermissions />

      <ConfirmDialog
        open={Boolean(pendingAction)}
        title={
          pendingAction?.action === 'revoke-invitation'
            ? 'Revoke staff invitation?'
            : 'Deactivate staff member?'
        }
        description={
          pendingAction?.action === 'revoke-invitation'
            ? `Revoke the pending invitation for ${pendingAction.member.email}? They will no longer be able to accept it.`
            : `Remove ${pendingAction?.member.displayName ?? 'this member'}'s access and revoke their active sessions?`
        }
        confirmLabel={
          pendingAction?.action === 'revoke-invitation' ? 'Revoke invitation' : 'Deactivate access'
        }
        loading={confirmBusy}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => void confirmDestructiveAction()}
      />
    </div>
  );
}

export function StaffPage() {
  const { status, user } = useAuth();
  const { activeBusinessId, activeMembership, isLoadingBusinesses } = useTenant();

  if (status === 'loading' || (isLoadingBusinesses && !activeMembership)) {
    return <Card><CardBody className="staff-page__state"><Spinner label="Loading workspace" /></CardBody></Card>;
  }
  if (status !== 'authenticated' || !user) return <AccessDenied />;
  if (!activeBusinessId || !activeMembership) {
    return (
      <Card accent>
        <CardHeader title="Select a business workspace" subtitle="Choose a business from the workspace switcher to view its staff directory." />
        <CardBody><Link to={ROUTES.businesses}>View business workspaces</Link></CardBody>
      </Card>
    );
  }
  if (activeMembership.businessId !== activeBusinessId || !canViewStaff(activeMembership.role)) {
    return <AccessDenied />;
  }

  return (
    <OwnerStaffWorkspace
      key={`${user.id}:${activeBusinessId}:${activeMembership.membershipId}:${activeMembership.role}`}
      membership={activeMembership}
      userId={user.id}
    />
  );
}
