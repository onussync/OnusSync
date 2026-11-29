-- Phase 08 Step 08.02: Dedicated LangGraph checkpoint schema, least-privilege role,
-- per-conversation turn serialization leases, and durable checkpoint cleanup jobs.

DO $$
BEGIN
  -- Serialize cluster/schema-global DDL across parallel test schemas.
  PERFORM pg_advisory_xact_lock(hashtext('onussync_langgraph_checkpoint_ddl'));

  CREATE SCHEMA IF NOT EXISTS langgraph_checkpoints;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onussync_ai_checkpoint') THEN
    CREATE ROLE onussync_ai_checkpoint NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;

  -- Restrict the AI checkpoint role strictly to langgraph_checkpoints; deny business schema access.
  REVOKE ALL ON SCHEMA public FROM onussync_ai_checkpoint;
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM onussync_ai_checkpoint;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM onussync_ai_checkpoint;

  GRANT USAGE, CREATE ON SCHEMA langgraph_checkpoints TO onussync_ai_checkpoint;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA langgraph_checkpoints TO onussync_ai_checkpoint;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA langgraph_checkpoints TO onussync_ai_checkpoint;
  ALTER DEFAULT PRIVILEGES IN SCHEMA langgraph_checkpoints
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO onussync_ai_checkpoint;
  ALTER DEFAULT PRIVILEGES IN SCHEMA langgraph_checkpoints
    GRANT USAGE, SELECT ON SEQUENCES TO onussync_ai_checkpoint;
END
$$;

-- Per-conversation turn lease for cross-instance serialization without holding DB connections across LLM calls.
CREATE TABLE IF NOT EXISTS conversation_turn_leases (
  conversation_id UUID PRIMARY KEY,
  business_id UUID NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT fk_turn_leases_conversation
    FOREIGN KEY (business_id, conversation_id)
    REFERENCES conversations (business_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_conversation_turn_leases_expires_at
  ON conversation_turn_leases (expires_at);

-- Durable checkpoint cleanup jobs (intentionally no FK to conversations so purge survives).
CREATE TABLE IF NOT EXISTS checkpoint_cleanup_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL,
  thread_id VARCHAR(160) NOT NULL,
  reason VARCHAR(32) NOT NULL CHECK (reason IN ('soft_delete', 'purge', 'retention')),
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries INTEGER NOT NULL DEFAULT 5 CHECK (max_retries BETWEEN 1 AND 20),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_error_code VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_cleanup_jobs_pending
  ON checkpoint_cleanup_jobs (status, next_retry_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_checkpoint_cleanup_jobs_tenant_conv
  ON checkpoint_cleanup_jobs (business_id, conversation_id);

DROP TRIGGER IF EXISTS trg_checkpoint_cleanup_jobs_updated_at ON checkpoint_cleanup_jobs;
CREATE TRIGGER trg_checkpoint_cleanup_jobs_updated_at
  BEFORE UPDATE ON checkpoint_cleanup_jobs
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

