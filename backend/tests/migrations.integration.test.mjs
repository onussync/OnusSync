import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { cp, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const sourceMigrations = new URL('../database/migrations/', import.meta.url);
// Derived from the migration folder so adding a forward migration never makes these tests stale.
// Versions come from the filenames, not 1..N: version 0039 was never applied anywhere and is
// permanently skipped, because production history already records 0040 (Mobile 04 incident).
const MIGRATION_FILES = readdirSync(sourceMigrations).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
const MIGRATION_COUNT = MIGRATION_FILES.length;
const ALL_VERSIONS = MIGRATION_FILES.map((name) => Number(name.slice(0, 4)));

async function migrationFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'onussync-migration-live-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(sourceMigrations, directory, { recursive: true });
  return pathToFileURL(`${directory}/`);
}

function startCli(t, connectionUrl) {
  const child = spawn(process.execPath, [join(backendDirectory, 'dist/migrate.js')], {
    // Exercise file resolution outside backend/ as well as the compiled entrypoint.
    cwd: tmpdir(),
    env: {
      ...process.env, PORT: '3000', NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:5173',
      AI_SERVICE_URL: 'http://127.0.0.1:8001', AI_SERVICE_TIMEOUT_MS: '5000',
      AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
      DATABASE_URL: connectionUrl, DATABASE_CONNECTION_TIMEOUT_MS: '2000',
      DATABASE_IDLE_TIMEOUT_MS: '1000', DATABASE_QUERY_TIMEOUT_MS: '5000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  });
  return { child, exited, output: () => output };
}

async function expectConstraint(client, sql, parameters, code) {
  await client.query('SAVEPOINT expected_constraint_failure');
  try {
    await assert.rejects(client.query(sql, parameters), (error) => error.code === code);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT expected_constraint_failure');
    await client.query('RELEASE SAVEPOINT expected_constraint_failure');
  }
}

async function seed(client) {
  const users = await client.query(`
    INSERT INTO users (email, display_name)
    VALUES ('shared@example.test', 'Shared User'), ('other@example.test', 'Other User') RETURNING *
  `);
  // Businesses may legitimately share a display name.
  const businesses = await client.query("INSERT INTO businesses (name) VALUES ('Example Business'), ('Example Business') RETURNING *");
  const [firstUser, secondUser] = users.rows;
  const [firstBusiness, secondBusiness] = businesses.rows;
  const members = await client.query(`
    INSERT INTO business_members (business_id, user_id, role)
    VALUES ($1, $2, 'owner'), ($3, $2, 'operator'), ($3, $4, 'owner') RETURNING *
  `, [firstBusiness.id, firstUser.id, secondBusiness.id, secondUser.id]);
  const locations = await client.query(`
    INSERT INTO business_locations (business_id, name)
    VALUES ($1, 'Main'), ($2, 'Main') RETURNING *
  `, [firstBusiness.id, secondBusiness.id]);
  return { users: users.rows, businesses: businesses.rows, members: members.rows, locations: locations.rows };
}

test('live migrations and core tenant schema', { skip: !databaseUrl, timeout: 45_000 }, async (t) => {
  // Every test object is contained in a new schema; existing tables/data are untouched.
  const schema = `onussync_migration_test_${randomUUID().replaceAll('-', '')}`;
  const observer = new Pool({
    connectionString: databaseUrl, connectionTimeoutMillis: 2000,
    query_timeout: 5000, statement_timeout: 5000,
  });
  let closeDatabasePool;
  let schemaCreated = false;
  t.after(async () => {
    try {
      if (closeDatabasePool) {
        await closeDatabasePool();
      }
      if (schemaCreated) {
        // The name is generated above and cannot contain arbitrary SQL or target existing schemas.
        await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      }
    } finally {
      await observer.end();
    }
  });
  await observer.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;

  const scopedUrl = new URL(databaseUrl);
  const originalOptions = scopedUrl.searchParams.get('options') ?? '';
  scopedUrl.searchParams.set('options', `${originalOptions} -c search_path=${schema},pg_catalog`.trim());
  Object.assign(process.env, {
    PORT: '3000', NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:5173',
    AI_SERVICE_URL: 'http://127.0.0.1:8001', AI_SERVICE_TIMEOUT_MS: '5000',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
    DATABASE_URL: scopedUrl.href, DATABASE_CONNECTION_TIMEOUT_MS: '2000',
    DATABASE_IDLE_TIMEOUT_MS: '1000', DATABASE_QUERY_TIMEOUT_MS: '5000',
  });
  const postgresModule = await import('../dist/integrations/database/postgres.js');
  const { postgresPool } = postgresModule;
  closeDatabasePool = postgresModule.closeDatabasePool;
  const { runMigrations, verifyMigrations } = await import('../dist/integrations/database/migrations.js');

  async function inTransaction(check) {
    const client = await postgresPool.connect();
    try {
      await client.query('BEGIN');
      await check(client, await seed(client));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  await t.test('a failed first batch rolls back DDL, triggers, and migration history', async (subtest) => {
    const directory = await migrationFixture(subtest);
    await writeFile(new URL('0099_fail.sql', directory), 'CREATE TABLE bootstrap_probe (id integer); SELECT nonexistent_private_function();');
    await assert.rejects(runMigrations(directory), /Database migrations failed/);
    const result = await postgresPool.query(`
      SELECT count(*)::integer AS count FROM pg_class
      WHERE relnamespace = $1::regnamespace
    `, [schema]);
    assert.equal(result.rows[0].count, 0);
    const functions = await postgresPool.query('SELECT count(*)::integer AS count FROM pg_proc WHERE pronamespace = $1::regnamespace', [schema]);
    assert.equal(functions.rows[0].count, 0);
  });

  await t.test('two CLI processes serialize before bootstrap and apply each migration exactly once', async (subtest) => {
    const lock = await observer.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT pg_advisory_xact_lock(hashtext(current_database()), hashtext($1::text))', [schema]);
      const applicationName = `onussync-migration-race-${randomUUID()}`;
      const url = new URL(scopedUrl);
      url.searchParams.set('application_name', applicationName);
      const first = startCli(subtest, url.href);
      const second = startCli(subtest, url.href);

      let waiting = 0;
      const deadline = Date.now() + 3500;
      while (waiting < 2 && Date.now() < deadline) {
        const result = await observer.query(`
          SELECT count(*)::integer AS count FROM pg_stat_activity
          WHERE application_name = $1 AND wait_event = 'advisory'
        `, [applicationName]);
        waiting = result.rows[0].count;
        if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(waiting, 2, 'Both processes must wait for the advisory lock before changing history.');
      const before = await observer.query('SELECT count(*)::integer AS count FROM pg_class WHERE relnamespace = $1::regnamespace', [schema]);
      assert.equal(before.rows[0].count, 0);
      await lock.query('COMMIT');
      const exits = await Promise.all([first.exited, second.exited]);
      for (const [code, signal] of exits) {
        assert.equal(code, 0);
        assert.equal(signal, null);
      }
      const combined = first.output() + second.output();
      assert.equal(combined.match(/Applied migration:/g)?.length, MIGRATION_COUNT);
      assert.match(combined, /Database migrations are up to date/);
      assert.ok(!combined.includes(scopedUrl.href));
      if (scopedUrl.password) assert.ok(!combined.includes(scopedUrl.password));
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    const versions = await postgresPool.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(versions.rows.map((row) => row.version), ALL_VERSIONS);
  });

  await t.test('repeated execution preserves history and reports no pending migrations', async () => {
    const before = await postgresPool.query('SELECT * FROM schema_migrations ORDER BY version');
    assert.deepEqual(await runMigrations(), []);
    const after = await postgresPool.query('SELECT * FROM schema_migrations ORDER BY version');
    assert.deepEqual(after.rows, before.rows);
    assert.ok(after.rows.every((row) => /^[a-f0-9]{64}$/.test(row.checksum) && row.applied_at instanceof Date));
  });

  await t.test('expected tables, indexes, and tracking constraints exist', async () => {
    const indexes = await postgresPool.query(`
      SELECT tablename, indexname FROM pg_indexes
      WHERE schemaname = $1
      ORDER BY tablename, indexname
    `, [schema]);
    assert.deepEqual(indexes.rows, [
      { tablename: 'account_audit_events', indexname: 'account_audit_events_business_created_idx' },
      { tablename: 'account_audit_events', indexname: 'account_audit_events_pkey' },
      { tablename: 'account_audit_events', indexname: 'account_audit_events_target_idx' },
      { tablename: 'account_invitations', indexname: 'account_invitations_business_created_idx' },
      { tablename: 'account_invitations', indexname: 'account_invitations_email_status_idx' },
      { tablename: 'account_invitations', indexname: 'account_invitations_one_pending_per_membership_idx' },
      { tablename: 'account_invitations', indexname: 'account_invitations_pkey' },
      { tablename: 'account_invitations', indexname: 'account_invitations_token_hash_key' },
      { tablename: 'appointment_resources', indexname: 'appointment_resources_business_id_unique' },
      { tablename: 'appointment_resources', indexname: 'appointment_resources_business_name_unique' },
      { tablename: 'appointment_resources', indexname: 'appointment_resources_pkey' },
      { tablename: 'appointment_slots', indexname: 'appointment_slots_business_id_unique' },
      { tablename: 'appointment_slots', indexname: 'appointment_slots_business_window_idx' },
      { tablename: 'appointment_slots', indexname: 'appointment_slots_pkey' },
      { tablename: 'appointment_slots', indexname: 'appointment_slots_resource_window_idx' },
      { tablename: 'appointment_slots', indexname: 'appointment_slots_resource_window_unique' },
      { tablename: 'approval_audit_events', indexname: 'approval_audit_events_approval_idx' },
      { tablename: 'approval_audit_events', indexname: 'approval_audit_events_pkey' },
      { tablename: 'approval_requests', indexname: 'approval_requests_business_conv_idx' },
      { tablename: 'approval_requests', indexname: 'approval_requests_business_id_unique' },
      { tablename: 'approval_requests', indexname: 'approval_requests_business_status_idx' },
      { tablename: 'approval_requests', indexname: 'approval_requests_idempotency_unique' },
      { tablename: 'approval_requests', indexname: 'approval_requests_one_pending_per_target_idx' },
      { tablename: 'approval_requests', indexname: 'approval_requests_pkey' },
      { tablename: 'assistant_version_knowledge_locations', indexname: 'assistant_version_knowledge_locations_loc_idx' },
      { tablename: 'assistant_version_knowledge_locations', indexname: 'assistant_version_knowledge_locations_pkey' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_assistant_id_unique' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_business_assistant_idx' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_business_id_unique' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_number_unique' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_one_draft_idx' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_one_published_idx' },
      { tablename: 'assistant_versions', indexname: 'assistant_versions_pkey' },
      { tablename: 'assistants', indexname: 'assistants_business_default_unique' },
      { tablename: 'assistants', indexname: 'assistants_business_id_unique' },
      { tablename: 'assistants', indexname: 'assistants_business_location_unique' },
      { tablename: 'assistants', indexname: 'assistants_pkey' },
      { tablename: 'auth_login_attempts', indexname: 'auth_login_attempts_locked_until_idx' },
      { tablename: 'auth_login_attempts', indexname: 'auth_login_attempts_pkey' },
      { tablename: 'billing_invoices', indexname: 'billing_invoices_business_issued_idx' },
      { tablename: 'billing_invoices', indexname: 'billing_invoices_invoice_number_key' },
      { tablename: 'billing_invoices', indexname: 'billing_invoices_pkey' },
      { tablename: 'billing_invoices', indexname: 'billing_invoices_status_issued_idx' },
      { tablename: 'billing_payments', indexname: 'billing_payments_business_created_idx' },
      { tablename: 'billing_payments', indexname: 'billing_payments_pkey' },
      { tablename: 'billing_payments', indexname: 'billing_payments_status_created_idx' },
      { tablename: 'booking_requests', indexname: 'booking_requests_business_id_unique' },
      { tablename: 'booking_requests', indexname: 'booking_requests_business_slot_idx' },
      { tablename: 'booking_requests', indexname: 'booking_requests_business_status_idx' },
      { tablename: 'booking_requests', indexname: 'booking_requests_idempotency_unique' },
      { tablename: 'booking_requests', indexname: 'booking_requests_pkey' },
      { tablename: 'business_knowledge_versions', indexname: 'business_knowledge_versions_pkey' },
      { tablename: 'business_locations', indexname: 'business_locations_business_active_idx' },
      { tablename: 'business_locations', indexname: 'business_locations_business_id_unique' },
      { tablename: 'business_locations', indexname: 'business_locations_business_name_unique' },
      { tablename: 'business_locations', indexname: 'business_locations_pkey' },
      { tablename: 'business_members', indexname: 'business_members_business_id_unique' },
      { tablename: 'business_members', indexname: 'business_members_business_status_idx' },
      { tablename: 'business_members', indexname: 'business_members_business_user_unique' },
      { tablename: 'business_members', indexname: 'business_members_pkey' },
      { tablename: 'business_members', indexname: 'business_members_user_id_idx' },
      { tablename: 'businesses', indexname: 'businesses_pkey' },
      { tablename: 'businesses', indexname: 'businesses_status_idx' },
      { tablename: 'checkpoint_cleanup_jobs', indexname: 'checkpoint_cleanup_jobs_pkey' },
      { tablename: 'checkpoint_cleanup_jobs', indexname: 'idx_checkpoint_cleanup_jobs_pending' },
      { tablename: 'checkpoint_cleanup_jobs', indexname: 'idx_checkpoint_cleanup_jobs_tenant_conv' },
      { tablename: 'conversation_handoffs', indexname: 'conversation_handoffs_business_status_idx' },
      { tablename: 'conversation_handoffs', indexname: 'conversation_handoffs_one_active_idx' },
      { tablename: 'conversation_handoffs', indexname: 'conversation_handoffs_pkey' },
      { tablename: 'conversation_messages', indexname: 'conversation_messages_conv_seq_idx' },
      { tablename: 'conversation_messages', indexname: 'conversation_messages_idempotency_unique' },
      { tablename: 'conversation_messages', indexname: 'conversation_messages_pkey' },
      { tablename: 'conversation_messages', indexname: 'conversation_messages_sequence_unique' },
      { tablename: 'conversation_turn_leases', indexname: 'conversation_turn_leases_pkey' },
      { tablename: 'conversation_turn_leases', indexname: 'idx_conversation_turn_leases_expires_at' },
      { tablename: 'conversations', indexname: 'conversations_business_active_idx' },
      { tablename: 'conversations', indexname: 'conversations_business_channel_status_idx' },
      { tablename: 'conversations', indexname: 'conversations_business_id_unique' },
      { tablename: 'conversations', indexname: 'conversations_idempotency_unique' },
      { tablename: 'conversations', indexname: 'conversations_mobile_end_user_idx' },
      { tablename: 'conversations', indexname: 'conversations_pkey' },
      { tablename: 'conversations', indexname: 'conversations_retain_until_idx' },
      { tablename: 'conversations', indexname: 'conversations_visitor_session_idx' },
      { tablename: 'document_chunks', indexname: 'document_chunks_business_version_idx' },
      { tablename: 'document_chunks', indexname: 'document_chunks_business_visibility_idx' },
      { tablename: 'document_chunks', indexname: 'document_chunks_pkey' },
      { tablename: 'document_chunks', indexname: 'document_chunks_version_index_unique' },
      { tablename: 'document_ingestion_jobs', indexname: 'document_ingestion_jobs_business_doc_idx' },
      { tablename: 'document_ingestion_jobs', indexname: 'document_ingestion_jobs_expired_lease_idx' },
      { tablename: 'document_ingestion_jobs', indexname: 'document_ingestion_jobs_lease_poll_idx' },
      { tablename: 'document_ingestion_jobs', indexname: 'document_ingestion_jobs_one_active_per_version_idx' },
      { tablename: 'document_ingestion_jobs', indexname: 'document_ingestion_jobs_pkey' },
      { tablename: 'document_versions', indexname: 'document_versions_business_document_idx' },
      { tablename: 'document_versions', indexname: 'document_versions_business_id_unique' },
      { tablename: 'document_versions', indexname: 'document_versions_document_id_unique' },
      { tablename: 'document_versions', indexname: 'document_versions_number_unique' },
      { tablename: 'document_versions', indexname: 'document_versions_one_pending_idx' },
      { tablename: 'document_versions', indexname: 'document_versions_one_ready_idx' },
      { tablename: 'document_versions', indexname: 'document_versions_pkey' },
      { tablename: 'documents', indexname: 'documents_business_active_idx' },
      { tablename: 'documents', indexname: 'documents_business_id_unique' },
      { tablename: 'documents', indexname: 'documents_business_location_idx' },
      { tablename: 'documents', indexname: 'documents_business_visibility_idx' },
      { tablename: 'documents', indexname: 'documents_pkey' },
      { tablename: 'leads', indexname: 'leads_business_created_idx' },
      { tablename: 'leads', indexname: 'leads_business_id_unique' },
      { tablename: 'leads', indexname: 'leads_business_status_idx' },
      { tablename: 'leads', indexname: 'leads_idempotency_unique' },
      { tablename: 'leads', indexname: 'leads_pkey' },
      { tablename: 'mobile_app_audit_events', indexname: 'mobile_app_audit_events_app_idx' },
      { tablename: 'mobile_app_audit_events', indexname: 'mobile_app_audit_events_pkey' },
      { tablename: 'mobile_apps', indexname: 'mobile_apps_business_id_unique' },
      { tablename: 'mobile_apps', indexname: 'mobile_apps_business_idx' },
      { tablename: 'mobile_apps', indexname: 'mobile_apps_business_package_unique' },
      { tablename: 'mobile_apps', indexname: 'mobile_apps_pkey' },
      { tablename: 'mobile_apps', indexname: 'mobile_apps_public_app_id_key' },
      { tablename: 'mobile_attestation_challenges', indexname: 'mobile_attestation_challenges_app_created_idx' },
      { tablename: 'mobile_attestation_challenges', indexname: 'mobile_attestation_challenges_challenge_hash_key' },
      { tablename: 'mobile_attestation_challenges', indexname: 'mobile_attestation_challenges_device_created_idx' },
      { tablename: 'mobile_attestation_challenges', indexname: 'mobile_attestation_challenges_pkey' },
      { tablename: 'mobile_devices', indexname: 'mobile_devices_app_fingerprint_unique' },
      { tablename: 'mobile_devices', indexname: 'mobile_devices_business_app_id_unique' },
      { tablename: 'mobile_devices', indexname: 'mobile_devices_business_app_idx' },
      { tablename: 'mobile_devices', indexname: 'mobile_devices_business_id_unique' },
      { tablename: 'mobile_devices', indexname: 'mobile_devices_pkey' },
      { tablename: 'mobile_end_users', indexname: 'mobile_end_users_business_app_id_unique' },
      { tablename: 'mobile_end_users', indexname: 'mobile_end_users_business_app_idx' },
      { tablename: 'mobile_end_users', indexname: 'mobile_end_users_business_id_unique' },
      { tablename: 'mobile_end_users', indexname: 'mobile_end_users_external_user_unique' },
      { tablename: 'mobile_end_users', indexname: 'mobile_end_users_pkey' },
      { tablename: 'mobile_identity_keys', indexname: 'mobile_identity_keys_app_idx' },
      { tablename: 'mobile_identity_keys', indexname: 'mobile_identity_keys_app_key_id_unique' },
      { tablename: 'mobile_identity_keys', indexname: 'mobile_identity_keys_pkey' },
      { tablename: 'mobile_identity_nonces', indexname: 'mobile_identity_nonces_device_created_idx' },
      { tablename: 'mobile_identity_nonces', indexname: 'mobile_identity_nonces_nonce_hash_key' },
      { tablename: 'mobile_identity_nonces', indexname: 'mobile_identity_nonces_pkey' },
      { tablename: 'mobile_push_deliveries', indexname: 'mobile_push_deliveries_claim_idx' },
      { tablename: 'mobile_push_deliveries', indexname: 'mobile_push_deliveries_device_idx' },
      { tablename: 'mobile_push_deliveries', indexname: 'mobile_push_deliveries_event_unique' },
      { tablename: 'mobile_push_deliveries', indexname: 'mobile_push_deliveries_pkey' },
      { tablename: 'mobile_push_tokens', indexname: 'mobile_push_tokens_app_idx' },
      { tablename: 'mobile_push_tokens', indexname: 'mobile_push_tokens_business_id_unique' },
      { tablename: 'mobile_push_tokens', indexname: 'mobile_push_tokens_device_unique' },
      { tablename: 'mobile_push_tokens', indexname: 'mobile_push_tokens_hash_unique' },
      { tablename: 'mobile_push_tokens', indexname: 'mobile_push_tokens_pkey' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_access_token_hash_key' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_business_id_unique' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_device_idx' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_end_user_idx' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_family_idx' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_family_live_unique' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_pkey' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_refresh_expires_idx' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_refresh_operation_id_unique' },
      { tablename: 'mobile_sessions', indexname: 'mobile_sessions_refresh_token_hash_key' },
      { tablename: 'platform_admins', indexname: 'platform_admins_active_user_idx' },
      { tablename: 'platform_admins', indexname: 'platform_admins_pkey' },
      { tablename: 'platform_admins', indexname: 'platform_admins_user_id_key' },
      { tablename: 'platform_audit_logs', indexname: 'platform_audit_logs_admin_idx' },
      { tablename: 'platform_audit_logs', indexname: 'platform_audit_logs_created_at_idx' },
      { tablename: 'platform_audit_logs', indexname: 'platform_audit_logs_pkey' },
      { tablename: 'platform_audit_logs', indexname: 'platform_audit_logs_target_idx' },
      { tablename: 'platform_setting_history', indexname: 'platform_setting_history_category_created_idx' },
      { tablename: 'platform_setting_history', indexname: 'platform_setting_history_key_created_idx' },
      { tablename: 'platform_setting_history', indexname: 'platform_setting_history_pkey' },
      { tablename: 'platform_settings', indexname: 'platform_settings_pkey' },
      { tablename: 'schema_migrations', indexname: 'schema_migrations_filename_key' },
      { tablename: 'schema_migrations', indexname: 'schema_migrations_pkey' },
      { tablename: 'staff_sessions', indexname: 'staff_sessions_active_expires_at_idx' },
      { tablename: 'staff_sessions', indexname: 'staff_sessions_pkey' },
      { tablename: 'staff_sessions', indexname: 'staff_sessions_token_hash_key' },
      { tablename: 'staff_sessions', indexname: 'staff_sessions_user_id_idx' },
      { tablename: 'subscription_plans', indexname: 'subscription_plans_active_idx' },
      { tablename: 'subscription_plans', indexname: 'subscription_plans_name_unique' },
      { tablename: 'subscription_plans', indexname: 'subscription_plans_pkey' },
      { tablename: 'tenant_ai_usage_events', indexname: 'tenant_ai_usage_events_created_idx' },
      { tablename: 'tenant_ai_usage_events', indexname: 'tenant_ai_usage_events_in_flight_key_unique' },
      { tablename: 'tenant_ai_usage_events', indexname: 'tenant_ai_usage_events_period_channel_idx' },
      { tablename: 'tenant_ai_usage_events', indexname: 'tenant_ai_usage_events_pkey' },
      { tablename: 'tenant_ai_usage_periods', indexname: 'tenant_ai_usage_periods_pkey' },
      { tablename: 'tenant_ai_usage_periods', indexname: 'tenant_ai_usage_periods_subscription_idx' },
      { tablename: 'tenant_subscriptions', indexname: 'tenant_subscriptions_business_idx' },
      { tablename: 'tenant_subscriptions', indexname: 'tenant_subscriptions_one_current_per_business_idx' },
      { tablename: 'tenant_subscriptions', indexname: 'tenant_subscriptions_pkey' },
      { tablename: 'tenant_subscriptions', indexname: 'tenant_subscriptions_status_idx' },
      { tablename: 'tenant_trial_claims', indexname: 'tenant_trial_claims_business_id_key' },
      { tablename: 'tenant_trial_claims', indexname: 'tenant_trial_claims_ends_at_idx' },
      { tablename: 'tenant_trial_claims', indexname: 'tenant_trial_claims_one_auto_per_owner_idx' },
      { tablename: 'tenant_trial_claims', indexname: 'tenant_trial_claims_pkey' },
      { tablename: 'tenant_trial_claims', indexname: 'tenant_trial_claims_subscription_idx' },
      { tablename: 'tenant_trial_events', indexname: 'tenant_trial_events_business_idx' },
      { tablename: 'tenant_trial_events', indexname: 'tenant_trial_events_claim_idx' },
      { tablename: 'tenant_trial_events', indexname: 'tenant_trial_events_pkey' },
      { tablename: 'user_credentials', indexname: 'user_credentials_pkey' },
      { tablename: 'users', indexname: 'users_email_unique' },
      { tablename: 'users', indexname: 'users_pkey' },
      { tablename: 'vector_cleanup_jobs', indexname: 'vector_cleanup_jobs_business_doc_idx' },
      { tablename: 'vector_cleanup_jobs', indexname: 'vector_cleanup_jobs_expired_lease_idx' },
      { tablename: 'vector_cleanup_jobs', indexname: 'vector_cleanup_jobs_pkey' },
      { tablename: 'vector_cleanup_jobs', indexname: 'vector_cleanup_jobs_poll_idx' },
      { tablename: 'visitor_sessions', indexname: 'visitor_sessions_business_id_unique' },
      { tablename: 'visitor_sessions', indexname: 'visitor_sessions_installation_created_idx' },
      { tablename: 'visitor_sessions', indexname: 'visitor_sessions_pkey' },
      { tablename: 'visitor_sessions', indexname: 'visitor_sessions_token_hash_key' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_business_id_unique' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_business_idx' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_endpoint_idx' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_event_endpoint_unique' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_expired_lease_idx' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_pkey' },
      { tablename: 'webhook_deliveries', indexname: 'webhook_deliveries_poll_idx' },
      { tablename: 'webhook_delivery_attempts', indexname: 'webhook_delivery_attempts_delivery_idx' },
      { tablename: 'webhook_delivery_attempts', indexname: 'webhook_delivery_attempts_number_unique' },
      { tablename: 'webhook_delivery_attempts', indexname: 'webhook_delivery_attempts_pkey' },
      { tablename: 'webhook_endpoint_secrets', indexname: 'webhook_endpoint_secrets_endpoint_idx' },
      { tablename: 'webhook_endpoint_secrets', indexname: 'webhook_endpoint_secrets_one_active' },
      { tablename: 'webhook_endpoint_secrets', indexname: 'webhook_endpoint_secrets_pkey' },
      { tablename: 'webhook_endpoints', indexname: 'webhook_endpoints_business_id_unique' },
      { tablename: 'webhook_endpoints', indexname: 'webhook_endpoints_business_idx' },
      { tablename: 'webhook_endpoints', indexname: 'webhook_endpoints_pkey' },
      { tablename: 'webhook_events', indexname: 'webhook_events_business_created_idx' },
      { tablename: 'webhook_events', indexname: 'webhook_events_business_id_unique' },
      { tablename: 'webhook_events', indexname: 'webhook_events_fact_unique' },
      { tablename: 'webhook_events', indexname: 'webhook_events_pkey' },
      { tablename: 'widget_installations', indexname: 'widget_installations_business_id_unique' },
      { tablename: 'widget_installations', indexname: 'widget_installations_business_idx' },
      { tablename: 'widget_installations', indexname: 'widget_installations_pkey' },
    ]);

    await inTransaction(async (client) => {
      await expectConstraint(client, "INSERT INTO schema_migrations (version, filename, checksum) VALUES (0, '0000_zero.sql', $1)", ['a'.repeat(64)], '23514');
      await expectConstraint(client, "INSERT INTO schema_migrations (version, filename, checksum) VALUES (99, '0099_bad.sql', 'not-sha256')", [], '23514');
      await expectConstraint(client, "INSERT INTO schema_migrations (version, filename, checksum) VALUES (99, '0001_create_users.sql', $1)", ['a'.repeat(64)], '23505');
    });
  });

  await t.test('UUID defaults and timestamp defaults exist for every core entity', async () => {
    await inTransaction(async (_client, data) => {
      const ids = new Set();
      for (const entity of Object.values(data).flat()) {
        assert.match(entity.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
        assert.ok(!ids.has(entity.id));
        ids.add(entity.id);
        assert.ok(entity.created_at instanceof Date);
        assert.ok(entity.updated_at instanceof Date);
      }
    });
  });

  await t.test('identity uniqueness, required fields, UUID types, and names are constrained', async () => {
    await inTransaction(async (client) => {
      await expectConstraint(client, "INSERT INTO users (email, display_name) VALUES ('SHARED@EXAMPLE.TEST', 'Duplicate')", [], '23505');
      for (const email of ['not-an-email', 'a@@example.test', ' spaced@example.test', 'with space@example.test', '', 'a'.repeat(250) + '@example.test']) {
        await expectConstraint(client, 'INSERT INTO users (email, display_name) VALUES ($1, $2)', [email, 'User'], '23514');
      }
      await expectConstraint(client, "INSERT INTO users (display_name) VALUES ('Missing Email')", [], '23502');
      for (const displayName of ['', '   ', ' padded ']) {
        await expectConstraint(client, 'INSERT INTO users (email, display_name) VALUES ($1, $2)', ['new@example.test', displayName], '23514');
      }
      await expectConstraint(client, "INSERT INTO businesses (id, name) VALUES ('invalid-uuid', 'Business')", [], '22P02');
      for (const name of ['', ' ', '\t', ' padded ', 'a'.repeat(161)]) {
        await expectConstraint(client, 'INSERT INTO businesses (name) VALUES ($1)', [name], '23514');
      }
      await expectConstraint(client, 'INSERT INTO businesses DEFAULT VALUES', [], '23502');
    });
  });

  await t.test('one global user can hold different roles in multiple businesses', async () => {
    await inTransaction(async (client, data) => {
      const result = await client.query('SELECT business_id, role FROM business_members WHERE user_id = $1', [data.users[0].id]);
      assert.equal(result.rows.length, 2);
      assert.equal(result.rows.find((row) => row.business_id === data.businesses[0].id).role, 'owner');
      assert.equal(result.rows.find((row) => row.business_id === data.businesses[1].id).role, 'operator');
      await expectConstraint(client, 'INSERT INTO business_members (business_id, user_id) VALUES ($1, $2)', [data.businesses[0].id, data.users[0].id], '23505');
      await expectConstraint(client, 'INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, $3)', [data.businesses[0].id, data.users[1].id, 'admin'], '23514');
      await expectConstraint(client, 'INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, NULL)', [data.businesses[0].id, data.users[1].id], '23502');
      const member = await client.query('INSERT INTO business_members (business_id, user_id) VALUES ($1, $2) RETURNING role', [data.businesses[0].id, data.users[1].id]);
      assert.equal(member.rows[0].role, 'operator');
    });
  });

  await t.test('orphan memberships/locations and missing tenant keys are rejected', async () => {
    await inTransaction(async (client, data) => {
      await expectConstraint(client, 'INSERT INTO business_members (business_id, user_id) VALUES ($1, $2)', [randomUUID(), data.users[0].id], '23503');
      await expectConstraint(client, 'INSERT INTO business_members (business_id, user_id) VALUES ($1, $2)', [data.businesses[0].id, randomUUID()], '23503');
      await expectConstraint(client, 'INSERT INTO business_members (user_id) VALUES ($1)', [data.users[0].id], '23502');
      await expectConstraint(client, "INSERT INTO business_locations (business_id, name) VALUES ($1, 'Other')", [randomUUID()], '23503');
      await expectConstraint(client, "INSERT INTO business_locations (name) VALUES ('No Tenant')", [], '23502');
      await expectConstraint(client, "INSERT INTO business_locations (business_id, name) VALUES ($1, '')", [data.businesses[0].id], '23514');
      await expectConstraint(client, "INSERT INTO business_locations (business_id, name) VALUES ($1, 'MAIN')", [data.businesses[0].id], '23505');
      // Profile and location constraints added in 0009 and 0010.
      await expectConstraint(client, "UPDATE businesses SET contact_email = 'bad-email' WHERE id = $1", [data.businesses[0].id], '23514');
      await expectConstraint(client, "UPDATE businesses SET website_url = 'ftp://example.test' WHERE id = $1", [data.businesses[0].id], '23514');
      await expectConstraint(client, "UPDATE businesses SET opening_hours = '[]'::jsonb WHERE id = $1", [data.businesses[0].id], '23514');
      await expectConstraint(client, "UPDATE business_locations SET country_code = 'usa' WHERE id = $1", [data.locations[0].id], '23514');
      await expectConstraint(client, "UPDATE business_locations SET address_line1 = '123 Main' WHERE id = $1", [data.locations[0].id], '23514');
      // Archiving an existing location frees its name for a new active location.
      await client.query('UPDATE business_locations SET archived_at = CURRENT_TIMESTAMP WHERE id = $1', [data.locations[0].id]);
      await client.query("INSERT INTO business_locations (business_id, name) VALUES ($1, 'MAIN')", [data.businesses[0].id]);
    });
  });

  await t.test('tenant-scoped queries and composite foreign keys reject cross-business links', async () => {
    await inTransaction(async (client, data) => {
      const firstBusiness = data.businesses[0].id;
      const secondLocation = data.locations[1].id;
      const hidden = await client.query('SELECT id FROM business_locations WHERE business_id = $1 AND id = $2', [firstBusiness, secondLocation]);
      assert.equal(hidden.rows.length, 0);
      const members = await client.query('SELECT user_id FROM business_members WHERE business_id = $1', [firstBusiness]);
      assert.deepEqual(members.rows, [{ user_id: data.users[0].id }]);

      // Test the published composite reference contract inside this rolled-back transaction without adding a product feature.
      await client.query(`
        CREATE TABLE tenant_link_probe (
          business_id uuid NOT NULL,
          member_id uuid NOT NULL,
          location_id uuid NOT NULL,
          FOREIGN KEY (business_id, member_id) REFERENCES business_members (business_id, id),
          FOREIGN KEY (business_id, location_id) REFERENCES business_locations (business_id, id)
        )
      `);
      const insert = 'INSERT INTO tenant_link_probe VALUES ($1, $2, $3)';
      await client.query(insert, [firstBusiness, data.members[0].id, data.locations[0].id]);
      await expectConstraint(client, insert, [firstBusiness, data.members[0].id, secondLocation], '23503');
      await expectConstraint(client, insert, [firstBusiness, data.members[1].id, data.locations[0].id], '23503');
    });
  });

  await t.test('updates advance updated_at and preserve created_at on all core tables', async () => {
    await inTransaction(async (client, data) => {
      await client.query('SELECT pg_sleep(0.02)');
      for (const [table, entity] of [
        ['users', data.users[0]], ['businesses', data.businesses[0]],
        ['business_members', data.members[0]], ['business_locations', data.locations[0]],
      ]) {
        // Table identifiers come only from the fixed list above, never external input.
        const result = await client.query(`UPDATE ${table} SET updated_at = '2000-01-01' WHERE id = $1 RETURNING *`, [entity.id]);
        assert.deepEqual(result.rows[0].created_at, entity.created_at);
        assert.ok(result.rows[0].updated_at > entity.updated_at);
      }
    });
  });

  await t.test('business deletion cascades only its own data; global member users are protected', async () => {
    await inTransaction(async (client, data) => {
      await expectConstraint(client, 'DELETE FROM users WHERE id = $1', [data.users[0].id], '23503');
      await client.query('DELETE FROM businesses WHERE id = $1', [data.businesses[0].id]);
      const members = await client.query('SELECT business_id FROM business_members');
      assert.equal(members.rows.length, 2);
      assert.ok(members.rows.every((row) => row.business_id === data.businesses[1].id));
      const locations = await client.query('SELECT business_id FROM business_locations');
      assert.deepEqual(locations.rows, [{ business_id: data.businesses[1].id }]);
      const users = await client.query('SELECT count(*)::integer AS count FROM users');
      assert.equal(users.rows[0].count, 2);
    });
  });

  await t.test('verifyMigrations detects checksum drift and validates isolated migration chains', async (subtest) => {
    const clean = await verifyMigrations({ verifyIsolated: true });
    assert.equal(clean.appliedCount, MIGRATION_COUNT);
    assert.equal(clean.totalFiles, MIGRATION_COUNT);
    assert.deepEqual(clean.pendingFiles, []);
    assert.deepEqual(clean.mismatches, []);
    assert.equal(clean.isolatedVerified, true);

    const modifiedDir = await migrationFixture(subtest);
    await writeFile(new URL('0001_create_users.sql', modifiedDir), 'SELECT 1;\n');
    const drifted = await verifyMigrations({ directory: modifiedDir, verifyIsolated: false });
    assert.equal(drifted.mismatches.length, 1);
    assert.equal(drifted.mismatches[0].version, 1);
    assert.equal(drifted.mismatches[0].expectedFilename, '0001_create_users.sql');
  });

  await t.test('edited, renamed, removed, and older inserted migrations cannot change history', async (subtest) => {
    for (const change of ['edit', 'rename', 'remove', 'older']) {
      const directory = await migrationFixture(subtest);
      const first = new URL('0001_create_users.sql', directory);
      if (change === 'edit') await writeFile(first, 'SELECT 1;');
      if (change === 'rename') await rename(first, new URL('0001_renamed.sql', directory));
      if (change === 'remove') await rm(first);
      if (change === 'older') {
        await rename(first, new URL('0099_create_users.sql', directory));
        await writeFile(first, 'SELECT 1;');
      }
      await assert.rejects(runMigrations(directory), /Migration history differs from local files/);
      const history = await postgresPool.query('SELECT count(*)::integer AS count FROM schema_migrations');
      assert.equal(history.rows[0].count, MIGRATION_COUNT);
    }
  });

  await t.test('the permanent 0039 gap is accepted, and back-filling 0039 is rejected before any SQL', async (subtest) => {
    assert.equal(ALL_VERSIONS.includes(39), false, 'version 0039 must never be reused');
    assert.ok(ALL_VERSIONS.includes(40));
    const directory = await migrationFixture(subtest);
    assert.deepEqual(await runMigrations(directory), [], 'applied ...0038, 0040 history matches the files');
    await writeFile(new URL('0039_backfill_probe.sql', directory), 'CREATE TABLE backfill_probe (id integer);');
    await assert.rejects(runMigrations(directory), /Migration history differs from local files/);
    const probe = await postgresPool.query("SELECT to_regclass('backfill_probe') AS probe");
    assert.deepEqual(probe.rows, [{ probe: null }]);
    const history = await postgresPool.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(history.rows.map((row) => row.version), ALL_VERSIONS);
  });

  await t.test('CLI database connection failures exit nonzero without credentials or raw errors', async (subtest) => {
    const url = new URL(scopedUrl);
    url.password = `intentionally-invalid-${randomUUID()}`;
    const cli = startCli(subtest, url.href);
    const [code, signal] = await cli.exited;
    assert.equal(code, 1);
    assert.equal(signal, null);
    assert.match(cli.output(), /Unable to prepare database migrations/);
    assert.ok(!cli.output().includes(url.href));
    assert.ok(!cli.output().includes(url.password));
    assert.ok(!cli.output().includes('password authentication failed'));
  });

  await t.test('a later failed batch preserves prior history and supports correction and retry', async (subtest) => {
    const directory = await migrationFixture(subtest);
    await writeFile(new URL('0098_pending.sql', directory), 'CREATE TABLE pending_probe (id integer); INSERT INTO pending_probe VALUES (42);');
    const failingFile = new URL('0099_failure.sql', directory);
    await writeFile(failingFile, 'CREATE TABLE partial_probe (id integer); SELECT nonexistent_private_function();');
    await assert.rejects(runMigrations(directory), /Database migrations failed/);
    const rolledBack = await postgresPool.query("SELECT to_regclass('pending_probe') AS pending, to_regclass('partial_probe') AS partial");
    assert.deepEqual(rolledBack.rows, [{ pending: null, partial: null }]);
    const history = await postgresPool.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(history.rows.map((row) => row.version), ALL_VERSIONS);

    await writeFile(failingFile, 'CREATE TABLE corrected_probe (id integer);');
    assert.deepEqual(await runMigrations(directory), ['0098_pending.sql', '0099_failure.sql']);
    assert.deepEqual(await runMigrations(directory), []);
    const inserted = await postgresPool.query('SELECT id FROM pending_probe');
    assert.deepEqual(inserted.rows, [{ id: 42 }]);
  });
});
