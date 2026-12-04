-- Free trial configuration: per-business trial claims, trial history, and the fail-closed marker.
-- Extends the platform billing module (0035); it is not a second billing system. A trial is still a
-- `tenant_subscriptions` row with status 'trialing'. These tables only record who may claim one
-- (exactly once per business), how it started, and how it changed.
-- Prior migration files are not modified.

-- A business claims at most one trial. `owner_user_id` additionally limits automatic trials to one
-- per owner user, so one person cannot farm trials by creating many businesses.
CREATE TABLE tenant_trial_claims (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL UNIQUE REFERENCES businesses (id) ON DELETE CASCADE,
    subscription_id uuid NULL REFERENCES tenant_subscriptions (id) ON DELETE SET NULL,
    source text NOT NULL,
    -- Snapshot at claim time. Later changes to the global trial settings never touch these rows.
    duration_days integer NOT NULL,
    started_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    owner_user_id uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    granted_by_platform_admin_id uuid NULL REFERENCES platform_admins (id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tenant_trial_claims_source_valid CHECK (source IN ('auto', 'admin', 'legacy')),
    CONSTRAINT tenant_trial_claims_duration_valid CHECK (duration_days >= 1),
    CONSTRAINT tenant_trial_claims_window_valid CHECK (ends_at > started_at),
    CONSTRAINT tenant_trial_claims_auto_has_no_admin CHECK (
        source <> 'auto' OR granted_by_platform_admin_id IS NULL
    ),
    CONSTRAINT tenant_trial_claims_admin_has_admin CHECK (
        source <> 'admin' OR granted_by_platform_admin_id IS NOT NULL
    )
);

-- One automatic trial per owner user.
CREATE UNIQUE INDEX tenant_trial_claims_one_auto_per_owner_idx
    ON tenant_trial_claims (owner_user_id)
    WHERE source = 'auto' AND owner_user_id IS NOT NULL;

CREATE INDEX tenant_trial_claims_ends_at_idx
    ON tenant_trial_claims (ends_at);

CREATE INDEX tenant_trial_claims_subscription_idx
    ON tenant_trial_claims (subscription_id)
    WHERE subscription_id IS NOT NULL;

CREATE TRIGGER tenant_trial_claims_set_updated_at
    BEFORE UPDATE ON tenant_trial_claims
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Append-only trial history. Automatic trials have no platform admin, so they cannot use
-- platform_audit_logs (its platform_admin_id is required); they are recorded here with actor 'system'.
-- Administrator assignments and extensions are also written to platform_audit_logs by the billing module.
CREATE TABLE tenant_trial_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    claim_id uuid NOT NULL REFERENCES tenant_trial_claims (id) ON DELETE CASCADE,
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    event_type text NOT NULL,
    actor_type text NOT NULL,
    platform_admin_id uuid NULL REFERENCES platform_admins (id) ON DELETE RESTRICT,
    days_delta integer NOT NULL,
    previous_ends_at timestamptz NULL,
    new_ends_at timestamptz NOT NULL,
    reason text NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT tenant_trial_events_type_valid CHECK (event_type IN ('assigned', 'extended')),
    CONSTRAINT tenant_trial_events_actor_valid CHECK (actor_type IN ('system', 'platform_admin')),
    CONSTRAINT tenant_trial_events_actor_consistent CHECK (
        (actor_type = 'platform_admin') = (platform_admin_id IS NOT NULL)
    ),
    CONSTRAINT tenant_trial_events_days_valid CHECK (days_delta >= 1),
    CONSTRAINT tenant_trial_events_window_valid CHECK (
        previous_ends_at IS NULL OR new_ends_at > previous_ends_at
    ),
    CONSTRAINT tenant_trial_events_reason_valid CHECK (
        reason IS NULL OR (
            reason = btrim(reason)
            AND char_length(reason) BETWEEN 1 AND 500
        )
    )
);

CREATE INDEX tenant_trial_events_claim_idx
    ON tenant_trial_events (claim_id, created_at DESC);

CREATE INDEX tenant_trial_events_business_idx
    ON tenant_trial_events (business_id, created_at DESC);

-- Existing trials count as claimed, so an administrator cannot hand the same business a second
-- trial by creating a new subscription. Dates are copied as they are; nothing is changed.
INSERT INTO tenant_trial_claims (
    business_id, subscription_id, source, duration_days, started_at, ends_at, owner_user_id
)
SELECT DISTINCT ON (ts.business_id)
    ts.business_id,
    ts.id,
    'legacy',
    GREATEST(1, CEIL(EXTRACT(EPOCH FROM (ts.trial_ends_at - ts.started_at)) / 86400)::integer),
    ts.started_at,
    ts.trial_ends_at,
    (SELECT bm.user_id FROM business_members bm
      WHERE bm.business_id = ts.business_id AND bm.role = 'owner'
      ORDER BY bm.created_at ASC LIMIT 1)
FROM tenant_subscriptions ts
WHERE ts.trial_ends_at IS NOT NULL
  AND ts.trial_ends_at > ts.started_at
ORDER BY ts.business_id, ts.created_at ASC;

-- Fail-closed marker. Businesses that exist when this migration runs keep their current behaviour
-- (no subscription means unmetered); the column default is then flipped so every business created
-- afterwards requires a serviceable subscription. Nothing reads this column until the entitlement
-- change that follows, so applying this migration alone changes no access decision.
ALTER TABLE businesses
    ADD COLUMN subscription_required boolean NOT NULL DEFAULT false;

ALTER TABLE businesses
    ALTER COLUMN subscription_required SET DEFAULT true;

-- Platform-only tables: the least-privilege tenant RLS role must not read or change trial records.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onussync_tenant_app') THEN
    REVOKE ALL ON TABLE tenant_trial_claims, tenant_trial_events FROM onussync_tenant_app;
  END IF;
END
$$;
