-- Account onboarding: invitations, membership lifecycle, and account-management audit history.

ALTER TABLE business_members
    ADD COLUMN status text NOT NULL DEFAULT 'active',
    ADD COLUMN deactivated_at timestamptz NULL,
    ADD CONSTRAINT business_members_status_valid CHECK (status IN ('pending', 'active', 'inactive'));

CREATE INDEX business_members_business_status_idx
    ON business_members (business_id, status, created_at);

CREATE TABLE account_invitations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    membership_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email text NOT NULL,
    role text NOT NULL,
    invitation_type text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'pending',
    delivery_status text NOT NULL DEFAULT 'pending',
    expires_at timestamptz NOT NULL,
    accepted_at timestamptz NULL,
    revoked_at timestamptz NULL,
    invited_by_user_id uuid NULL REFERENCES users (id) ON DELETE RESTRICT,
    invited_by_platform_admin_id uuid NULL REFERENCES platform_admins (id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT account_invitations_membership_fk
        FOREIGN KEY (business_id, membership_id)
        REFERENCES business_members (business_id, id) ON DELETE CASCADE,
    CONSTRAINT account_invitations_token_hash_valid CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT account_invitations_email_valid CHECK (
        email = lower(btrim(email))
        AND char_length(email) BETWEEN 3 AND 254
        AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
    ),
    CONSTRAINT account_invitations_role_valid CHECK (role IN ('owner', 'operator')),
    CONSTRAINT account_invitations_type_valid CHECK (
        invitation_type IN ('business_owner', 'staff')
        AND ((invitation_type = 'business_owner' AND role = 'owner' AND invited_by_platform_admin_id IS NOT NULL AND invited_by_user_id IS NULL)
          OR (invitation_type = 'staff' AND role = 'operator' AND invited_by_user_id IS NOT NULL AND invited_by_platform_admin_id IS NULL))
    ),
    CONSTRAINT account_invitations_status_valid CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
    CONSTRAINT account_invitations_delivery_status_valid CHECK (delivery_status IN ('pending', 'sent', 'failed'))
);

CREATE UNIQUE INDEX account_invitations_one_pending_per_membership_idx
    ON account_invitations (membership_id) WHERE status = 'pending';
CREATE INDEX account_invitations_business_created_idx
    ON account_invitations (business_id, created_at DESC);
CREATE INDEX account_invitations_email_status_idx
    ON account_invitations (lower(email), status);

CREATE TABLE account_audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NULL REFERENCES businesses (id) ON DELETE SET NULL,
    actor_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id uuid NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    request_id text NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT account_audit_events_action_valid CHECK (
        action = btrim(action) AND char_length(action) BETWEEN 1 AND 100 AND action ~ '[^[:space:]]'
    ),
    CONSTRAINT account_audit_events_target_type_valid CHECK (
        target_type = btrim(target_type) AND char_length(target_type) BETWEEN 1 AND 64 AND target_type ~ '[^[:space:]]'
    ),
    CONSTRAINT account_audit_events_metadata_valid CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX account_audit_events_business_created_idx
    ON account_audit_events (business_id, created_at DESC);
CREATE INDEX account_audit_events_target_idx
    ON account_audit_events (target_type, target_id, created_at DESC);

CREATE TRIGGER account_invitations_set_updated_at
    BEFORE UPDATE ON account_invitations
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
