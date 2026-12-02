-- Mobile 09: per-request AI usage ledger, a detail layer under tenant_ai_usage_periods (0037).
-- The period row stays the single atomic enforcement point for the shared tenant allowance; this
-- table adds what a counter cannot: which channel each metered request came from, its input and
-- output tokens and server-computed cost, and an exactly-once lifecycle
-- (reserved -> completed | released) so a repeated record or refund cannot be applied twice.
-- It is not a second billing system: nothing here prices or charges anything.

CREATE TABLE tenant_ai_usage_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    subscription_id uuid NOT NULL,
    period_start timestamptz NOT NULL,
    channel text NOT NULL,
    status text NOT NULL DEFAULT 'reserved',
    -- Server-derived key of a turn (conversation + turn idempotency key). Only one reservation
    -- per key may be in flight; finished keys may be reserved again (retry after a refund).
    in_flight_key text,
    input_tokens bigint NOT NULL DEFAULT 0,
    output_tokens bigint NOT NULL DEFAULT 0,
    total_tokens bigint NOT NULL DEFAULT 0,
    -- Micro-USD (1e-6 USD) computed server-side from configured prices; never client supplied.
    cost_micros bigint NOT NULL DEFAULT 0,
    cache_hit boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at timestamptz,
    released_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tenant_ai_usage_events_period_fk FOREIGN KEY (business_id, subscription_id, period_start)
        REFERENCES tenant_ai_usage_periods (business_id, subscription_id, period_start) ON DELETE CASCADE,
    CONSTRAINT tenant_ai_usage_events_channel_valid CHECK (channel IN ('playground', 'visitor', 'mobile')),
    CONSTRAINT tenant_ai_usage_events_status_valid CHECK (status IN ('reserved', 'completed', 'released')),
    CONSTRAINT tenant_ai_usage_events_amounts_valid CHECK (
        input_tokens >= 0 AND output_tokens >= 0 AND total_tokens >= 0 AND cost_micros >= 0
    ),
    CONSTRAINT tenant_ai_usage_events_in_flight_key_length CHECK (
        in_flight_key IS NULL OR char_length(in_flight_key) BETWEEN 1 AND 300
    )
);

CREATE UNIQUE INDEX tenant_ai_usage_events_in_flight_key_unique
    ON tenant_ai_usage_events (business_id, in_flight_key)
    WHERE status = 'reserved' AND in_flight_key IS NOT NULL;

CREATE INDEX tenant_ai_usage_events_period_channel_idx
    ON tenant_ai_usage_events (business_id, subscription_id, period_start, channel, status);

CREATE INDEX tenant_ai_usage_events_created_idx
    ON tenant_ai_usage_events (created_at);

CREATE TRIGGER tenant_ai_usage_events_set_updated_at
    BEFORE UPDATE ON tenant_ai_usage_events
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE tenant_ai_usage_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tenant_ai_usage_events ON tenant_ai_usage_events
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_ai_usage_events TO onussync_tenant_app;
