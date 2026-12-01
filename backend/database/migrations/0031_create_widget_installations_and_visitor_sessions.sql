-- Step 12.01: widget installations, scoped visitor sessions, and visitor conversation ownership.

-- An installation maps a public (non-secret) identifier to a server-controlled tenant/assistant
-- configuration and an origin allowlist. Origins are normalized and validated by Node.js.
CREATE TABLE widget_installations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    assistant_id uuid NOT NULL,
    name text NOT NULL,
    allowed_origins text[] NOT NULL,
    status text NOT NULL DEFAULT 'active',
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT widget_installations_business_id_unique UNIQUE (business_id, id),
    -- Composite FK: an installation can only bind an assistant of the same tenant.
    CONSTRAINT widget_installations_business_assistant_fk
        FOREIGN KEY (business_id, assistant_id)
        REFERENCES assistants (business_id, id),
    CONSTRAINT widget_installations_name_valid CHECK (
        name = btrim(name) AND char_length(name) BETWEEN 1 AND 120
    ),
    CONSTRAINT widget_installations_allowed_origins_valid CHECK (
        cardinality(allowed_origins) BETWEEN 1 AND 10
        AND array_position(allowed_origins, NULL) IS NULL
    ),
    CONSTRAINT widget_installations_status_valid CHECK (status IN ('active', 'disabled'))
);

CREATE INDEX widget_installations_business_idx
    ON widget_installations (business_id, created_at DESC, id DESC);

CREATE TRIGGER widget_installations_set_updated_at
    BEFORE UPDATE ON widget_installations
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A visitor session is a short-lived opaque bearer token (stored only as a SHA-256 hash)
-- bound to one installation and the browser origin that created it. The counters enforce
-- per-session conversation and turn quotas atomically.
CREATE TABLE visitor_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    token_hash text NOT NULL UNIQUE,
    origin text NOT NULL,
    conversation_count integer NOT NULL DEFAULT 0,
    turn_count integer NOT NULL DEFAULT 0,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT visitor_sessions_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT visitor_sessions_installation_fk
        FOREIGN KEY (business_id, installation_id)
        REFERENCES widget_installations (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT visitor_sessions_token_hash_valid CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT visitor_sessions_origin_valid CHECK (
        origin = btrim(origin)
        AND char_length(origin) BETWEEN 8 AND 255
        AND origin ~ '^https?://'
    ),
    CONSTRAINT visitor_sessions_counts_valid CHECK (conversation_count >= 0 AND turn_count >= 0),
    CONSTRAINT visitor_sessions_expiry_valid CHECK (expires_at > created_at)
);

-- Supports the per-installation hourly session quota.
CREATE INDEX visitor_sessions_installation_created_idx
    ON visitor_sessions (installation_id, created_at DESC);

-- Visitor conversations are owned by exactly the visitor session that created them.
ALTER TABLE conversations
    ADD COLUMN visitor_session_id uuid NULL;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_visitor_session_fk
        FOREIGN KEY (business_id, visitor_session_id)
        REFERENCES visitor_sessions (business_id, id);

ALTER TABLE conversations
    ADD CONSTRAINT conversations_visitor_session_channel_valid CHECK (
        visitor_session_id IS NULL OR channel = 'visitor'
    );

CREATE INDEX conversations_visitor_session_idx
    ON conversations (business_id, visitor_session_id)
    WHERE visitor_session_id IS NOT NULL;
