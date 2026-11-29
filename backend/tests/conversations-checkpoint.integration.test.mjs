import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  acquireConversationTurnLease,
  createPlaygroundConversation,
  enqueueCheckpointCleanupJob,
  processPendingCheckpointCleanupJobs,
  purgeConversationForTenant,
  releaseConversationTurnLease,
  renewConversationTurnLease,
  verifyConversationTurnLease,
} from '../dist/modules/conversations/conversations.repository.js';
import { postgresPool } from '../dist/integrations/database/postgres.js';
import { runMigrations } from '../dist/integrations/database/migrations.js';

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

test(
  'live conversation turn lease serialization and durable checkpoint cleanup retry',
  { skip: !hasLiveDb },
  async () => {
    await runMigrations();

    const businessId = randomUUID();
    const userId = randomUUID();
    const assistantId = randomUUID();
    const assistantVersionId = randomUUID();

    await postgresPool.query(
      `INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Lease Test User')`,
      [userId, `lease-${userId}@example.com`],
    );
    await postgresPool.query(
      `INSERT INTO businesses (id, name) VALUES ($1, 'Lease Biz')`,
      [businessId],
    );
    await postgresPool.query(
      `INSERT INTO assistants (id, business_id) VALUES ($1, $2)`,
      [assistantId, businessId],
    );
    await postgresPool.query(
      `INSERT INTO assistant_versions (
         id, business_id, assistant_id, version_number, status, display_name,
         welcome_message, system_instructions, fallback_message, language, tone,
         model_settings, allowed_tools, allowed_knowledge_scopes, knowledge_location_scope, published_at
       ) VALUES (
         $1, $2, $3, 1, 'published', 'Lease Assistant',
         'Hello!', 'Help users.', 'Fallback.', 'en', 'professional',
         '{"temperature":0.2,"maxOutputTokens":512,"maxContextMessages":6}'::jsonb,
         '{}', '{public}', 'business_wide', CURRENT_TIMESTAMP
       )`,
      [assistantVersionId, businessId, assistantId],
    );

    try {
      const { conversation } = await createPlaygroundConversation(businessId, userId, {
        assistantId,
        locationId: null,
        channel: 'playground',
        status: 'active',
        idempotencyKey: null,
      });

      // 1. Concurrent turn lease serialization across simulated instances
      const req1 = `req-${randomUUID()}`;
      const req2 = `req-${randomUUID()}`;
      assert.equal(
        await acquireConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: req1,
          ttlMs: 10_000,
        }),
        true,
      );
      assert.equal(
        await acquireConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: req2,
          ttlMs: 10_000,
        }),
        false,
      );
      await releaseConversationTurnLease(businessId, conversation.id, req1);
      assert.equal(
        await acquireConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: req2,
          ttlMs: 10_000,
        }),
        true,
      );
      await releaseConversationTurnLease(businessId, conversation.id, req2);

      // 1b. Ownership token mismatch, lease expiration, renewal, and stale-worker protection
      const staleReq = `req-stale-${randomUUID()}`;
      const newReq = `req-new-${randomUUID()}`;
      assert.equal(
        await acquireConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: staleReq,
          ttlMs: 40,
        }),
        true,
      );
      // Wrong ownership token cannot renew or release
      assert.equal(
        await renewConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: newReq,
          ttlMs: 5000,
        }),
        false,
      );
      assert.equal(
        await releaseConversationTurnLease(businessId, conversation.id, newReq),
        false,
      );

      await new Promise((resolve) => setTimeout(resolve, 60));

      // Expired lease can be taken over by newReq; staleReq is now rejected
      assert.equal(
        await acquireConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: newReq,
          ttlMs: 5000,
        }),
        true,
      );
      assert.equal(
        await verifyConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: staleReq,
        }),
        false,
      );
      assert.equal(
        await renewConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: staleReq,
          ttlMs: 5000,
        }),
        false,
      );
      assert.equal(
        await verifyConversationTurnLease({
          businessId,
          conversationId: conversation.id,
          requestId: newReq,
        }),
        true,
      );
      assert.equal(
        await releaseConversationTurnLease(businessId, conversation.id, newReq),
        true,
      );

      // 2. Checkpoint cleanup survives conversation purge and retries after transient failure
      const purged = await purgeConversationForTenant(businessId, conversation.id);
      assert.equal(purged, true);

      const job = await enqueueCheckpointCleanupJob({
        businessId,
        conversationId: conversation.id,
        reason: 'purge',
      });
      assert.equal(job.status, 'pending');

      const failRun = await processPendingCheckpointCleanupJobs(async () => {
        throw new Error('AI service down');
      });
      assert.equal(failRun.failed >= 1, true);

      // Reset next_retry_at to now so we can verify recovery retry immediately
      await postgresPool.query(
        `UPDATE checkpoint_cleanup_jobs SET next_retry_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [job.id],
      );

      let deletedThread = false;
      const okRun = await processPendingCheckpointCleanupJobs(async (bid, cid) => {
        if (bid === businessId && cid === conversation.id) {
          deletedThread = true;
        }
      });
      assert.equal(okRun.completed >= 1, true);
      assert.equal(deletedThread, true);
    } finally {
      await postgresPool.query(`DELETE FROM businesses WHERE id = $1`, [businessId]);
      await postgresPool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    }
  },
);

