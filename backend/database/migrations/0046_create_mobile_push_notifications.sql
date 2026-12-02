-- Mobile 11: Android push notifications (FCM) and human-handoff reply delivery.
-- 0038-0045 are applied and are not modified. This migration adds:
--   1. mobile_push_tokens: at most one FCM registration token per verified device, with the
--      notification preferences the device chose.
--   2. mobile_push_deliveries: a per-device outbox row for every notification event, written by the
--      business change and drained by a leased worker (the same pattern as webhook_deliveries, so
--      there is no second queue system). The unique event key makes a retried producer a no-op.
--   3. Audit actions for token lifecycle events (a wider constraint replaces the 0044 one).
-- Tokens and payloads: the table stores the FCM token (needed to send) but nothing a notification
-- shows. Deliveries reference conversations by ID only; no message text is ever copied here.

CREATE TABLE mobile_push_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    mobile_device_id uuid NOT NULL,
    fcm_token text NOT NULL,
    -- SHA-256 of fcm_token: unique lookup that never indexes the token itself.
    fcm_token_hash text NOT NULL,
    notify_handoff_replies boolean NOT NULL DEFAULT true,
    notify_handoff_status boolean NOT NULL DEFAULT true,
    notify_conversation_updates boolean NOT NULL DEFAULT true,
    app_version_name text NULL,
    last_registered_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_sent_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_push_tokens_business_id_unique UNIQUE (business_id, id),
    -- Composite FK: the device belongs to the same app and tenant as the token.
    CONSTRAINT mobile_push_tokens_device_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_device_id)
        REFERENCES mobile_devices (business_id, mobile_app_id, id)
        ON DELETE CASCADE,
    -- One registration per device (rotation replaces the token in place).
    CONSTRAINT mobile_push_tokens_device_unique UNIQUE (mobile_device_id),
    -- A token identifies one install: it can never be attached to two devices.
    CONSTRAINT mobile_push_tokens_hash_unique UNIQUE (fcm_token_hash),
    CONSTRAINT mobile_push_tokens_token_valid CHECK (
        char_length(fcm_token) BETWEEN 20 AND 4096 AND fcm_token ~ '^[A-Za-z0-9_:.-]+$'
    ),
    CONSTRAINT mobile_push_tokens_hash_valid CHECK (fcm_token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_push_tokens_app_version_valid CHECK (
        app_version_name IS NULL OR char_length(app_version_name) BETWEEN 1 AND 64
    )
);

CREATE INDEX mobile_push_tokens_app_idx ON mobile_push_tokens (business_id, mobile_app_id);

CREATE TRIGGER mobile_push_tokens_set_updated_at
    BEFORE UPDATE ON mobile_push_tokens
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE mobile_push_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    mobile_device_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    event_type text NOT NULL,
    -- Identifies the business fact, e.g. "message:<id>" or "status:<handoff id>:accepted".
    event_key text NOT NULL,
    status text NOT NULL DEFAULT 'queued',
    attempt_count integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lease_token uuid NULL,
    leased_by text NULL,
    lease_expires_at timestamptz NULL,
    last_error_code text NULL,
    sent_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_push_deliveries_device_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_device_id)
        REFERENCES mobile_devices (business_id, mobile_app_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_push_deliveries_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES conversations (business_id, id)
        ON DELETE CASCADE,
    -- The duplicate-event guard: one delivery per device per business fact.
    CONSTRAINT mobile_push_deliveries_event_unique UNIQUE (mobile_device_id, event_key),
    CONSTRAINT mobile_push_deliveries_event_type_valid CHECK (
        event_type IN ('handoff_reply', 'handoff_status', 'conversation_update')
    ),
    CONSTRAINT mobile_push_deliveries_event_key_valid CHECK (char_length(event_key) BETWEEN 1 AND 160),
    CONSTRAINT mobile_push_deliveries_status_valid CHECK (
        status IN ('queued', 'leased', 'sent', 'failed', 'skipped')
    ),
    CONSTRAINT mobile_push_deliveries_attempts_valid CHECK (
        max_attempts BETWEEN 1 AND 10 AND attempt_count BETWEEN 0 AND max_attempts
    ),
    CONSTRAINT mobile_push_deliveries_error_code_valid CHECK (
        last_error_code IS NULL OR last_error_code ~ '^[a-z_]{1,64}$'
    ),
    CONSTRAINT mobile_push_deliveries_lease_valid CHECK (
        (status = 'leased') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    )
);

-- Worker claim scan.
CREATE INDEX mobile_push_deliveries_claim_idx
    ON mobile_push_deliveries (next_attempt_at)
    WHERE status IN ('queued', 'leased');

CREATE INDEX mobile_push_deliveries_device_idx
    ON mobile_push_deliveries (business_id, mobile_device_id, created_at DESC);

CREATE TRIGGER mobile_push_deliveries_set_updated_at
    BEFORE UPDATE ON mobile_push_deliveries
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE mobile_push_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_push_deliveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mobile_push_tokens ON mobile_push_tokens
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_mobile_push_deliveries ON mobile_push_deliveries
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE
    ON mobile_push_tokens, mobile_push_deliveries
    TO onussync_tenant_app;

-- Audit actions (forward replacement of the 0044 constraint; 0044 is untouched).
ALTER TABLE mobile_app_audit_events DROP CONSTRAINT mobile_app_audit_events_action_valid;
ALTER TABLE mobile_app_audit_events
    ADD CONSTRAINT mobile_app_audit_events_action_valid CHECK (
        action IN (
            'mobile_app.created', 'mobile_app.updated', 'mobile_app.enabled', 'mobile_app.disabled',
            'mobile_device.registered', 'mobile_device.reregistered', 'mobile_device.registration_rejected',
            'mobile_session.created', 'mobile_session.auth_rejected', 'mobile_session.refreshed',
            'mobile_session.refresh_reuse_detected', 'mobile_session.revoked', 'mobile_device.revoked',
            'mobile_identity_key.created', 'mobile_identity_key.revoked',
            'mobile_customer.linked', 'mobile_customer.unlinked', 'mobile_customer.link_rejected',
            'mobile_push_token.registered', 'mobile_push_token.rotated', 'mobile_push_token.updated',
            'mobile_push_token.removed', 'mobile_push_token.invalidated'
        )
    );
