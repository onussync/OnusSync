-- Phase 14 Step 14.09: Platform Billing & Subscription Management
-- Creates platform-level subscription plans, tenant subscriptions (manual lifecycle until a
-- payment gateway is approved), and read-ready payment/invoice ledger tables.
-- Note: `0034` is a prerequisite; this migration does not modify any prior migration files.

CREATE TABLE subscription_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    description text NULL,
    monthly_price_cents integer NOT NULL,
    yearly_price_cents integer NOT NULL,
    currency char(3) NOT NULL DEFAULT 'USD',
    default_billing_interval text NOT NULL DEFAULT 'monthly',
    ai_request_limit integer NULL,
    ai_token_limit bigint NULL,
    widget_limit integer NULL,
    staff_limit integer NULL,
    kb_storage_limit_bytes bigint NULL,
    feature_entitlements jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT subscription_plans_name_valid CHECK (
        name = btrim(name)
        AND char_length(name) BETWEEN 1 AND 120
        AND name ~ '[^[:space:]]'
    ),
    CONSTRAINT subscription_plans_description_valid CHECK (
        description IS NULL OR (
            description = btrim(description)
            AND char_length(description) BETWEEN 1 AND 1000
            AND description ~ '[^[:space:]]'
        )
    ),
    CONSTRAINT subscription_plans_monthly_price_valid CHECK (monthly_price_cents >= 0),
    CONSTRAINT subscription_plans_yearly_price_valid CHECK (yearly_price_cents >= 0),
    CONSTRAINT subscription_plans_currency_valid CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT subscription_plans_interval_valid CHECK (default_billing_interval IN ('monthly', 'yearly')),
    CONSTRAINT subscription_plans_ai_request_limit_valid CHECK (ai_request_limit IS NULL OR ai_request_limit >= 0),
    CONSTRAINT subscription_plans_ai_token_limit_valid CHECK (ai_token_limit IS NULL OR ai_token_limit >= 0),
    CONSTRAINT subscription_plans_widget_limit_valid CHECK (widget_limit IS NULL OR widget_limit >= 0),
    CONSTRAINT subscription_plans_staff_limit_valid CHECK (staff_limit IS NULL OR staff_limit >= 0),
    CONSTRAINT subscription_plans_kb_storage_limit_valid CHECK (
        kb_storage_limit_bytes IS NULL OR kb_storage_limit_bytes >= 0
    ),
    CONSTRAINT subscription_plans_entitlements_valid CHECK (jsonb_typeof(feature_entitlements) = 'object')
);

CREATE UNIQUE INDEX subscription_plans_name_unique
    ON subscription_plans (lower(name));

CREATE INDEX subscription_plans_active_idx
    ON subscription_plans (is_active, created_at DESC);

CREATE TRIGGER subscription_plans_set_updated_at
    BEFORE UPDATE ON subscription_plans
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE tenant_subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    plan_id uuid NOT NULL REFERENCES subscription_plans (id) ON DELETE RESTRICT,
    status text NOT NULL,
    billing_interval text NOT NULL,
    -- Snapshot price and currency at assignment/change so plan edits never mutate existing subscriptions.
    unit_price_cents integer NOT NULL,
    currency char(3) NOT NULL,
    management_mode text NOT NULL DEFAULT 'manual',
    started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    current_period_start timestamptz NOT NULL,
    current_period_end timestamptz NOT NULL,
    renewal_at timestamptz NULL,
    trial_ends_at timestamptz NULL,
    cancelled_at timestamptz NULL,
    grace_period_ends_at timestamptz NULL,
    created_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    updated_by_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tenant_subscriptions_status_valid CHECK (
        status IN ('trialing', 'active', 'past_due', 'cancelled', 'expired', 'suspended')
    ),
    CONSTRAINT tenant_subscriptions_interval_valid CHECK (billing_interval IN ('monthly', 'yearly')),
    CONSTRAINT tenant_subscriptions_price_valid CHECK (unit_price_cents >= 0),
    CONSTRAINT tenant_subscriptions_currency_valid CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT tenant_subscriptions_management_mode_valid CHECK (management_mode IN ('manual', 'gateway')),
    CONSTRAINT tenant_subscriptions_period_valid CHECK (current_period_end > current_period_start)
);

