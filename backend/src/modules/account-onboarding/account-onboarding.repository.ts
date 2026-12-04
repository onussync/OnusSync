import type { PoolClient } from 'pg';
import { postgresPool } from '../../integrations/database/postgres.js';
import { autoAssignTrial } from '../platform-admin/trials.service.js';
import type { BusinessRole } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import type { AccountInvitation, InvitationDeliveryStatus, InvitationStatus } from './account-onboarding.types.js';

interface InvitationRow {
  id: string;
  business_id: string;
  user_id: string;
  email: string;
  display_name: string;
  role: BusinessRole;
  invitation_type: 'business_owner' | 'staff';
  status: InvitationStatus;
  delivery_status: InvitationDeliveryStatus;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

function mapInvitation(row: InvitationRow): AccountInvitation {
  return {
    id: row.id,
    businessId: row.business_id,
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    invitationType: row.invitation_type,
    status: row.status,
    deliveryStatus: row.delivery_status,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

async function recordAccountAudit(client: PoolClient, params: {
  businessId: string | null;
  actorUserId: string;
  action: string;
  targetType: string;
  targetId: string | null;
  requestId: string | null;
  metadata?: Record<string, unknown>;
}) {
  await client.query(
    `INSERT INTO account_audit_events
       (business_id, actor_user_id, action, target_type, target_id, request_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [params.businessId, params.actorUserId, params.action, params.targetType, params.targetId,
      params.requestId, JSON.stringify(params.metadata ?? {})],
  );
}

async function ensureEmailAvailable(client: PoolClient, email: string) {
  const result = await client.query('SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1', [email]);
  if (result.rowCount) {
    throw new HttpError(409, 'EMAIL_ALREADY_IN_USE', 'An account with this email already exists.');
  }
}

async function insertInvitation(client: PoolClient, params: {
  businessId: string;
  userId: string;
  membershipId: string;
  email: string;
  role: BusinessRole;
  invitationType: 'business_owner' | 'staff';
  tokenHash: string;
  invitedByUserId?: string;
  invitedByPlatformAdminId?: string;
}) {
  const result = await client.query<InvitationRow>(
    `INSERT INTO account_invitations (
       business_id, membership_id, user_id, email, role, invitation_type, token_hash,
       expires_at, invited_by_user_id, invited_by_platform_admin_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP + interval '7 days', $8, $9)
     RETURNING id, business_id, user_id, email,
       (SELECT display_name FROM users WHERE id = $3) AS display_name,
       role, invitation_type, status, delivery_status, expires_at, accepted_at, revoked_at, created_at`,
    [params.businessId, params.membershipId, params.userId, params.email, params.role,
      params.invitationType, params.tokenHash, params.invitedByUserId ?? null,
      params.invitedByPlatformAdminId ?? null],
  );
  const row = result.rows[0];
  if (!row) throw new Error('Failed to create account invitation.');
  return mapInvitation(row);
}

export async function createBusinessWithOwnerInvitation(params: {
  businessName: string;
  ownerName: string;
  ownerEmail: string;
  tokenHash: string;
  platformAdminId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    await ensureEmailAvailable(client, params.ownerEmail);
    const businessResult = await client.query<{ id: string; name: string; created_at: Date }>(
      `INSERT INTO businesses (name) VALUES ($1) RETURNING id, name, created_at`, [params.businessName],
    );
    const business = businessResult.rows[0];
    if (!business) throw new Error('Failed to create business.');
    const userResult = await client.query<{ id: string }>(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      [params.ownerEmail, params.ownerName],
    );
    const user = userResult.rows[0];
    if (!user) throw new Error('Failed to create owner identity.');
    const memberResult = await client.query<{ id: string }>(
      `INSERT INTO business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'pending') RETURNING id`, [business.id, user.id],
    );
    const membership = memberResult.rows[0];
    if (!membership) throw new Error('Failed to create owner membership.');
    // The trial starts at business creation, in this transaction (a rollback removes it).
    await autoAssignTrial(client, { businessId: business.id, ownerUserId: user.id });
    const invitation = await insertInvitation(client, {
      businessId: business.id, userId: user.id, membershipId: membership.id,
      email: params.ownerEmail, role: 'owner', invitationType: 'business_owner',
      tokenHash: params.tokenHash, invitedByPlatformAdminId: params.platformAdminId,
    });
    await recordAccountAudit(client, {
      businessId: business.id, actorUserId: params.actorUserId, action: 'business.created',
      targetType: 'business', targetId: business.id, requestId: params.requestId,
      metadata: { ownerUserId: user.id, invitationId: invitation.id },
    });
    await recordAccountAudit(client, {
      businessId: business.id, actorUserId: params.actorUserId, action: 'account.invitation_created',
      targetType: 'account_invitation', targetId: invitation.id, requestId: params.requestId,
      metadata: { role: 'owner', invitationType: 'business_owner' },
    });
    await client.query(
      `INSERT INTO platform_audit_logs
         (platform_admin_id, actor_user_id, action, target_type, target_id, request_id, metadata)
       VALUES ($1, $2, 'account.business_created', 'business', $3, $4, $5::jsonb)`,
      [params.platformAdminId, params.actorUserId, business.id, params.requestId,
        JSON.stringify({ ownerUserId: user.id, invitationId: invitation.id })],
    );
    await client.query('COMMIT');
    return { business: { id: business.id, name: business.name, createdAt: business.created_at }, owner: { id: user.id, email: params.ownerEmail, displayName: params.ownerName }, invitation };
  } catch (error) {
    await client.query('ROLLBACK');
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
      throw new HttpError(409, 'EMAIL_ALREADY_IN_USE', 'An account with this email already exists.');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function createStaffInvitation(params: {
  businessId: string;
  email: string;
  displayName: string;
  tokenHash: string;
  actorUserId: string;
  requestId: string | null;
}) {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    await ensureEmailAvailable(client, params.email);
    const userResult = await client.query<{ id: string }>(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      [params.email, params.displayName],
    );
    const user = userResult.rows[0];
    if (!user) throw new Error('Failed to create staff identity.');
    const membershipResult = await client.query<{ id: string }>(
      `INSERT INTO business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'operator', 'pending') RETURNING id`, [params.businessId, user.id],
    );
    const membership = membershipResult.rows[0];
    if (!membership) throw new Error('Failed to create staff membership.');
    const invitation = await insertInvitation(client, {
      businessId: params.businessId, userId: user.id, membershipId: membership.id,
      email: params.email, role: 'operator', invitationType: 'staff', tokenHash: params.tokenHash,
      invitedByUserId: params.actorUserId,
    });
    await recordAccountAudit(client, {
      businessId: params.businessId, actorUserId: params.actorUserId,
      action: 'account.staff_invited', targetType: 'account_invitation', targetId: invitation.id,
      requestId: params.requestId, metadata: { role: 'operator', userId: user.id },
    });
    await client.query('COMMIT');
    return { user: { id: user.id, email: params.email, displayName: params.displayName }, invitation };
  } catch (error) {
    await client.query('ROLLBACK');
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
      throw new HttpError(409, 'EMAIL_ALREADY_IN_USE', 'An account with this email already exists.');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function getInvitationDeliveryContext(invitationId: string) {
  const result = await postgresPool.query<{
    invitation_id: string; business_id: string; email: string; display_name: string; business_name: string;
  }>(
    `SELECT i.id AS invitation_id, i.business_id, i.email, u.display_name, b.name AS business_name
     FROM account_invitations i JOIN users u ON u.id = i.user_id JOIN businesses b ON b.id = i.business_id
     WHERE i.id = $1`, [invitationId],
  );
  const row = result.rows[0];
  return row ? { invitationId: row.invitation_id, businessId: row.business_id, email: row.email, displayName: row.display_name, businessName: row.business_name } : null;
}

export async function updateInvitationDelivery(invitationId: string, status: InvitationDeliveryStatus) {
  await postgresPool.query(`UPDATE account_invitations SET delivery_status = $2 WHERE id = $1`, [invitationId, status]);
}

export async function resendBusinessInvitation(params: {
  businessId: string;
  invitationId: string;
  tokenHash: string;
  actorUserId: string;
  requestId: string | null;
}) {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<InvitationRow>(
      `SELECT i.id, i.business_id, i.user_id, i.email, u.display_name, i.role, i.invitation_type,
         i.status, i.delivery_status, i.expires_at, i.accepted_at, i.revoked_at, i.created_at
       FROM account_invitations i JOIN users u ON u.id = i.user_id
       WHERE i.id = $1 AND i.business_id = $2 FOR UPDATE OF i`,
      [params.invitationId, params.businessId],
    );
    const oldInvitation = existing.rows[0];
    if (!oldInvitation) throw new HttpError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    if (oldInvitation.status === 'accepted') throw new HttpError(409, 'INVITATION_ALREADY_ACCEPTED', 'This invitation has already been accepted.');
    const updated = await client.query<InvitationRow>(
      `UPDATE account_invitations SET token_hash = $3, status = 'pending', delivery_status = 'pending',
         expires_at = CURRENT_TIMESTAMP + interval '7 days', accepted_at = NULL, revoked_at = NULL
       WHERE id = $1 AND business_id = $2
       RETURNING id, business_id, user_id, email,
         (SELECT display_name FROM users WHERE id = user_id) AS display_name,
         role, invitation_type, status, delivery_status, expires_at, accepted_at, revoked_at, created_at`,
      [params.invitationId, params.businessId, params.tokenHash],
    );
    const invitation = updated.rows[0];
    if (!invitation) throw new Error('Failed to refresh invitation.');
    await recordAccountAudit(client, {
      businessId: params.businessId, actorUserId: params.actorUserId,
      action: 'account.invitation_resent', targetType: 'account_invitation', targetId: invitation.id,
      requestId: params.requestId, metadata: { role: invitation.role },
    });
    await client.query('COMMIT');
    return mapInvitation(invitation);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeBusinessInvitation(params: {
  businessId: string;
  invitationId: string;
  actorUserId: string;
  requestId: string | null;
}) {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ id: string; status: InvitationStatus }>(
      `SELECT id, status FROM account_invitations WHERE id = $1 AND business_id = $2 FOR UPDATE`,
      [params.invitationId, params.businessId],
    );
    const invitation = existing.rows[0];
    if (!invitation) throw new HttpError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    if (invitation.status === 'accepted') throw new HttpError(409, 'INVITATION_ALREADY_ACCEPTED', 'An accepted invitation cannot be revoked.');
    if (invitation.status !== 'revoked') {
      await client.query(
        `UPDATE account_invitations SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [params.invitationId],
      );
      await recordAccountAudit(client, {
        businessId: params.businessId, actorUserId: params.actorUserId,
        action: 'account.invitation_revoked', targetType: 'account_invitation', targetId: params.invitationId,
        requestId: params.requestId,
      });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function transitionStaffMembership(params: {
  businessId: string;
  membershipId: string;
  active: boolean;
  actorUserId: string;
  requestId: string | null;
}) {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ id: string; user_id: string; role: BusinessRole; status: 'pending' | 'active' | 'inactive' }>(
      `SELECT id, user_id, role, status FROM business_members
       WHERE id = $1 AND business_id = $2 FOR UPDATE`, [params.membershipId, params.businessId],
    );
    const membership = existing.rows[0];
    if (!membership) throw new HttpError(404, 'STAFF_MEMBER_NOT_FOUND', 'Staff member not found.');
    if (membership.role !== 'operator') throw new HttpError(403, 'OWNER_ACCESS_PROTECTED', 'Business owner access cannot be changed here.');
    if (membership.status === 'pending') throw new HttpError(409, 'STAFF_INVITATION_PENDING', 'The staff member must accept their invitation before access can be changed.');
    const status = params.active ? 'active' : 'inactive';
    if (membership.status !== status) {
      await client.query(
        `UPDATE business_members SET status = $2, deactivated_at = $3 WHERE id = $1`,
        [membership.id, status, params.active ? null : new Date()],
      );
      let revokedSessions = 0;
      if (!params.active) {
        const revoked = await client.query(
          `UPDATE staff_sessions SET revoked_at = CURRENT_TIMESTAMP
           WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP`,
          [membership.user_id],
        );
        revokedSessions = revoked.rowCount ?? 0;
      }
      await recordAccountAudit(client, {
        businessId: params.businessId, actorUserId: params.actorUserId,
        action: params.active ? 'account.staff_activated' : 'account.staff_deactivated',
        targetType: 'business_membership', targetId: membership.id, requestId: params.requestId,
        metadata: { role: membership.role },
      });
      await client.query('COMMIT');
      return { status, revokedSessions };
    }
    await client.query('COMMIT');
    return { status, revokedSessions: 0 };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function findInvitationByTokenHash(tokenHash: string) {
  const result = await postgresPool.query<InvitationRow & { token_hash: string }>(
    `SELECT i.id, i.business_id, i.user_id, i.email, u.display_name, i.role,
       i.invitation_type, i.status, i.delivery_status, i.expires_at, i.accepted_at,
       i.revoked_at, i.created_at, i.token_hash
     FROM account_invitations i JOIN users u ON u.id = i.user_id WHERE i.token_hash = $1 LIMIT 1`,
    [tokenHash],
  );
  const row = result.rows[0];
  if (!row) return null;
  const businessResult = await postgresPool.query<{ name: string }>('SELECT name FROM businesses WHERE id = $1', [row.business_id]);
  return { invitation: mapInvitation(row), tokenHash: row.token_hash, businessName: businessResult.rows[0]?.name ?? '' };
}

export async function acceptAccountInvitation(params: {
  tokenHash: string;
  passwordHash: string;
  requestId: string | null;
}) {
  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<InvitationRow & { token_hash: string; is_expired: boolean }>(
      `SELECT i.id, i.business_id, i.user_id, i.email, u.display_name, i.role,
         i.invitation_type, i.status, i.delivery_status, i.expires_at, i.accepted_at,
         i.revoked_at, i.created_at, i.token_hash, (i.expires_at <= CURRENT_TIMESTAMP) AS is_expired
       FROM account_invitations i JOIN users u ON u.id = i.user_id
       WHERE i.token_hash = $1 FOR UPDATE OF i`, [params.tokenHash],
    );
    const row = result.rows[0];
    if (!row) throw new HttpError(400, 'INVITATION_INVALID', 'This invitation link is invalid.');
    if (row.status === 'revoked') throw new HttpError(410, 'INVITATION_REVOKED', 'This invitation has been revoked. Ask the business administrator for a new invitation.');
    if (row.status === 'accepted') throw new HttpError(409, 'INVITATION_ALREADY_ACCEPTED', 'This invitation has already been used. Sign in with your account.');
    if (row.status === 'expired' || row.is_expired) {
      await client.query(`UPDATE account_invitations SET status = 'expired' WHERE id = $1`, [row.id]);
      await client.query('COMMIT');
      throw new HttpError(410, 'INVITATION_EXPIRED', 'This invitation has expired. Ask the business administrator to resend it.');
    }
    await client.query(
      `INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`, [row.user_id, params.passwordHash],
    );
    await client.query(
      `UPDATE business_members SET status = 'active', deactivated_at = NULL WHERE id = (
         SELECT membership_id FROM account_invitations WHERE id = $1
       )`, [row.id],
    );
    await client.query(
      `UPDATE account_invitations SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP WHERE id = $1`, [row.id],
    );
    await recordAccountAudit(client, {
      businessId: row.business_id, actorUserId: row.user_id,
      action: 'account.invitation_accepted', targetType: 'account_invitation', targetId: row.id,
      requestId: params.requestId, metadata: { role: row.role, invitationType: row.invitation_type },
    });
    await client.query('COMMIT');
    return { email: row.email, displayName: row.display_name, businessId: row.business_id, role: row.role };
  } catch (error) {
    // An expired token was committed above so its lifecycle is recorded.
    if (!(error instanceof HttpError && error.code === 'INVITATION_EXPIRED')) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listBusinessAccountAudit(businessId: string) {
  const result = await postgresPool.query<{
    id: string; action: string; actor_user_id: string; actor_name: string; target_type: string;
    target_id: string | null; created_at: Date;
  }>(
    `SELECT e.id, e.action, e.actor_user_id, u.display_name AS actor_name,
       e.target_type, e.target_id, e.created_at
     FROM account_audit_events e JOIN users u ON u.id = e.actor_user_id
     WHERE e.business_id = $1 ORDER BY e.created_at DESC LIMIT 100`, [businessId],
  );
  return result.rows.map((row) => ({
    id: row.id, action: row.action, actorUserId: row.actor_user_id, actorName: row.actor_name,
    targetType: row.target_type, targetId: row.target_id, createdAt: row.created_at.toISOString(),
  }));
}

export async function listBusinessAccountInvitations(businessId: string) {
  const result = await postgresPool.query<InvitationRow>(
    `SELECT i.id, i.business_id, i.user_id, i.email, u.display_name, i.role,
       i.invitation_type, CASE WHEN i.status = 'pending' AND i.expires_at <= CURRENT_TIMESTAMP THEN 'expired' ELSE i.status END AS status,
       i.delivery_status, i.expires_at, i.accepted_at, i.revoked_at, i.created_at
     FROM account_invitations i JOIN users u ON u.id = i.user_id
     WHERE i.business_id = $1 ORDER BY i.created_at DESC, i.id DESC`, [businessId],
  );
  return result.rows.map(mapInvitation);
}

export async function listStaffAccounts(businessId: string) {
  const result = await postgresPool.query<{
    membership_id: string; user_id: string; email: string; display_name: string;
    role: BusinessRole; status: 'pending' | 'active' | 'inactive'; created_at: Date;
    activated_at: Date | null; invitation_id: string | null; invitation_status: InvitationStatus | null;
    invitation_delivery_status: InvitationDeliveryStatus | null; invitation_expires_at: Date | null;
  }>(
    `SELECT bm.id AS membership_id, u.id AS user_id, u.email, u.display_name,
       bm.role, bm.status, bm.created_at, MIN(i.accepted_at) AS activated_at,
       latest.id AS invitation_id, latest.status AS invitation_status,
       latest.delivery_status AS invitation_delivery_status, latest.expires_at AS invitation_expires_at
     FROM business_members bm
     JOIN users u ON u.id = bm.user_id
     LEFT JOIN account_invitations i ON i.membership_id = bm.id AND i.status = 'accepted'
     LEFT JOIN LATERAL (
       SELECT ai.id, ai.status, ai.delivery_status, ai.expires_at
       FROM account_invitations ai WHERE ai.membership_id = bm.id
       ORDER BY ai.created_at DESC LIMIT 1
     ) latest ON true
     WHERE bm.business_id = $1
     GROUP BY bm.id, u.id, latest.id, latest.status, latest.delivery_status, latest.expires_at
     ORDER BY bm.created_at ASC, bm.id ASC`, [businessId],
  );
  return result.rows.map((row) => ({
    membershipId: row.membership_id, userId: row.user_id, email: row.email,
    displayName: row.display_name, role: row.role, status: row.status,
    createdAt: row.created_at.toISOString(), activatedAt: row.activated_at?.toISOString() ?? null,
    invitation: row.invitation_id ? {
      id: row.invitation_id, email: row.email, status: row.invitation_status,
      deliveryStatus: row.invitation_delivery_status,
      expiresAt: row.invitation_expires_at?.toISOString() ?? null,
    } : null,
  }));
}

export async function listPlatformBusinessAccount(businessId: string) {
  const businessResult = await postgresPool.query<{
    id: string; name: string; status: string; created_at: Date; suspended_at: Date | null;
    owner_id: string | null; owner_name: string | null; owner_email: string | null;
  }>(
    `SELECT b.id, b.name, b.status, b.created_at, b.suspended_at,
       u.id AS owner_id, u.display_name AS owner_name, u.email AS owner_email
     FROM businesses b
     LEFT JOIN business_members bm ON bm.business_id = b.id AND bm.role = 'owner'
     LEFT JOIN users u ON u.id = bm.user_id
     WHERE b.id = $1 LIMIT 1`, [businessId],
  );
  const business = businessResult.rows[0];
  if (!business) return null;
  return {
    business: { id: business.id, name: business.name, status: business.status, createdAt: business.created_at.toISOString(), suspendedAt: business.suspended_at?.toISOString() ?? null },
    owner: business.owner_id ? { id: business.owner_id, displayName: business.owner_name, email: business.owner_email } : null,
  };
}

export function serializeInvitation(invitation: AccountInvitation) {
  return {
    id: invitation.id, businessId: invitation.businessId, userId: invitation.userId,
    email: invitation.email, displayName: invitation.displayName, role: invitation.role,
    invitationType: invitation.invitationType, status: invitation.status,
    deliveryStatus: invitation.deliveryStatus, expiresAt: invitation.expiresAt.toISOString(),
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    revokedAt: invitation.revokedAt?.toISOString() ?? null,
    createdAt: invitation.createdAt.toISOString(),
  };
}

