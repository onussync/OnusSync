-- Step 09.04: tenant-scoped outbound webhook endpoints and encrypted signing secrets.
CREATE TABLE webhook_endpoints (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    name text NOT NULL,
    url text NOT NULL,
    event_types text[] NOT NULL,
    contract_version text NOT NULL DEFAULT 'v1',
    status text NOT NULL DEFAULT 'active',
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT webhook_endpoints_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT webhook_endpoints_name_valid CHECK (
        name = btrim(name) AND char_length(name) BETWEEN 1 AND 120
    ),
    CONSTRAINT webhook_endpoints_url_valid CHECK (
        url = btrim(url)
        AND char_length(url) BETWEEN 10 AND 2048
        AND url ~ '^https?://'
    ),
    CONSTRAINT webhook_endpoints_event_types_valid CHECK (
        cardinality(event_types) BETWEEN 1 AND 20
        AND event_types <@ ARRAY['lead.created', 'booking.confirmed']::text[]
    ),
    CONSTRAINT webhook_endpoints_contract_version_valid CHECK (contract_version IN ('v1')),
    CONSTRAINT webhook_endpoints_status_valid CHECK (status IN ('active', 'disabled'))
);

CREATE INDEX webhook_endpoints_business_idx
    ON webhook_endpoints (business_id, created_at DESC, id DESC);

CREATE TRIGGER webhook_endpoints_set_updated_at
    BEFORE UPDATE ON webhook_endpoints
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Secrets are AES-256-GCM ciphertext; plaintext is returned only once at creation/rotation.
CREATE TABLE webhook_endpoint_secrets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    endpoint_id uuid NOT NULL,
    secret_ciphertext bytea NOT NULL,
    secret_iv bytea NOT NULL,
    secret_auth_tag bytea NOT NULL,
    encryption_key_version integer NOT NULL,
    status text NOT NULL DEFAULT 'active',
    expires_at timestamptz NULL,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT webhook_endpoint_secrets_endpoint_fk
        FOREIGN KEY (business_id, endpoint_id)
        REFERENCES webhook_endpoints (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT webhook_endpoint_secrets_status_valid CHECK (
        status IN ('active', 'retiring', 'revoked')
    ),
    CONSTRAINT webhook_endpoint_secrets_iv_valid CHECK (octet_length(secret_iv) = 12),
    CONSTRAINT webhook_endpoint_secrets_tag_valid CHECK (octet_length(secret_auth_tag) = 16),
    CONSTRAINT webhook_endpoint_secrets_key_version_valid CHECK (encryption_key_version >= 1),
    CONSTRAINT webhook_endpoint_secrets_state_valid CHECK (
        (status = 'active' AND expires_at IS NULL AND revoked_at IS NULL)
        OR (status = 'retiring' AND expires_at IS NOT NULL AND revoked_at IS NULL)
        OR (status = 'revoked' AND revoked_at IS NOT NULL)
    )
);

-- Exactly one signing secret is active per endpoint.
CREATE UNIQUE INDEX webhook_endpoint_secrets_one_active
    ON webhook_endpoint_secrets (endpoint_id)
    WHERE status = 'active';

CREATE INDEX webhook_endpoint_secrets_endpoint_idx
    ON webhook_endpoint_secrets (business_id, endpoint_id, created_at DESC);

CREATE TRIGGER webhook_endpoint_secrets_set_updated_at
    BEFORE UPDATE ON webhook_endpoint_secrets
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
