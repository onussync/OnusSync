-- Phase 08 Step 08.03: Slot capacity tracking, durable approval requests & audit events,
-- and persistent human handoff & conversation ownership.

ALTER TABLE appointment_slots
  ADD COLUMN IF NOT EXISTS confirmed_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE appointment_slots
  DROP CONSTRAINT IF EXISTS appointment_slots_confirmed_count_valid;

ALTER TABLE appointment_slots
  ADD CONSTRAINT appointment_slots_confirmed_count_valid
  CHECK (confirmed_count >= 0 AND confirmed_count <= capacity);

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS assigned_operator_user_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS handoff_reason TEXT NULL;

ALTER TABLE conversations
  DROP CONSTRAINT IF EXISTS conversations_handoff_reason_valid;

ALTER TABLE conversations
  ADD CONSTRAINT conversations_handoff_reason_valid
  CHECK (handoff_reason IS NULL OR char_length(handoff_reason) <= 500);

CREATE TABLE IF NOT EXISTS approval_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  location_id UUID NULL,
  conversation_id UUID NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('confirm_booking')),
  target_resource_type TEXT NOT NULL CHECK (target_resource_type IN ('booking_request')),
  target_resource_id UUID NOT NULL,
  action_version INTEGER NOT NULL DEFAULT 1 CHECK (action_version >= 1),
  argument_hash TEXT NOT NULL CHECK (argument_hash ~ '^[0-9a-f]{64}$'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
  expires_at TIMESTAMPTZ NOT NULL,
  requested_by_user_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  decided_by_user_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NULL,
  decision_reason TEXT NULL CHECK (decision_reason IS NULL OR char_length(decision_reason) <= 1000),
  thread_id TEXT NULL CHECK (thread_id IS NULL OR char_length(thread_id) BETWEEN 1 AND 160),
  workflow_run_id TEXT NULL CHECK (workflow_run_id IS NULL OR char_length(workflow_run_id) BETWEEN 1 AND 128),
  interrupt_id TEXT NULL CHECK (interrupt_id IS NULL OR char_length(interrupt_id) BETWEEN 1 AND 128),
  resume_status TEXT NOT NULL DEFAULT 'not_needed' CHECK (resume_status IN ('not_needed', 'pending', 'completed', 'failed')),
  resumed_message_id UUID NULL,
  idempotency_key TEXT NULL CHECK (
    idempotency_key IS NULL OR (
      idempotency_key = btrim(idempotency_key)
      AND char_length(idempotency_key) BETWEEN 1 AND 128
      AND idempotency_key ~ '[^[:space:]]'
    )
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT approval_requests_business_id_unique UNIQUE (business_id, id),
  CONSTRAINT approval_requests_business_location_fk
    FOREIGN KEY (business_id, location_id)
    REFERENCES business_locations (business_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT approval_requests_business_conversation_fk
    FOREIGN KEY (business_id, conversation_id)
    REFERENCES conversations (business_id, id)
    ON DELETE SET NULL,
  CONSTRAINT approval_requests_business_booking_fk
    FOREIGN KEY (business_id, target_resource_id)
    REFERENCES booking_requests (business_id, id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_one_pending_per_target_idx
  ON approval_requests (business_id, target_resource_type, target_resource_id)
  WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_idempotency_unique
  ON approval_requests (business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS approval_requests_business_status_idx
  ON approval_requests (business_id, status, expires_at ASC, created_at DESC);

CREATE INDEX IF NOT EXISTS approval_requests_business_conv_idx
  ON approval_requests (business_id, conversation_id, status)
  WHERE conversation_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_approval_requests_updated_at ON approval_requests;
CREATE TRIGGER trg_approval_requests_updated_at
  BEFORE UPDATE ON approval_requests
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS approval_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  approval_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('created', 'approved', 'rejected', 'expired', 'cancelled', 'resume_succeeded', 'resume_failed')
  ),
  actor_user_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  previous_status TEXT NULL,
  new_status TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT approval_audit_events_approval_fk
    FOREIGN KEY (business_id, approval_id)
    REFERENCES approval_requests (business_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS approval_audit_events_approval_idx
  ON approval_audit_events (business_id, approval_id, created_at ASC);

CREATE TABLE IF NOT EXISTS conversation_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  location_id UUID NULL,
  conversation_id UUID NOT NULL,
  requested_by_actor_type TEXT NOT NULL CHECK (requested_by_actor_type IN ('staff', 'visitor', 'ai')),
  requested_by_user_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  assigned_operator_user_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'resolved', 'cancelled')),
  reason TEXT NOT NULL CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 500),
  accepted_at TIMESTAMPTZ NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT conversation_handoffs_business_location_fk
    FOREIGN KEY (business_id, location_id)
    REFERENCES business_locations (business_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT conversation_handoffs_business_conversation_fk
    FOREIGN KEY (business_id, conversation_id)
    REFERENCES conversations (business_id, id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS conversation_handoffs_one_active_idx
  ON conversation_handoffs (business_id, conversation_id)
  WHERE status IN ('pending', 'accepted');

CREATE INDEX IF NOT EXISTS conversation_handoffs_business_status_idx
  ON conversation_handoffs (business_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_conversation_handoffs_updated_at ON conversation_handoffs;
CREATE TRIGGER trg_conversation_handoffs_updated_at
  BEFORE UPDATE ON conversation_handoffs
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
