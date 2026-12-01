-- Phase 13 Step 13.01: PostgreSQL Row-Level Security (RLS) defense in depth
-- Creates a least-privilege NOBYPASSRLS application role and enables fail-closed
-- tenant isolation policies on businesses and all tenant-scoped tables.

DO $$
DECLARE
  target_schema text := current_schema();
  tbl text;
  tenant_tables text[] := ARRAY[
    'business_members',
    'business_locations',
    'assistants',
    'assistant_versions',
    'assistant_version_knowledge_locations',
    'conversations',
    'conversation_messages',
    'documents',
    'document_versions',
    'document_ingestion_jobs',
    'document_chunks',
    'vector_cleanup_jobs',
    'business_knowledge_versions',
    'leads',
    'appointment_resources',
    'appointment_slots',
    'booking_requests',
    'conversation_turn_leases',
    'checkpoint_cleanup_jobs',
    'approval_requests',
    'approval_audit_events',
    'conversation_handoffs',
    'webhook_endpoints',
    'webhook_endpoint_secrets',
    'webhook_events',
    'webhook_deliveries',
    'webhook_delivery_attempts',
    'widget_installations',
    'visitor_sessions'
  ];
BEGIN
  -- Serialize cluster-global role DDL across parallel test schemas.
  PERFORM pg_advisory_xact_lock(hashtext('onussync_tenant_rls_role_ddl'));

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onussync_tenant_app') THEN
    CREATE ROLE onussync_tenant_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;

  EXECUTE format('GRANT USAGE ON SCHEMA %I TO onussync_tenant_app', target_schema);
  EXECUTE format(
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO onussync_tenant_app',
    target_schema
  );
  EXECUTE format(
    'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO onussync_tenant_app',
    target_schema
  );

  -- Businesses table is keyed by id rather than business_id.
  ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_businesses ON businesses;
  CREATE POLICY tenant_isolation_businesses ON businesses
    FOR ALL
    TO onussync_tenant_app
    USING (id = NULLIF(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (id = NULLIF(current_setting('app.current_business_id', true), '')::uuid);

  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I FOR ALL TO onussync_tenant_app ' ||
      'USING (business_id = NULLIF(current_setting(''app.current_business_id'', true), '''')::uuid) ' ||
      'WITH CHECK (business_id = NULLIF(current_setting(''app.current_business_id'', true), '''')::uuid)',
      tbl,
      tbl
    );
  END LOOP;
END
$$;

