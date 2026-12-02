-- Mobile 02: server-side AI usage counters for subscription plan enforcement.
-- One row per tenant subscription billing period. Every AI turn reserves one request with an
-- atomic conditional upsert (row lock), so concurrent turns cannot exceed ai_request_limit;
-- token usage is added after the AI call returns. Plans and subscriptions stay in 0035; this
-- table only meters usage against them and is not a second billing system.

CREATE TABLE tenant_ai_usage_periods (
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    subscription_id uuid NOT NULL REFERENCES tenant_subscriptions (id) ON DELETE CASCADE,
    period_start timestamptz NOT NULL,
    period_end timestamptz NOT NULL,
    ai_request_count integer NOT NULL DEFAULT 0,
    ai_token_count bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tenant_ai_usage_periods_pkey PRIMARY KEY (business_id, subscription_id, period_start),
    CONSTRAINT tenant_ai_usage_periods_counts_valid CHECK (ai_request_count >= 0 AND ai_token_count >= 0),
    CONSTRAINT tenant_ai_usage_periods_period_valid CHECK (period_end > period_start)
);

CREATE INDEX tenant_ai_usage_periods_subscription_idx
    ON tenant_ai_usage_periods (subscription_id, period_start DESC);

CREATE TRIGGER tenant_ai_usage_periods_set_updated_at
    BEFORE UPDATE ON tenant_ai_usage_periods
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Same fail-closed tenant policy as 0032, so the table is covered once runtime RLS is adopted.
ALTER TABLE tenant_ai_usage_periods ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_tenant_ai_usage_periods ON tenant_ai_usage_periods
    FOR ALL
    TO onussync_tenant_app
    USING (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_ai_usage_periods TO onussync_tenant_app;
