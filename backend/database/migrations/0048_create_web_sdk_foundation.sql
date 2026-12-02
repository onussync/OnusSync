-- Web SDK 01: database foundation for the @onus-sync/react Web SDK channel.
-- Adds web app registrations (with publicAppId and origin allowlists), web end users, and
-- rotating origin-bound web sessions, and extends conversations to support the `web` channel
-- owned by a web end user. Existing widget (visitor) and mobile channels remain untouched.
-- The tenant (business_id) is always resolved server-side from public_app_id, never client input.

-- A registered Web SDK app. public_app_id (wa_...) is a non-secret identifier embedded in browser
-- apps; the server resolves it to business_id, assistant, allowed_origins, and UI configuration.
CREATE TABLE web_apps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    assistant_id uuid NOT NULL,
    public_app_id text NOT NULL UNIQUE,
    name text NOT NULL,
    allowed_origins text[] NOT NULL,
    status text NOT NULL DEFAULT 'active',
    config jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT web_apps_business_id_unique UNIQUE (business_id, id),
    -- Composite FK: a web app can only bind an assistant of the same tenant.
    CONSTRAINT web_apps_business_assistant_fk
        FOREIGN KEY (business_id, assistant_id)
        REFERENCES assistants (business_id, id),
    CONSTRAINT web_apps_public_app_id_valid CHECK (public_app_id ~ '^wa_[A-Za-z0-9_-]{13,61}$'),
    CONSTRAINT web_apps_name_valid CHECK (
        name = btrim(name)
        AND char_length(name) BETWEEN 1 AND 120
        AND name ~ '[^[:space:]]'
    ),
    CONSTRAINT web_apps_allowed_origins_valid CHECK (
        cardinality(allowed_origins) BETWEEN 1 AND 10
        AND array_position(allowed_origins, NULL) IS NULL
    ),
    CONSTRAINT web_apps_status_valid CHECK (status IN ('active', 'disabled')),
    CONSTRAINT web_apps_config_valid CHECK (
        jsonb_typeof(config) = 'object' AND octet_length(config::text) <= 16384
    )
);

CREATE INDEX web_apps_business_idx
    ON web_apps (business_id, created_at DESC, id DESC);

CREATE TRIGGER web_apps_set_updated_at
    BEFORE UPDATE ON web_apps
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The browser end user using a tenant's web app. Anonymous users have no external_user_id.
-- Conversations are owned by web_end_users so history persists across rotating web sessions.
CREATE TABLE web_end_users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    web_app_id uuid NOT NULL,
    external_user_id text NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    last_seen_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT web_end_users_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT web_end_users_business_app_id_unique UNIQUE (business_id, web_app_id, id),
    CONSTRAINT web_end_users_app_fk
        FOREIGN KEY (business_id, web_app_id)
        REFERENCES web_apps (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT web_end_users_external_user_id_valid CHECK (
        external_user_id IS NULL OR external_user_id ~ '^[A-Za-z0-9._:-]{1,128}$'
    ),
    CONSTRAINT web_end_users_metadata_valid CHECK (
        jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096
    )
);

CREATE UNIQUE INDEX web_end_users_external_user_unique
    ON web_end_users (web_app_id, external_user_id)
    WHERE external_user_id IS NOT NULL;

CREATE INDEX web_end_users_business_app_idx
    ON web_end_users (business_id, web_app_id, created_at DESC);

CREATE TRIGGER web_end_users_set_updated_at
    BEFORE UPDATE ON web_end_users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One row per issued browser access/refresh token pair, bound to the origin that created it.
