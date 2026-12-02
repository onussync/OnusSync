-- Mobile 06: give each refresh-token generation a stable operation ID and retain an encrypted,
-- short-lived copy of the exact rotation response so a client can recover an ambiguous response.
ALTER TABLE mobile_sessions
    ADD COLUMN refresh_operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN refresh_replay_until timestamptz,
    ADD COLUMN refresh_replay_ciphertext text,
    ADD CONSTRAINT mobile_sessions_refresh_operation_id_unique UNIQUE (refresh_operation_id),
    ADD CONSTRAINT mobile_sessions_refresh_replay_consistent CHECK (
        (refresh_replay_until IS NULL) = (refresh_replay_ciphertext IS NULL)
        AND (refresh_replay_until IS NULL OR rotated_at IS NOT NULL)
    );
