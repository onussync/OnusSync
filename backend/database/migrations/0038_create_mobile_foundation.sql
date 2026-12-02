-- Mobile 03: database foundation for the Android (React Native) SDK channel.
-- Adds mobile app registrations, device public keys, mobile end users, and rotating mobile
-- sessions, and lets the existing conversations table carry a `mobile` channel owned by a mobile
-- end user. There is no second conversation, AI, subscription, or usage system: mobile turns use
-- the same conversations/conversation_messages tables, and AI usage is metered per business in
-- tenant_ai_usage_periods (0037) against the plan in tenant_subscriptions (0035).
-- The tenant (business_id) is always resolved server-side from public_app_id, never from client input.

-- A registered Android app. public_app_id is a non-secret identifier embedded in the app build;
-- the server resolves it to business_id, assistant, and configuration.
CREATE TABLE mobile_apps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    assistant_id uuid NOT NULL,
    public_app_id text NOT NULL UNIQUE,
    name text NOT NULL,
    android_package_name text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    config jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_apps_business_id_unique UNIQUE (business_id, id),
    -- One registration per Android package within a tenant.
    CONSTRAINT mobile_apps_business_package_unique UNIQUE (business_id, android_package_name),
    -- Composite FK: an app can only bind an assistant of the same tenant.
    CONSTRAINT mobile_apps_business_assistant_fk
        FOREIGN KEY (business_id, assistant_id)
        REFERENCES assistants (business_id, id),
    CONSTRAINT mobile_apps_public_app_id_valid CHECK (public_app_id ~ '^[A-Za-z0-9_-]{16,64}$'),
    CONSTRAINT mobile_apps_name_valid CHECK (
        name = btrim(name)
        AND char_length(name) BETWEEN 1 AND 120
        AND name ~ '[^[:space:]]'
    ),
    -- Java/Android application ID: at least two dot-separated segments, each starting with a letter.
    CONSTRAINT mobile_apps_android_package_name_valid CHECK (
        char_length(android_package_name) BETWEEN 3 AND 255
        AND android_package_name ~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
    ),
    CONSTRAINT mobile_apps_status_valid CHECK (status IN ('active', 'disabled')),
    CONSTRAINT mobile_apps_config_valid CHECK (
        jsonb_typeof(config) = 'object' AND octet_length(config::text) <= 16384
    )
);

CREATE INDEX mobile_apps_business_idx
    ON mobile_apps (business_id, created_at DESC, id DESC);

