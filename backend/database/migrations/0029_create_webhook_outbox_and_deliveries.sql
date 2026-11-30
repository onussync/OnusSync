-- Step 09.04: transactional outbox. Events and per-endpoint deliveries are written in the
-- same transaction as the business change; a leased worker delivers them at least once.
CREATE TABLE webhook_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    event_type text NOT NULL,
    contract_version text NOT NULL DEFAULT 'v1',
    aggregate_type text NOT NULL,
    aggregate_id uuid NOT NULL,
    payload_json jsonb NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT webhook_events_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT webhook_events_type_valid CHECK (
        event_type IN ('lead.created', 'booking.confirmed')
    ),
    CONSTRAINT webhook_events_contract_version_valid CHECK (contract_version IN ('v1')),
    CONSTRAINT webhook_events_aggregate_type_valid CHECK (
        aggregate_type IN ('lead', 'booking_request')
    ),
    CONSTRAINT webhook_events_payload_object CHECK (jsonb_typeof(payload_json) = 'object')
);

-- One event per business fact, even if the producing transaction is retried.
CREATE UNIQUE INDEX webhook_events_fact_unique
    ON webhook_events (business_id, event_type, aggregate_id);

CREATE INDEX webhook_events_business_created_idx
    ON webhook_events (business_id, created_at DESC);

CREATE TABLE webhook_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    event_id uuid NOT NULL,
    endpoint_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'queued',
    attempt_count integer NOT NULL DEFAULT 0,
    total_attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 6,
    manual_redelivery_count integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lease_token uuid NULL,
    leased_by text NULL,
    leased_at timestamptz NULL,
    lease_expires_at timestamptz NULL,
    last_http_status integer NULL,
    last_error_code text NULL,
    succeeded_at timestamptz NULL,
    failed_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT webhook_deliveries_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT webhook_deliveries_event_fk
        FOREIGN KEY (business_id, event_id)
        REFERENCES webhook_events (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT webhook_deliveries_endpoint_fk
        FOREIGN KEY (business_id, endpoint_id)
        REFERENCES webhook_endpoints (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT webhook_deliveries_event_endpoint_unique UNIQUE (event_id, endpoint_id),
    CONSTRAINT webhook_deliveries_status_valid CHECK (
        status IN ('queued', 'leased', 'succeeded', 'failed', 'cancelled')
    ),
    CONSTRAINT webhook_deliveries_attempts_valid CHECK (
        attempt_count >= 0 AND attempt_count <= max_attempts AND total_attempts >= attempt_count
    ),
    CONSTRAINT webhook_deliveries_max_attempts_valid CHECK (max_attempts BETWEEN 1 AND 20),
    CONSTRAINT webhook_deliveries_manual_redelivery_valid CHECK (
        manual_redelivery_count BETWEEN 0 AND 20
    ),
    CONSTRAINT webhook_deliveries_http_status_valid CHECK (
        last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599
    ),
    CONSTRAINT webhook_deliveries_error_code_valid CHECK (
        last_error_code IS NULL OR last_error_code ~ '^[a-z_]{1,64}$'
    ),
    CONSTRAINT webhook_deliveries_lease_state_valid CHECK (
        (
            status = 'leased'
            AND lease_token IS NOT NULL
            AND leased_by IS NOT NULL
            AND leased_at IS NOT NULL
            AND lease_expires_at IS NOT NULL
        )
        OR (
            status <> 'leased'
            AND lease_token IS NULL
            AND lease_expires_at IS NULL
        )
    ),
    CONSTRAINT webhook_deliveries_terminal_state_valid CHECK (
        (status = 'succeeded' AND succeeded_at IS NOT NULL)
        OR (status = 'failed' AND failed_at IS NOT NULL)
        OR status IN ('queued', 'leased', 'cancelled')
    )
);

CREATE INDEX webhook_deliveries_poll_idx
    ON webhook_deliveries (next_attempt_at ASC, created_at ASC)
    WHERE status = 'queued';

CREATE INDEX webhook_deliveries_expired_lease_idx
    ON webhook_deliveries (lease_expires_at ASC)
    WHERE status = 'leased';

CREATE INDEX webhook_deliveries_business_idx
    ON webhook_deliveries (business_id, created_at DESC, id DESC);

CREATE INDEX webhook_deliveries_endpoint_idx
    ON webhook_deliveries (business_id, endpoint_id, created_at DESC);

CREATE TRIGGER webhook_deliveries_set_updated_at
    BEFORE UPDATE ON webhook_deliveries
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
