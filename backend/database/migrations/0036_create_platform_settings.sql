-- Phase 14.12: centrally managed, allowlisted platform settings and immutable change history.

CREATE TABLE platform_settings (
    category text NOT NULL,
    setting_key text NOT NULL,
    setting_value jsonb NOT NULL,
    value_type text NOT NULL,
    updated_by uuid NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (category, setting_key),
    CONSTRAINT platform_settings_category_valid CHECK (
      category IN ('general', 'branding', 'registration', 'tenant-defaults', 'ai-providers',
                   'widget', 'email-notifications', 'security', 'api-integrations', 'billing')
    ),
    CONSTRAINT platform_settings_key_valid CHECK (
      setting_key = btrim(setting_key) AND char_length(setting_key) BETWEEN 1 AND 100
    ),
    CONSTRAINT platform_settings_value_type_valid CHECK (value_type IN ('string', 'boolean', 'number')),
    CONSTRAINT platform_settings_value_json_valid CHECK (
      (value_type = 'string' AND jsonb_typeof(setting_value) = 'string') OR
      (value_type = 'boolean' AND jsonb_typeof(setting_value) = 'boolean') OR
      (value_type = 'number' AND jsonb_typeof(setting_value) = 'number')
    )
);

CREATE TRIGGER platform_settings_set_updated_at
    BEFORE UPDATE ON platform_settings
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE platform_setting_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    category text NOT NULL,
    setting_key text NOT NULL,
    previous_value jsonb NULL,
    new_value jsonb NULL,
    changed_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    request_id text NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT platform_setting_history_key_valid CHECK (
      setting_key = btrim(setting_key) AND char_length(setting_key) BETWEEN 1 AND 100
    ),
    CONSTRAINT platform_setting_history_reason_valid CHECK (
      reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 500 AND reason ~ '[^[:space:]]'
    )
);

CREATE INDEX platform_setting_history_category_created_idx
    ON platform_setting_history (category, created_at DESC);
CREATE INDEX platform_setting_history_key_created_idx
    ON platform_setting_history (category, setting_key, created_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onussync_tenant_app') THEN
    REVOKE ALL ON TABLE platform_settings, platform_setting_history FROM onussync_tenant_app;
  END IF;
END
$$;
