CREATE TABLE booking_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    location_id uuid NULL,
    resource_id uuid NOT NULL,
    slot_id uuid NOT NULL,
    lead_id uuid NULL,
    conversation_id uuid NULL,
    customer_name text NOT NULL,
    customer_email text NULL,
    customer_phone text NULL,
    notes text NULL,
    consent_granted boolean NOT NULL,
    status text NOT NULL DEFAULT 'pending_approval',
    idempotency_key text NULL,
    request_hash text NULL,
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT booking_requests_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT booking_requests_business_location_fk
        FOREIGN KEY (business_id, location_id)
        REFERENCES business_locations (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT booking_requests_business_resource_fk
        FOREIGN KEY (business_id, resource_id)
        REFERENCES appointment_resources (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT booking_requests_business_slot_fk
        FOREIGN KEY (business_id, slot_id)
        REFERENCES appointment_slots (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT booking_requests_business_lead_fk
        FOREIGN KEY (business_id, lead_id)
        REFERENCES leads (business_id, id)
        ON DELETE SET NULL,
    CONSTRAINT booking_requests_business_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES conversations (business_id, id)
        ON DELETE SET NULL,
    CONSTRAINT booking_requests_customer_name_valid CHECK (
        customer_name = btrim(customer_name)
        AND char_length(customer_name) BETWEEN 1 AND 120
    ),
    CONSTRAINT booking_requests_customer_email_valid CHECK (
        customer_email IS NULL OR (
            customer_email = btrim(customer_email)
            AND char_length(customer_email) BETWEEN 3 AND 254
            AND position('@' in customer_email) > 1
        )
    ),
    CONSTRAINT booking_requests_customer_phone_valid CHECK (
        customer_phone IS NULL OR (
            customer_phone = btrim(customer_phone)
            AND char_length(customer_phone) BETWEEN 5 AND 32
        )
    ),
    CONSTRAINT booking_requests_contact_required CHECK (
        customer_email IS NOT NULL OR customer_phone IS NOT NULL
    ),
    CONSTRAINT booking_requests_notes_valid CHECK (
        notes IS NULL OR char_length(notes) <= 2000
    ),
    CONSTRAINT booking_requests_consent_required CHECK (consent_granted = true),
    CONSTRAINT booking_requests_status_valid CHECK (
        status IN ('pending_approval', 'cancelled', 'expired', 'denied', 'confirmed')
    ),
    CONSTRAINT booking_requests_idempotency_key_valid CHECK (
        idempotency_key IS NULL OR (
            idempotency_key = btrim(idempotency_key)
            AND char_length(idempotency_key) BETWEEN 1 AND 128
            AND idempotency_key ~ '[^[:space:]]'
        )
    ),
    CONSTRAINT booking_requests_request_hash_valid CHECK (
        request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'
    )
);

CREATE INDEX booking_requests_business_status_idx
    ON booking_requests (business_id, status, created_at DESC);

CREATE INDEX booking_requests_business_slot_idx
    ON booking_requests (business_id, slot_id, status);

CREATE UNIQUE INDEX booking_requests_idempotency_unique
    ON booking_requests (business_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE TRIGGER booking_requests_set_updated_at
    BEFORE UPDATE ON booking_requests
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