CREATE TRIGGER mobile_apps_set_updated_at
    BEFORE UPDATE ON mobile_apps
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A device install, identified by a device-generated key pair. Only the public key (base64
-- SubjectPublicKeyInfo DER) and its SHA-256 fingerprint are stored; the private key never leaves
-- the device's keystore. The base64-only CHECK also rejects PEM blocks such as "PRIVATE KEY".
CREATE TABLE mobile_devices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    public_key text NOT NULL,
    public_key_algorithm text NOT NULL,
    public_key_fingerprint text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    integrity_status text NOT NULL DEFAULT 'unverified',
    integrity_checked_at timestamptz NULL,
    revoked_at timestamptz NULL,
    last_seen_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_devices_business_id_unique UNIQUE (business_id, id),
    -- Lets sessions prove their device belongs to the same app and tenant.
    CONSTRAINT mobile_devices_business_app_id_unique UNIQUE (business_id, mobile_app_id, id),
    -- The same public key cannot be registered twice for one app.
    CONSTRAINT mobile_devices_app_fingerprint_unique UNIQUE (mobile_app_id, public_key_fingerprint),
    CONSTRAINT mobile_devices_app_fk
        FOREIGN KEY (business_id, mobile_app_id)
        REFERENCES mobile_apps (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_devices_public_key_valid CHECK (
        char_length(public_key) BETWEEN 40 AND 1024
        AND public_key ~ '^[A-Za-z0-9+/]+={0,2}$'
    ),
    CONSTRAINT mobile_devices_public_key_algorithm_valid CHECK (
        public_key_algorithm IN ('ecdsa-p256', 'ed25519')
    ),
    CONSTRAINT mobile_devices_public_key_fingerprint_valid CHECK (
        public_key_fingerprint ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT mobile_devices_status_valid CHECK (status IN ('active', 'revoked')),
    CONSTRAINT mobile_devices_revoked_consistent CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
    CONSTRAINT mobile_devices_integrity_status_valid CHECK (
        integrity_status IN ('unverified', 'passed', 'failed')
    ),
    CONSTRAINT mobile_devices_integrity_checked_consistent CHECK (
        (integrity_status = 'unverified') = (integrity_checked_at IS NULL)
    )
);

CREATE INDEX mobile_devices_business_app_idx
    ON mobile_devices (business_id, mobile_app_id, created_at DESC);

CREATE TRIGGER mobile_devices_set_updated_at
    BEFORE UPDATE ON mobile_devices
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The customer using a tenant's app. Anonymous users have no external_user_id. The optional
-- external_user_id is an opaque, business-supplied identifier (its charset excludes '@' and
-- whitespace, so plain email addresses are rejected). metadata is small, non-PII, and allowlisted
-- by the Node.js layer.
CREATE TABLE mobile_end_users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    external_user_id text NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    last_seen_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_end_users_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT mobile_end_users_business_app_id_unique UNIQUE (business_id, mobile_app_id, id),
    CONSTRAINT mobile_end_users_app_fk
        FOREIGN KEY (business_id, mobile_app_id)
        REFERENCES mobile_apps (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_end_users_external_user_id_valid CHECK (
        external_user_id IS NULL OR external_user_id ~ '^[A-Za-z0-9._:-]{1,128}$'
    ),
    CONSTRAINT mobile_end_users_metadata_valid CHECK (
        jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096
    )
);

-- One end-user record per external identity within an app; anonymous rows are unconstrained.
CREATE UNIQUE INDEX mobile_end_users_external_user_unique
    ON mobile_end_users (mobile_app_id, external_user_id)
    WHERE external_user_id IS NOT NULL;

CREATE INDEX mobile_end_users_business_app_idx
    ON mobile_end_users (business_id, mobile_app_id, created_at DESC);

CREATE TRIGGER mobile_end_users_set_updated_at
    BEFORE UPDATE ON mobile_end_users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One row per issued access/refresh token pair. Tokens are opaque bearer values stored only as
-- SHA-256 hashes. Refresh rotation marks the old row rotated_at and inserts a new row in the same
-- family_id. Presenting a refresh token whose row is already rotated is reuse: the service then
-- revokes every row in the family (revoke_reason = 'refresh_reuse').
CREATE TABLE mobile_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    mobile_app_id uuid NOT NULL,
    mobile_device_id uuid NOT NULL,
    mobile_end_user_id uuid NOT NULL,
    family_id uuid NOT NULL,
    access_token_hash text NOT NULL UNIQUE,
    refresh_token_hash text NOT NULL UNIQUE,
    access_expires_at timestamptz NOT NULL,
    refresh_expires_at timestamptz NOT NULL,
    rotated_at timestamptz NULL,
    revoked_at timestamptz NULL,
    revoke_reason text NULL,
    last_used_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mobile_sessions_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT mobile_sessions_app_fk
        FOREIGN KEY (business_id, mobile_app_id)
        REFERENCES mobile_apps (business_id, id)
        ON DELETE CASCADE,
    -- Device and end user must belong to the same app and tenant as the session.
    CONSTRAINT mobile_sessions_device_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_device_id)
        REFERENCES mobile_devices (business_id, mobile_app_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_sessions_end_user_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_end_user_id)
        REFERENCES mobile_end_users (business_id, mobile_app_id, id)
        ON DELETE CASCADE,
    CONSTRAINT mobile_sessions_access_token_hash_valid CHECK (access_token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_sessions_refresh_token_hash_valid CHECK (refresh_token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT mobile_sessions_token_hashes_distinct CHECK (access_token_hash <> refresh_token_hash),
    CONSTRAINT mobile_sessions_access_expiry_valid CHECK (access_expires_at > created_at),
    CONSTRAINT mobile_sessions_refresh_expiry_valid CHECK (refresh_expires_at >= access_expires_at),
    CONSTRAINT mobile_sessions_rotated_valid CHECK (rotated_at IS NULL OR rotated_at >= created_at),
    CONSTRAINT mobile_sessions_revoke_reason_valid CHECK (
        revoke_reason IS NULL
        OR revoke_reason IN ('logout', 'refresh_reuse', 'device_revoked', 'app_disabled', 'admin')
    ),
    CONSTRAINT mobile_sessions_revoked_consistent CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);

-- At most one live (not rotated, not revoked) token pair per family: a concurrent double rotation
-- of the same refresh token cannot fork the family.
CREATE UNIQUE INDEX mobile_sessions_family_live_unique
    ON mobile_sessions (family_id)
    WHERE rotated_at IS NULL AND revoked_at IS NULL;

-- Family-wide revocation on refresh-token reuse.
CREATE INDEX mobile_sessions_family_idx
    ON mobile_sessions (business_id, family_id);

-- Revoke all sessions of a device or end user.
CREATE INDEX mobile_sessions_device_idx
    ON mobile_sessions (business_id, mobile_device_id);

CREATE INDEX mobile_sessions_end_user_idx
    ON mobile_sessions (business_id, mobile_end_user_id);

-- Expired-session cleanup.
CREATE INDEX mobile_sessions_refresh_expires_idx
    ON mobile_sessions (refresh_expires_at);

-- Mobile conversations reuse the existing conversation tables and AI turn core. They are owned by
-- the stable mobile end user (not a session, because sessions rotate).
ALTER TABLE conversations
    DROP CONSTRAINT conversations_channel_valid,
    ADD CONSTRAINT conversations_channel_valid CHECK (channel IN ('playground', 'visitor', 'mobile'));

ALTER TABLE conversations
    ADD COLUMN mobile_end_user_id uuid NULL;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_mobile_end_user_fk
        FOREIGN KEY (business_id, mobile_end_user_id)
        REFERENCES mobile_end_users (business_id, id);

-- A mobile conversation always has a mobile owner, and only mobile conversations have one.
ALTER TABLE conversations
    ADD CONSTRAINT conversations_mobile_owner_valid CHECK (
        (channel = 'mobile') = (mobile_end_user_id IS NOT NULL)
    );

CREATE INDEX conversations_mobile_end_user_idx
    ON conversations (business_id, mobile_end_user_id)
    WHERE mobile_end_user_id IS NOT NULL;

-- Same fail-closed tenant policy as 0032/0037, so the tables are covered once runtime RLS is adopted.
ALTER TABLE mobile_apps ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_end_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_mobile_apps ON mobile_apps
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_mobile_devices ON mobile_devices
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_mobile_end_users ON mobile_end_users
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_mobile_sessions ON mobile_sessions
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE
    ON mobile_apps, mobile_devices, mobile_end_users, mobile_sessions
    TO onussync_tenant_app;
