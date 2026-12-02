-- Mobile 04 (0040): append-only audit trail for staff changes to mobile app registrations.
-- platform_audit_logs (0034) requires a platform admin actor and approval_audit_events (0027) is
-- approval-specific, so tenant staff actions on mobile apps get their own tenant-scoped table.
-- Rows are written in the same transaction as the change they describe.

CREATE TABLE mobile_app_audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    actor_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    action text NOT NULL,
    -- Non-secret field changes only, e.g. {"name": {"from": "A", "to": "B"}}.
    changes jsonb NOT NULL DEFAULT '{}'::jsonb,
    request_id text NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Composite FK: an audit row can only reference an app of the same tenant.
    CONSTRAINT mobile_app_audit_events_app_fk
        FOREIGN KEY (business_id, mobile_app_id)
        REFERENCES mobile_apps (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_app_audit_events_action_valid CHECK (
        action IN ('mobile_app.created', 'mobile_app.updated', 'mobile_app.enabled', 'mobile_app.disabled')
    ),
    CONSTRAINT mobile_app_audit_events_changes_valid CHECK (
        jsonb_typeof(changes) = 'object' AND octet_length(changes::text) <= 32768
    ),
    CONSTRAINT mobile_app_audit_events_request_id_valid CHECK (
        request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 64
    )
);

CREATE INDEX mobile_app_audit_events_app_idx
    ON mobile_app_audit_events (business_id, mobile_app_id, created_at DESC);

-- Same fail-closed tenant policy as 0038. The tenant role may read and append, never rewrite.
ALTER TABLE mobile_app_audit_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mobile_app_audit_events ON mobile_app_audit_events
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT ON mobile_app_audit_events TO onussync_tenant_app;
