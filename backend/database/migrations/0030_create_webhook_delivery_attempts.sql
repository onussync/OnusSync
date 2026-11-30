-- Step 09.04: immutable-by-convention attempt history for each delivery.
CREATE TABLE webhook_delivery_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    delivery_id uuid NOT NULL,
    attempt_number integer NOT NULL,
    trigger text NOT NULL,
    lease_token uuid NOT NULL,
    signature_timestamp bigint NULL,
    outcome text NULL,
    http_status integer NULL,
    error_code text NULL,
    duration_ms integer NULL,
    started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at timestamptz NULL,
    CONSTRAINT webhook_delivery_attempts_delivery_fk
        FOREIGN KEY (business_id, delivery_id)
        REFERENCES webhook_deliveries (business_id, id)
        ON DELETE CASCADE,
    CONSTRAINT webhook_delivery_attempts_number_unique UNIQUE (delivery_id, attempt_number),
    CONSTRAINT webhook_delivery_attempts_number_valid CHECK (attempt_number >= 1),
    CONSTRAINT webhook_delivery_attempts_trigger_valid CHECK (
        trigger IN ('automatic', 'manual')
    ),
    CONSTRAINT webhook_delivery_attempts_outcome_valid CHECK (
        outcome IS NULL OR outcome IN (
            'succeeded', 'retryable_failure', 'permanent_failure', 'lease_expired'
        )
    ),
    CONSTRAINT webhook_delivery_attempts_http_status_valid CHECK (
        http_status IS NULL OR http_status BETWEEN 100 AND 599
    ),
    CONSTRAINT webhook_delivery_attempts_error_code_valid CHECK (
        error_code IS NULL OR error_code ~ '^[a-z_]{1,64}$'
    ),
    CONSTRAINT webhook_delivery_attempts_duration_valid CHECK (
        duration_ms IS NULL OR duration_ms >= 0
    ),
    CONSTRAINT webhook_delivery_attempts_finished_state_valid CHECK (
        (outcome IS NULL AND finished_at IS NULL)
        OR (outcome IS NOT NULL AND finished_at IS NOT NULL)
    )
);

CREATE INDEX webhook_delivery_attempts_delivery_idx
    ON webhook_delivery_attempts (business_id, delivery_id, attempt_number DESC);
