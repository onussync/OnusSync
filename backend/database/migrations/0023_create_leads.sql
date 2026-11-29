CREATE TABLE leads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    location_id uuid NULL,
    conversation_id uuid NULL,
    contact_name text NOT NULL,
    contact_email text NULL,
    contact_phone text NULL,
    notes text NULL,
    consent_granted boolean NOT NULL,
    consent_text text NOT NULL,
    consented_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    source text NOT NULL DEFAULT 'staff',
    status text NOT NULL DEFAULT 'new',
    idempotency_key text NULL,
    request_hash text NULL,
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT leads_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT leads_business_location_fk
        FOREIGN KEY (business_id, location_id)
        REFERENCES business_locations (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT leads_business_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES conversations (business_id, id)
        ON DELETE SET NULL,
    CONSTRAINT leads_contact_name_valid CHECK (
        contact_name = btrim(contact_name)
        AND char_length(contact_name) BETWEEN 1 AND 120
    ),
    CONSTRAINT leads_contact_email_valid CHECK (
        contact_email IS NULL OR (
            contact_email = btrim(contact_email)
            AND char_length(contact_email) BETWEEN 3 AND 254
            AND position('@' in contact_email) > 1
        )
    ),
    CONSTRAINT leads_contact_phone_valid CHECK (
        contact_phone IS NULL OR (
            contact_phone = btrim(contact_phone)
            AND char_length(contact_phone) BETWEEN 5 AND 32
        )
    ),
    CONSTRAINT leads_contact_channel_required CHECK (
        contact_email IS NOT NULL OR contact_phone IS NOT NULL
    ),
    CONSTRAINT leads_notes_valid CHECK (
        notes IS NULL OR char_length(notes) <= 2000
    ),
    CONSTRAINT leads_consent_required CHECK (consent_granted = true),
    CONSTRAINT leads_consent_text_valid CHECK (
        consent_text = btrim(consent_text)
        AND char_length(consent_text) BETWEEN 1 AND 500
    ),
    CONSTRAINT leads_source_valid CHECK (
        source IN ('staff', 'playground', 'visitor', 'tool_proposal')
    ),
    CONSTRAINT leads_status_valid CHECK (
        status IN ('new', 'contacted', 'qualified', 'archived')
    ),
    CONSTRAINT leads_idempotency_key_valid CHECK (
        idempotency_key IS NULL OR (
            idempotency_key = btrim(idempotency_key)
            AND char_length(idempotency_key) BETWEEN 1 AND 128
            AND idempotency_key ~ '[^[:space:]]'
        )
    ),
    CONSTRAINT leads_request_hash_valid CHECK (
        request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'
    )
);

CREATE INDEX leads_business_created_idx
    ON leads (business_id, created_at DESC, id DESC);

CREATE INDEX leads_business_status_idx
    ON leads (business_id, status, created_at DESC);

CREATE UNIQUE INDEX leads_idempotency_unique
    ON leads (business_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER leads_set_updated_at
    BEFORE UPDATE ON leads
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

