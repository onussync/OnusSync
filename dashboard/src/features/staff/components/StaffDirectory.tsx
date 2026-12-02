import { DataTable, type DataTableColumn } from '../../../components/ui/DataTable';
import { getStaffInitials } from '../summary';
import type { StaffMember } from '../types';
import { RoleBadge } from './RoleBadge';
import './StaffDirectory.css';

interface StaffDirectoryProps {
  members: readonly StaffMember[];
  businessName: string;
  currentUserId: string;
  onMemberAction: (member: StaffMember, action: 'resend' | 'revoke-invitation' | 'activate' | 'deactivate') => void;
}

export function StaffDirectory({ members, businessName, currentUserId, onMemberAction }: StaffDirectoryProps) {
  const columns: ReadonlyArray<DataTableColumn<StaffMember>> = [
    {
      key: 'name',
      header: 'Name',
      render: (member) => (
        <div className="staff-table__identity">
          <span className={`staff-table__avatar staff-table__avatar--${member.role}`} aria-hidden="true">
            {getStaffInitials(member.displayName)}
          </span>
          <span className="staff-table__name">
            {member.displayName || 'Unnamed member'}
            {member.userId === currentUserId && <span className="staff-table__you">You</span>}
          </span>
        </div>
      ),
    },
    {
      key: 'email',
      header: 'Email address',
      className: 'staff-table__email',
      render: (member) => member.email,
    },
    {
      key: 'role',
      header: 'Workspace role',
      render: (member) => <RoleBadge role={member.role} />,
    },
    {
      key: 'status',
      header: 'Account status',
      render: (member) => <span className={`staff-status staff-status--${member.status}`}>{member.status}</span>,
    },
    {
      key: 'invitation',
      header: 'Invitation',
      render: (member) =>
        member.invitation ? (
          <span>{member.invitation.status} · email {member.invitation.deliveryStatus}</span>
        ) : (
          '—'
        ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (member) =>
        member.role === 'owner' ? (
          'Owner managed'
        ) : member.status === 'pending' && member.invitation ? (
          <div className="staff-actions">
            <button type="button" onClick={() => onMemberAction(member, 'resend')}>Resend</button>
            <button type="button" onClick={() => onMemberAction(member, 'revoke-invitation')}>Revoke</button>
          </div>
        ) : member.status === 'active' ? (
          <button type="button" onClick={() => onMemberAction(member, 'deactivate')}>Deactivate access</button>
        ) : member.status === 'inactive' ? (
          <button type="button" onClick={() => onMemberAction(member, 'activate')}>Reactivate access</button>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={members}
      rowKey={(member) => member.membershipId}
      ariaLabel={`Staff members of ${businessName}`}
      emptyIcon="users"
      emptyTitle="No staff members"
    />
  );
}
