-- Step 12.04: persist the selected visitor widget template per installation.
ALTER TABLE widget_installations
    ADD COLUMN template text NOT NULL DEFAULT 'system',
    ADD CONSTRAINT widget_installations_template_valid
        CHECK (template IN ('system', 'professional-dark', 'professional-light', 'minimal'));