-- Enforce at most one non-terminal subscription per business while preserving historical rows.
CREATE UNIQUE INDEX tenant_subscriptions_one_current_per_business_idx
    ON tenant_subscriptions (business_id)
    WHERE status IN ('trialing', 'active', 'past_due', 'suspended');

CREATE INDEX tenant_subscriptions_business_idx
    ON tenant_subscriptions (business_id, created_at DESC);

CREATE INDEX tenant_subscriptions_status_idx
    ON tenant_subscriptions (status, current_period_end ASC);

CREATE TRIGGER tenant_subscriptions_set_updated_at
    BEFORE UPDATE ON tenant_subscriptions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE billing_payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    subscription_id uuid NULL REFERENCES tenant_subscriptions (id) ON DELETE SET NULL,
    amount_cents integer NOT NULL,
    currency char(3) NOT NULL,
    status text NOT NULL,
    provider text NOT NULL,
    provider_transaction_ref text NULL,
    failure_reason text NULL,
    paid_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT billing_payments_amount_valid CHECK (amount_cents >= 0),
    CONSTRAINT billing_payments_currency_valid CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT billing_payments_status_valid CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded')),
    CONSTRAINT billing_payments_provider_valid CHECK (
        provider = btrim(provider) AND char_length(provider) BETWEEN 1 AND 64
    ),
    CONSTRAINT billing_payments_failure_reason_valid CHECK (
        failure_reason IS NULL OR (
            failure_reason = btrim(failure_reason)
            AND char_length(failure_reason) BETWEEN 1 AND 500
        )
    )
);

CREATE INDEX billing_payments_business_created_idx
    ON billing_payments (business_id, created_at DESC);

CREATE INDEX billing_payments_status_created_idx
    ON billing_payments (status, created_at DESC);

CREATE TRIGGER billing_payments_set_updated_at
    BEFORE UPDATE ON billing_payments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE billing_invoices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    subscription_id uuid NULL REFERENCES tenant_subscriptions (id) ON DELETE SET NULL,
    invoice_number text NOT NULL UNIQUE,
    amount_cents integer NOT NULL,
    tax_cents integer NOT NULL DEFAULT 0,
    currency char(3) NOT NULL,
    status text NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    due_at timestamptz NULL,
    paid_at timestamptz NULL,
    document_storage_key text NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT billing_invoices_number_valid CHECK (
        invoice_number = btrim(invoice_number) AND char_length(invoice_number) BETWEEN 1 AND 64
    ),
    CONSTRAINT billing_invoices_amount_valid CHECK (amount_cents >= 0),
    CONSTRAINT billing_invoices_tax_valid CHECK (tax_cents >= 0),
    CONSTRAINT billing_invoices_currency_valid CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT billing_invoices_status_valid CHECK (
        status IN ('draft', 'open', 'paid', 'void', 'uncollectible')
    )
);

CREATE INDEX billing_invoices_business_issued_idx
    ON billing_invoices (business_id, issued_at DESC);

CREATE INDEX billing_invoices_status_issued_idx
    ON billing_invoices (status, issued_at DESC);

CREATE TRIGGER billing_invoices_set_updated_at
    BEFORE UPDATE ON billing_invoices
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Ensure the least-privilege tenant RLS role cannot access platform billing tables.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onussync_tenant_app') THEN
    REVOKE ALL ON TABLE
      subscription_plans,
      tenant_subscriptions,
      billing_payments,
      billing_invoices
    FROM onussync_tenant_app;
  END IF;
END
$$;

