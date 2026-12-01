-- Phase 14 Step 14.02: Platform-admin identity, tenant lifecycle status, and platform audit logs
-- Platform-admin identity is strictly separate from business_members (tenant owner/operator roles).

ALTER TABLE businesses
    ADD COLUMN status text NOT NULL DEFAULT 'active',
    ADD COLUMN suspended_at timestamptz NULL,
    ADD COLUMN suspended_reason text NULL,
    ADD CONSTRAINT businesses_status_valid CHECK (status IN ('active', 'suspended')),
    ADD CONSTRAINT businesses_suspended_reason_valid CHECK (
        suspended_reason IS NULL OR (
            suspended_reason = btrim(suspended_reason)
            AND char_length(suspended_reason) BETWEEN 1 AND 500
            AND suspended_reason ~ '[^[:space:]]'
        )
    );

CREATE INDEX businesses_status_idx ON businesses (status);

CREATE TABLE platform_admins (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_admins_status_valid CHECK (status IN ('active', 'revoked'))
);

CREATE INDEX platform_admins_active_user_idx
    ON platform_admins (user_id) WHERE status = 'active';

CREATE TRIGGER platform_admins_set_updated_at
    BEFORE UPDATE ON platform_admins
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE platform_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_admin_id uuid NOT NULL REFERENCES platform_admins (id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id uuid NULL,
    reason text NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    request_id text NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_audit_logs_action_valid CHECK (
        action = btrim(action)
        AND char_length(action) BETWEEN 1 AND 100
        AND action ~ '[^[:space:]]'
    ),
    CONSTRAINT platform_audit_logs_target_type_valid CHECK (
        target_type = btrim(target_type)
        AND char_length(target_type) BETWEEN 1 AND 64
        AND target_type ~ '[^[:space:]]'
    ),
    CONSTRAINT platform_audit_logs_reason_valid CHECK (
        reason IS NULL OR (
            reason = btrim(reason)
            AND char_length(reason) BETWEEN 1 AND 500
            AND reason ~ '[^[:space:]]'
        )
    ),
    CONSTRAINT platform_audit_logs_metadata_valid CHECK (
        jsonb_typeof(metadata) = 'object'
    )
);

CREATE INDEX platform_audit_logs_created_at_idx
    ON platform_audit_logs (created_at DESC);

CREATE INDEX platform_audit_logs_target_idx
    ON platform_audit_logs (target_type, target_id, created_at DESC);

CREATE INDEX platform_audit_logs_admin_idx
    ON platform_audit_logs (platform_admin_id, created_at DESC);

-- Ensure the least-privilege tenant RLS role cannot access platform-level tables.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onussync_tenant_app') THEN
    REVOKE ALL ON TABLE platform_admins, platform_audit_logs FROM onussync_tenant_app;
  END IF;
END
$$;

