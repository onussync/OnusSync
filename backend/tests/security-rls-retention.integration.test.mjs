import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test(
  'PostgreSQL RLS enforces fail-closed tenant isolation and automated retention purges across stores',
  { skip: !databaseUrl && 'TEST_DATABASE_URL is not configured', timeout: 45_000 },
  async (t) => {
    const schema = `onussync_rls_test_${randomUUID().replaceAll('-', '')}`;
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
    const { runRetentionPurgeOnce } = await import(
      '../dist/modules/conversations/conversations.service.js'
    );

    await runMigrations();

    const bizA = randomUUID();
    const bizB = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();
    const assistantA = randomUUID();
    const assistantB = randomUUID();
    const assistantVerA = randomUUID();
    const assistantVerB = randomUUID();
    const convAExpired = randomUUID();
    const convAActive = randomUUID();
    const convB = randomUUID();
    const expiredSessionId = randomUUID();
    const activeSessionId = randomUUID();

    await postgresPool.query(
      `INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'User A'), ($3, $4, 'User B')`,
      [userA, `a-${bizA}@example.com`, userB, `b-${bizB}@example.com`],
    );
    await postgresPool.query(
      `INSERT INTO businesses (id, name) VALUES ($1, 'Tenant A'), ($2, 'Tenant B')`,
      [bizA, bizB],
    );
    await postgresPool.query(
      `INSERT INTO assistants (id, business_id) VALUES ($1, $2), ($3, $4)`,
      [assistantA, bizA, assistantB, bizB],
    );
    await postgresPool.query(
      `INSERT INTO assistant_versions (
         id, business_id, assistant_id, version_number, status, display_name,
         welcome_message, system_instructions, fallback_message, model_settings
       )
       VALUES
         ($1, $2, $3, 1, 'draft', 'Bot A', 'Welcome A', 'Prompt A', 'Fallback A', '{}'::jsonb),
         ($4, $5, $6, 1, 'draft', 'Bot B', 'Welcome B', 'Prompt B', 'Fallback B', '{}'::jsonb)`,
      [assistantVerA, bizA, assistantA, assistantVerB, bizB, assistantB],
    );
    await postgresPool.query(
      `INSERT INTO conversations (
         id, business_id, assistant_id, assistant_version_id, channel, status, created_at, retain_until
       )
       VALUES
         ($1, $2, $3, $4, 'playground', 'active', CURRENT_TIMESTAMP - INTERVAL '5 days', CURRENT_TIMESTAMP - INTERVAL '2 days'),
         ($5, $2, $3, $4, 'playground', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '30 days'),
         ($6, $7, $8, $9, 'playground', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '30 days')`,
      [convAExpired, bizA, assistantA, assistantVerA, convAActive, convB, bizB, assistantB, assistantVerB],
    );
    await postgresPool.query(
      `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content)
       VALUES
         ($1, $2, 1, 'user', 'expired secret'),
         ($1, $3, 1, 'user', 'active message'),
         ($4, $5, 1, 'user', 'tenant b secret')`,
      [bizA, convAExpired, convAActive, bizB, convB],
    );

    const installId = randomUUID();
    await postgresPool.query(
      `INSERT INTO widget_installations (id, business_id, assistant_id, name, allowed_origins)
       VALUES ($1, $2, $3, 'Test Widget', ARRAY['https://example.com'])`,
      [installId, bizA, assistantA],
    );
    const expHash = createHash('sha256').update(`exp-${bizA}`).digest('hex');
    const actHash = createHash('sha256').update(`act-${bizA}`).digest('hex');
    await postgresPool.query(
      `INSERT INTO visitor_sessions (id, business_id, installation_id, token_hash, origin, created_at, expires_at)
       VALUES
         ($1, $2, $3, $4, 'https://example.com', CURRENT_TIMESTAMP - INTERVAL '2 days', CURRENT_TIMESTAMP - INTERVAL '1 day'),
         ($5, $2, $3, $6, 'https://example.com', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [expiredSessionId, bizA, installId, expHash, activeSessionId, actHash],
    );

    // 1. RLS: Tenant A sees only Tenant A rows.
    const rlsReadA = await runWithTenantRls(bizA, async (client) => {
      const convs = await client.query(`SELECT id FROM conversations ORDER BY id`);
      const msgs = await client.query(`SELECT content FROM conversation_messages`);
      return { convIds: convs.rows.map((r) => r.id), contents: msgs.rows.map((r) => r.content) };
    });
    assert.equal(rlsReadA.convIds.length, 2);
    assert.ok(!rlsReadA.convIds.includes(convB));
    assert.ok(!rlsReadA.contents.includes('tenant b secret'));

    // 2. RLS: Tenant A cannot insert or update Tenant B rows.
    await assert.rejects(
      () =>
        runWithTenantRls(bizA, (client) =>
          client.query(
            `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content)
             VALUES ($1, $2, 2, 'user', 'cross-tenant write')`,
            [bizB, convB],
          ),
        ),
      (err) => err?.code === '42501',
    );

    const updateCount = await runWithTenantRls(bizA, async (client) => {
      const res = await client.query(
        `UPDATE conversations SET status = 'closed' WHERE id = $1`,
        [convB],
      );
      return res.rowCount;
    });
    assert.equal(updateCount, 0);

    // 3. RLS: Unset app.current_business_id fails closed under onussync_tenant_app.
    const client = await postgresPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE onussync_tenant_app');
      const emptyRead = await client.query(`SELECT id FROM conversations`);
      assert.equal(emptyRead.rows.length, 0);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    // 4. Automated retention & cross-store deletion: first pass fails checkpoint cleanup -> retries.
    const deletedCheckpoints = [];
    const firstPass = await runRetentionPurgeOnce({
      deleteCheckpointsFn: async () => {
        throw new Error('AI service unavailable');
      },
    });
    assert.equal(firstPass.purgedConversations, 1);
    assert.equal(firstPass.purgedVisitorSessions, 1);
    assert.equal(firstPass.checkpointCleanup.processed, 1);
    assert.equal(firstPass.checkpointCleanup.failed, 1);

    const remainingConvs = await postgresPool.query(`SELECT id FROM conversations`);
    assert.deepEqual(
      remainingConvs.rows.map((r) => r.id).sort(),
      [convAActive, convB].sort(),
    );

    const remainingSessions = await postgresPool.query(`SELECT id FROM visitor_sessions`);
    assert.deepEqual(
      remainingSessions.rows.map((r) => r.id),
      [activeSessionId],
    );

    // Simulate backoff elapsed, then run second pass where AI checkpoint delete succeeds.
    await postgresPool.query(
      `UPDATE checkpoint_cleanup_jobs SET next_retry_at = CURRENT_TIMESTAMP - INTERVAL '1 second'`,
    );
    const secondPass = await runRetentionPurgeOnce({
      deleteCheckpointsFn: async (businessId, conversationId) => {
        deletedCheckpoints.push({ businessId, conversationId });
      },
    });
    assert.equal(secondPass.purgedConversations, 0);
    assert.equal(secondPass.checkpointCleanup.completed, 1);
    assert.deepEqual(deletedCheckpoints, [{ businessId: bizA, conversationId: convAExpired }]);
  },
);
