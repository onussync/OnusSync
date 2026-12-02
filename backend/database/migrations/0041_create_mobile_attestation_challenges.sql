-- Mobile 05 (0041): Android installation registration and attestation.
-- Adds single-use, short-lived registration challenges, installation metadata on mobile_devices,
-- and the audit actions for device registration. 0038 and 0040 are applied and are not modified.
-- The tenant is never client-supplied: a challenge row copies business_id from the mobile app that
-- public_app_id resolved to.

CREATE TABLE mobile_attestation_challenges (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    purpose text NOT NULL DEFAULT 'installation_registration',
    -- SHA-256 of the random challenge value. The raw challenge is returned once and never stored,
    -- so a database read cannot be used to answer a live challenge.
    challenge_hash text NOT NULL UNIQUE,
    -- The public key the device claims; proof of possession must be signed by exactly this key,
    -- so the key cannot be swapped between the challenge and the registration step.
    public_key text NOT NULL,
    public_key_algorithm text NOT NULL,
    public_key_fingerprint text NOT NULL,
    android_package_name text NOT NULL,
    expires_at timestamptz NOT NULL,
    -- Set atomically by the registration step; a non-null value means the challenge is spent.
    consumed_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_attestation_challenges_app_fk
        FOREIGN KEY (business_id, mobile_app_id)
        REFERENCES mobile_apps (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_attestation_challenges_purpose_valid CHECK (purpose IN ('installation_registration')),
    CONSTRAINT mobile_attestation_challenges_hash_valid CHECK (challenge_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_attestation_challenges_public_key_valid CHECK (
        char_length(public_key) BETWEEN 40 AND 1024
        AND public_key ~ '^[A-Za-z0-9+/]+={0,2}$'
    ),
    CONSTRAINT mobile_attestation_challenges_algorithm_valid CHECK (public_key_algorithm IN ('ecdsa-p256')),
    CONSTRAINT mobile_attestation_challenges_fingerprint_valid CHECK (public_key_fingerprint ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_attestation_challenges_package_valid CHECK (
        char_length(android_package_name) BETWEEN 3 AND 255
        AND android_package_name ~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
    ),
    CONSTRAINT mobile_attestation_challenges_expiry_valid CHECK (expires_at > created_at),
    CONSTRAINT mobile_attestation_challenges_consumed_valid CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

-- Per-app hourly issuance cap and opportunistic cleanup of expired rows.
CREATE INDEX mobile_attestation_challenges_app_created_idx
    ON mobile_attestation_challenges (mobile_app_id, created_at DESC);

ALTER TABLE mobile_attestation_challenges ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mobile_attestation_challenges ON mobile_attestation_challenges
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON mobile_attestation_challenges TO onussync_tenant_app;

-- Installation facts reported by the SDK at registration. Non-secret and allowlisted by the Node.js
-- layer; they are informational and never used for an authorization decision.
ALTER TABLE mobile_devices
    ADD COLUMN android_package_name text NULL,
    ADD COLUMN installation_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE mobile_devices
    ADD CONSTRAINT mobile_devices_android_package_name_valid CHECK (
        android_package_name IS NULL OR (
            char_length(android_package_name) BETWEEN 3 AND 255
            AND android_package_name ~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
        )
    ),
    ADD CONSTRAINT mobile_devices_installation_metadata_valid CHECK (
        jsonb_typeof(installation_metadata) = 'object' AND octet_length(installation_metadata::text) <= 2048
    );

-- Device registration events share the tenant audit trail from 0040. The action list is replaced
-- by a new, wider constraint (a forward change; 0040 itself is untouched).
ALTER TABLE mobile_app_audit_events DROP CONSTRAINT mobile_app_audit_events_action_valid;
ALTER TABLE mobile_app_audit_events
    ADD CONSTRAINT mobile_app_audit_events_action_valid CHECK (
        action IN (
            'mobile_app.created', 'mobile_app.updated', 'mobile_app.enabled', 'mobile_app.disabled',
            'mobile_device.registered', 'mobile_device.reregistered', 'mobile_device.registration_rejected'
        )
    );
