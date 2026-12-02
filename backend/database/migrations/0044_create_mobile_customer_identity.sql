-- Mobile 08 (0044): optional, verified customer identity for mobile end users.
-- Reused unchanged from 0038/0042: mobile_end_users.external_user_id (the tenant's opaque customer
-- ID; already unique per app and already rejecting '@' and whitespace), mobile_devices.mobile_end_user_id
-- (the end user a device acts as), mobile_sessions.mobile_end_user_id, and conversations ownership by
-- mobile_end_user_id. Linking a device to a customer therefore needs no change to those tables.
-- This migration only adds what verification lacks:
--   1. Public keys the business registers per app. The business backend signs a short-lived identity
--      assertion with the matching private key, which never reaches OnusSync (no shared secret to leak).
--   2. Single-use nonces bound to one device. An assertion must contain the nonce issued to the
--      device presenting it, so a stolen assertion cannot link any other device.
--   3. Audit actions for key management and identity linking/unlinking.
-- 0038-0043 are applied and are not modified.

CREATE TABLE mobile_identity_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    -- The `kid` the business puts in its assertion header; unique within the app, never reused.
    key_id text NOT NULL,
    algorithm text NOT NULL,
    -- base64 SubjectPublicKeyInfo DER. Only public keys are stored; the base64-only CHECK also
    -- rejects PEM blocks such as "PRIVATE KEY".
    public_key text NOT NULL,
    public_key_fingerprint text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_identity_keys_app_fk
        FOREIGN KEY (business_id, mobile_app_id)
        REFERENCES mobile_apps (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_identity_keys_app_key_id_unique UNIQUE (mobile_app_id, key_id),
    CONSTRAINT mobile_identity_keys_key_id_valid CHECK (key_id ~ '^[A-Za-z0-9._-]{1,64}$'),
    CONSTRAINT mobile_identity_keys_algorithm_valid CHECK (algorithm IN ('ES256', 'EdDSA')),
    CONSTRAINT mobile_identity_keys_public_key_valid CHECK (
        char_length(public_key) BETWEEN 40 AND 1024
        AND public_key ~ '^[A-Za-z0-9+/]+={0,2}$'
    ),
    CONSTRAINT mobile_identity_keys_fingerprint_valid CHECK (public_key_fingerprint ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_identity_keys_status_valid CHECK (status IN ('active', 'revoked')),
    CONSTRAINT mobile_identity_keys_revoked_consistent CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE INDEX mobile_identity_keys_app_idx
    ON mobile_identity_keys (business_id, mobile_app_id, created_at DESC);

CREATE TABLE mobile_identity_nonces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    mobile_device_id uuid NOT NULL,
    -- SHA-256 of the random nonce; the raw value is returned once and never stored.
    nonce_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- The composite FK keeps the nonce on a device of the same tenant and app.
    CONSTRAINT mobile_identity_nonces_device_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_device_id)
        REFERENCES mobile_devices (business_id, mobile_app_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_identity_nonces_hash_valid CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_identity_nonces_expiry_valid CHECK (expires_at > created_at),
    CONSTRAINT mobile_identity_nonces_consumed_valid CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

-- Per-device issuance cap and opportunistic cleanup of expired rows.
CREATE INDEX mobile_identity_nonces_device_created_idx
    ON mobile_identity_nonces (business_id, mobile_device_id, created_at DESC);

-- Same fail-closed tenant policy as 0038 for the new tenant tables.
ALTER TABLE mobile_identity_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_identity_nonces ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mobile_identity_keys ON mobile_identity_keys
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_mobile_identity_nonces ON mobile_identity_nonces
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON mobile_identity_keys, mobile_identity_nonces TO onussync_tenant_app;

-- Audit actions: a wider constraint replaces the 0042 one (a forward change; 0042 is untouched).
ALTER TABLE mobile_app_audit_events DROP CONSTRAINT mobile_app_audit_events_action_valid;
ALTER TABLE mobile_app_audit_events
    ADD CONSTRAINT mobile_app_audit_events_action_valid CHECK (
        action IN (
            'mobile_app.created', 'mobile_app.updated', 'mobile_app.enabled', 'mobile_app.disabled',
            'mobile_device.registered', 'mobile_device.reregistered', 'mobile_device.registration_rejected',
            'mobile_session.created', 'mobile_session.auth_rejected', 'mobile_session.refreshed',
            'mobile_session.refresh_reuse_detected', 'mobile_session.revoked', 'mobile_device.revoked',
            'mobile_identity_key.created', 'mobile_identity_key.revoked',
            'mobile_customer.linked', 'mobile_customer.unlinked', 'mobile_customer.link_rejected'
        )
    );