-- Tokens are opaque values (owa_ / owr_) stored only as SHA-256 hashes. Refresh rotation marks
-- the old row rotated_at and inserts a new row in the same family_id; reuse revokes the family.
CREATE TABLE web_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    web_app_id uuid NOT NULL,
    web_end_user_id uuid NOT NULL,
    family_id uuid NOT NULL,
    access_token_hash text NOT NULL UNIQUE,
    refresh_token_hash text NOT NULL UNIQUE,
    origin text NOT NULL,
    access_expires_at timestamptz NOT NULL,
    refresh_expires_at timestamptz NOT NULL,
    rotated_at timestamptz NULL,
    revoked_at timestamptz NULL,
    revoke_reason text NULL,
    refresh_operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
    refresh_replay_until timestamptz NULL,
    refresh_replay_ciphertext text NULL,
    last_used_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT web_sessions_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT web_sessions_refresh_operation_id_unique UNIQUE (refresh_operation_id),
    CONSTRAINT web_sessions_app_fk
        FOREIGN KEY (business_id, web_app_id)
        REFERENCES web_apps (business_id, id)
        ON DELETE CASCADE,
    -- End user must belong to the same app and tenant as the session.
    CONSTRAINT web_sessions_end_user_fk
        FOREIGN KEY (business_id, web_app_id, web_end_user_id)
        REFERENCES web_end_users (business_id, web_app_id, id)
        ON DELETE CASCADE,
    CONSTRAINT web_sessions_access_token_hash_valid CHECK (access_token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT web_sessions_refresh_token_hash_valid CHECK (refresh_token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT web_sessions_token_hashes_distinct CHECK (access_token_hash <> refresh_token_hash),
    CONSTRAINT web_sessions_origin_valid CHECK (
        origin = btrim(origin)
        AND char_length(origin) BETWEEN 8 AND 255
        AND origin ~ '^https?://'
    ),
    CONSTRAINT web_sessions_access_expiry_valid CHECK (access_expires_at > created_at),
    CONSTRAINT web_sessions_refresh_expiry_valid CHECK (refresh_expires_at >= access_expires_at),
    CONSTRAINT web_sessions_rotated_valid CHECK (rotated_at IS NULL OR rotated_at >= created_at),
    CONSTRAINT web_sessions_revoke_reason_valid CHECK (
        revoke_reason IS NULL
        OR revoke_reason IN ('logout', 'refresh_reuse', 'origin_revoked', 'app_disabled', 'admin')
    ),
    CONSTRAINT web_sessions_revoked_consistent CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
    CONSTRAINT web_sessions_refresh_replay_consistent CHECK (
        (refresh_replay_until IS NULL) = (refresh_replay_ciphertext IS NULL)
        AND (refresh_replay_until IS NULL OR rotated_at IS NOT NULL)
    )
);

-- At most one live (not rotated, not revoked) token pair per family.
CREATE UNIQUE INDEX web_sessions_family_live_unique
    ON web_sessions (family_id)
    WHERE rotated_at IS NULL AND revoked_at IS NULL;

CREATE INDEX web_sessions_family_idx
    ON web_sessions (business_id, family_id);

CREATE INDEX web_sessions_end_user_idx
    ON web_sessions (business_id, web_end_user_id);

CREATE INDEX web_sessions_app_created_idx
    ON web_sessions (web_app_id, created_at DESC);

CREATE INDEX web_sessions_refresh_expires_idx
    ON web_sessions (refresh_expires_at);

-- Web SDK conversations reuse the existing conversation tables and AI turn core.
ALTER TABLE conversations
    DROP CONSTRAINT conversations_channel_valid,
    ADD CONSTRAINT conversations_channel_valid CHECK (channel IN ('playground', 'visitor', 'mobile', 'web'));

ALTER TABLE conversations
    ADD COLUMN web_end_user_id uuid NULL;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_web_end_user_fk
        FOREIGN KEY (business_id, web_end_user_id)
        REFERENCES web_end_users (business_id, id);

ALTER TABLE conversations
    ADD CONSTRAINT conversations_web_owner_valid CHECK (
        (channel = 'web') = (web_end_user_id IS NOT NULL)
    );

CREATE INDEX conversations_web_end_user_idx
    ON conversations (business_id, web_end_user_id)
    WHERE web_end_user_id IS NOT NULL;

-- Fail-closed tenant RLS policies consistent with 0032 and 0038.
ALTER TABLE web_apps ENABLE ROW LEVEL SECURITY;
ALTER TABLE web_end_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE web_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_web_apps ON web_apps
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_web_end_users ON web_end_users
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

CREATE POLICY tenant_isolation_web_sessions ON web_sessions
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE
    ON web_apps, web_end_users, web_sessions
    TO onussync_tenant_app;
