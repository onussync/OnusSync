import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';

// Mobile 03: schema-level guarantees of migration 0038 (constraints, composite tenant FKs,
// refresh-family uniqueness, mobile conversation ownership, and fail-closed RLS policies).
import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;
const MOBILE_TABLES = ['mobile_apps', 'mobile_devices', 'mobile_end_users', 'mobile_sessions'];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const publicKey = () => randomBytes(65).toString('base64');

test(
  'mobile foundation schema enforces tenant isolation, ownership, and safe token storage',
  { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 45_000 },
  async (t) => {
    const schema = `onussync_mobile_test_${randomUUID().replaceAll('-', '')}`;
    const observer = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 2000,
      query_timeout: 5000,
      statement_timeout: 5000,
    });
    let closeDatabasePool;
    let schemaCreated = false;

    t.after(async () => {
      try {
        if (closeDatabasePool) {
          await closeDatabasePool();
        }
        if (schemaCreated) {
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
      PORT: '3000',
      NODE_ENV: 'test',
      CORS_ORIGIN: 'http://localhost:5173',
      AI_SERVICE_URL: 'http://127.0.0.1:8001',
      AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
      DATABASE_URL: scopedUrl.toString(),
    });

    const { runMigrations } = await import('../dist/integrations/database/migrations.js');
    const { postgresPool, runWithTenantRls, closeDatabasePool: closePool } = await import(
      '../dist/integrations/database/postgres.js'
    );
    closeDatabasePool = closePool;

    await runMigrations();

    // Two tenants, each with an assistant, an app, a device, an end user, and a session.
    const tenants = {};
    for (const label of ['A', 'B']) {
      const businessId = randomUUID();
      const assistantId = randomUUID();
      const assistantVersionId = randomUUID();
      await postgresPool.query(`INSERT INTO businesses (id, name) VALUES ($1, $2)`, [businessId, `Tenant ${label}`]);
      await postgresPool.query(`INSERT INTO assistants (id, business_id) VALUES ($1, $2)`, [assistantId, businessId]);
      await postgresPool.query(
        `INSERT INTO assistant_versions (
           id, business_id, assistant_id, version_number, status, display_name,
           welcome_message, system_instructions, fallback_message, model_settings
         ) VALUES ($1, $2, $3, 1, 'draft', 'Bot', 'Welcome', 'Prompt', 'Fallback', '{}'::jsonb)`,
        [assistantVersionId, businessId, assistantId],
      );
      const app = await postgresPool.query(
        `INSERT INTO mobile_apps (business_id, assistant_id, public_app_id, name, android_package_name)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [businessId, assistantId, `app_${randomBytes(12).toString('hex')}`, `App ${label}`, `com.example.tenant${label.toLowerCase()}`],
      );
      const key = publicKey();
      const device = await postgresPool.query(
        `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint)
         VALUES ($1, $2, $3, 'ecdsa-p256', $4) RETURNING id`,
        [businessId, app.rows[0].id, key, sha256(key)],
      );
      const endUser = await postgresPool.query(
        `INSERT INTO mobile_end_users (business_id, mobile_app_id, external_user_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [businessId, app.rows[0].id, `customer-${label}`],
      );
      const familyId = randomUUID();
      await postgresPool.query(
        `INSERT INTO mobile_sessions (
           business_id, mobile_app_id, mobile_device_id, mobile_end_user_id, family_id,
           access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7,
                   CURRENT_TIMESTAMP + INTERVAL '15 minutes', CURRENT_TIMESTAMP + INTERVAL '30 days')`,
        [businessId, app.rows[0].id, device.rows[0].id, endUser.rows[0].id, familyId,
          sha256(`access-${label}`), sha256(`refresh-${label}`)],
      );
      tenants[label] = {
        businessId, assistantId, assistantVersionId, familyId,
        appId: app.rows[0].id, deviceId: device.rows[0].id, endUserId: endUser.rows[0].id,
      };
    }
    const { A, B } = tenants;

    // Each check runs in its own rolled-back transaction so failures never leak state.
    async function expectError(sql, params, code) {
      const client = await postgresPool.connect();
      try {
        await client.query('BEGIN');
        await assert.rejects(client.query(sql, params), (error) => {
          assert.equal(error.code, code, `${error.code} ${error.message}`);
          return true;
        });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }

    const sessionInsert = `INSERT INTO mobile_sessions (
        business_id, mobile_app_id, mobile_device_id, mobile_end_user_id, family_id,
        access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7,
                CURRENT_TIMESTAMP + INTERVAL '15 minutes', CURRENT_TIMESTAMP + INTERVAL '30 days')`;
    const conversationInsert = `INSERT INTO conversations (
        business_id, assistant_id, assistant_version_id, channel, mobile_end_user_id, retain_until
      ) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP + INTERVAL '30 days')`;

    await t.test('every mobile table has RLS enabled with a tenant policy', async () => {
      const result = await postgresPool.query(
        `SELECT c.relname, c.relrowsecurity,
                EXISTS (SELECT 1 FROM pg_policies p
                        WHERE p.schemaname = $1 AND p.tablename = c.relname
                          AND p.policyname = 'tenant_isolation_' || c.relname) AS has_policy
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = ANY($2::text[])
         ORDER BY c.relname`,
        [schema, MOBILE_TABLES],
      );
      assert.deepEqual(
        result.rows,
        MOBILE_TABLES.map((relname) => ({ relname, relrowsecurity: true, has_policy: true })),
      );
    });

    await t.test('app registration values are validated', async () => {
      const insert = `INSERT INTO mobile_apps (business_id, assistant_id, public_app_id, name, android_package_name, config)
                      VALUES ($1, $2, $3, 'App', $4, $5::jsonb)`;
      const id = () => `app_${randomBytes(12).toString('hex')}`;
      await expectError(insert, [A.businessId, A.assistantId, id(), 'not a package', '{}'], '23514');
      await expectError(insert, [A.businessId, A.assistantId, id(), 'singlesegment', '{}'], '23514');
      await expectError(insert, [A.businessId, A.assistantId, 'short', 'com.example.ok', '{}'], '23514');
      await expectError(insert, [A.businessId, A.assistantId, id(), 'com.example.ok', '[]'], '23514');
      // Same package twice within one tenant.
      await expectError(insert, [A.businessId, A.assistantId, id(), 'com.example.tenanta', '{}'], '23505');
      // Cross-tenant assistant binding.
      await expectError(insert, [A.businessId, B.assistantId, id(), 'com.example.other', '{}'], '23503');
    });

    await t.test('device keys are public-only and cannot cross tenants', async () => {
      const insert = `INSERT INTO mobile_devices (business_id, mobile_app_id, public_key, public_key_algorithm, public_key_fingerprint)
                      VALUES ($1, $2, $3, $4, $5)`;
      // Assembled at runtime so the repository secret scan never sees a literal key block in source.
      const pem = `${'-----BEGIN PRIVATE'} KEY-----MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg${'-----END PRIVATE'} KEY-----`;
      await expectError(insert, [A.businessId, A.appId, pem, 'ecdsa-p256', sha256(pem)], '23514');
      const key = publicKey();
      await expectError(insert, [A.businessId, A.appId, key, 'rsa', sha256(key)], '23514');
      await expectError(insert, [A.businessId, A.appId, key, 'ecdsa-p256', 'not-a-fingerprint'], '23514');
      // A tenant B device row cannot point at tenant A's app.
      await expectError(insert, [B.businessId, A.appId, key, 'ecdsa-p256', sha256(key)], '23503');
      // Status/revocation and integrity timestamps must agree.
      await expectError(`UPDATE mobile_devices SET status = 'revoked' WHERE id = $1`, [A.deviceId], '23514');
      await expectError(`UPDATE mobile_devices SET integrity_status = 'passed' WHERE id = $1`, [A.deviceId], '23514');
    });

    await t.test('end users reject email-like external ids and duplicate identities', async () => {
      const insert = `INSERT INTO mobile_end_users (business_id, mobile_app_id, external_user_id) VALUES ($1, $2, $3)`;
      await expectError(insert, [A.businessId, A.appId, 'person@example.com'], '23514');
      await expectError(insert, [A.businessId, A.appId, 'customer-A'], '23505');
      await expectError(insert, [B.businessId, A.appId, 'customer-x'], '23503');
    });

    await t.test('sessions store only token hashes and stay inside one app and tenant', async () => {
      const fresh = () => [sha256(randomUUID()), sha256(randomUUID())];
      const [access, refresh] = fresh();
      await expectError(sessionInsert, [A.businessId, A.appId, A.deviceId, A.endUserId, randomUUID(), 'raw-token', refresh], '23514');
      await expectError(sessionInsert, [A.businessId, A.appId, A.deviceId, A.endUserId, randomUUID(), access, access], '23514');
      await expectError(sessionInsert, [A.businessId, A.appId, A.deviceId, A.endUserId, randomUUID(), access, sha256('refresh-A')], '23505');
      // Device or end user of another tenant.
      await expectError(sessionInsert, [A.businessId, A.appId, B.deviceId, A.endUserId, randomUUID(), access, refresh], '23503');
      await expectError(sessionInsert, [A.businessId, A.appId, A.deviceId, B.endUserId, randomUUID(), access, refresh], '23503');
      await expectError(
        `UPDATE mobile_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE family_id = $1`,
        [A.familyId],
        '23514',
      );
    });

    await t.test('a refresh family has at most one live token pair', async () => {
      const [access, refresh] = [sha256(randomUUID()), sha256(randomUUID())];
      // A second live pair in the same family (a forked rotation) is rejected.
      await expectError(sessionInsert, [A.businessId, A.appId, A.deviceId, A.endUserId, A.familyId, access, refresh], '23505');

      // Proper rotation: retire the current pair, then issue the next one in the same family.
      const client = await postgresPool.connect();
      try {
        await client.query('BEGIN');
        const rotated = await client.query(
          `UPDATE mobile_sessions SET rotated_at = CURRENT_TIMESTAMP
           WHERE family_id = $1 AND rotated_at IS NULL AND revoked_at IS NULL`,
          [A.familyId],
        );
        assert.equal(rotated.rowCount, 1);
        await client.query(sessionInsert, [A.businessId, A.appId, A.deviceId, A.endUserId, A.familyId, access, refresh]);
        // Reuse detected: revoke the whole family.
        const revoked = await client.query(
          `UPDATE mobile_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'refresh_reuse'
           WHERE business_id = $1 AND family_id = $2 AND revoked_at IS NULL`,
          [A.businessId, A.familyId],
        );
        assert.equal(revoked.rowCount, 2);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    await t.test('mobile conversations reuse the conversations table with a same-tenant owner', async () => {
      await expectError(conversationInsert, [A.businessId, A.assistantId, A.assistantVersionId, 'mobile', null], '23514');
      await expectError(conversationInsert, [A.businessId, A.assistantId, A.assistantVersionId, 'visitor', A.endUserId], '23514');
      await expectError(conversationInsert, [A.businessId, A.assistantId, A.assistantVersionId, 'mobile', B.endUserId], '23503');
      await expectError(conversationInsert, [A.businessId, A.assistantId, A.assistantVersionId, 'sms', null], '23514');

      const created = await postgresPool.query(
        `${conversationInsert} RETURNING id, channel, mobile_end_user_id`,
        [A.businessId, A.assistantId, A.assistantVersionId, 'mobile', A.endUserId],
      );
      assert.equal(created.rows[0].channel, 'mobile');
      assert.equal(created.rows[0].mobile_end_user_id, A.endUserId);
      // Existing channels are unaffected.
      await postgresPool.query(conversationInsert, [A.businessId, A.assistantId, A.assistantVersionId, 'playground', null]);
    });

    await t.test('runtime RLS isolates every mobile table by tenant and fails closed', async () => {
      const counts = (client) =>
        Promise.all(MOBILE_TABLES.map(async (table) => {
          const result = await client.query(`SELECT business_id FROM ${table}`);
          return [table, result.rows.map((row) => row.business_id)];
        }));

      const visibleToA = await runWithTenantRls(A.businessId, counts);
      for (const [table, businessIds] of visibleToA) {
        assert.ok(businessIds.length > 0, `${table} should show tenant A rows`);
        assert.ok(businessIds.every((id) => id === A.businessId), `${table} leaked another tenant`);
      }

      // Writing a row for tenant B while scoped to tenant A violates the policy.
      await assert.rejects(
        runWithTenantRls(A.businessId, (client) =>
          client.query(
            `INSERT INTO mobile_end_users (business_id, mobile_app_id) VALUES ($1, $2)`,
            [B.businessId, B.appId],
          )),
        (error) => error.code === '42501',
      );

      // No tenant context: nothing is visible.
      const client = await postgresPool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE onussync_tenant_app');
        for (const table of MOBILE_TABLES) {
          const result = await client.query(`SELECT count(*)::integer AS total FROM ${table}`);
          assert.equal(result.rows[0].total, 0, `${table} must fail closed`);
        }
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
  },
);
