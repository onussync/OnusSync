-- Mobile 06 (0042): device authentication and session management.
-- 0038 (mobile_sessions), 0040 and 0041 are applied and are not modified. mobile_sessions already
-- has everything token rotation needs (hashed tokens, family_id, rotated_at, revoked_at), so this
-- migration only adds what authentication lacks:
--   1. Challenges for device authentication, bound to one registered device.
--   2. A stable (anonymous) mobile end user per device, because mobile_sessions.mobile_end_user_id
--      is NOT NULL and conversations are owned by the end user, not by a rotating session.
--   3. Audit actions for session and device lifecycle events.

-- 1. A device-authentication challenge is issued for an already registered device and may only be
-- spent by that device's key. The composite FK keeps the device in the same tenant and app.
ALTER TABLE mobile_attestation_challenges
    DROP CONSTRAINT mobile_attestation_challenges_purpose_valid;

ALTER TABLE mobile_attestation_challenges
    ADD CONSTRAINT mobile_attestation_challenges_purpose_valid CHECK (
        purpose IN ('installation_registration', 'device_authentication')
    );

ALTER TABLE mobile_attestation_challenges
    ADD COLUMN mobile_device_id uuid NULL;

ALTER TABLE mobile_attestation_challenges
    ADD CONSTRAINT mobile_attestation_challenges_device_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_device_id)
        REFERENCES mobile_devices (business_id, mobile_app_id, id)
        ON DELETE CASCADE;

-- Authentication challenges always name a device; registration challenges never do.
ALTER TABLE mobile_attestation_challenges
    ADD CONSTRAINT mobile_attestation_challenges_device_purpose_valid CHECK (
        (purpose = 'device_authentication') = (mobile_device_id IS NOT NULL)
    );

-- Per-device issuance cap.
CREATE INDEX mobile_attestation_challenges_device_created_idx
    ON mobile_attestation_challenges (business_id, mobile_device_id, created_at DESC)
    WHERE mobile_device_id IS NOT NULL;

-- 2. The anonymous end user created the first time the device authenticates. SET NULL is limited
-- to the end-user column, because business_id and mobile_app_id are NOT NULL.
ALTER TABLE mobile_devices
    ADD COLUMN mobile_end_user_id uuid NULL;

ALTER TABLE mobile_devices
    ADD CONSTRAINT mobile_devices_end_user_fk
        FOREIGN KEY (business_id, mobile_app_id, mobile_end_user_id)
        REFERENCES mobile_end_users (business_id, mobile_app_id, id)
        ON DELETE SET NULL (mobile_end_user_id);

-- 3. Session and device lifecycle audit actions (a wider constraint replaces the 0041 one).
ALTER TABLE mobile_app_audit_events DROP CONSTRAINT mobile_app_audit_events_action_valid;
ALTER TABLE mobile_app_audit_events
    ADD CONSTRAINT mobile_app_audit_events_action_valid CHECK (
        action IN (
            'mobile_app.created', 'mobile_app.updated', 'mobile_app.enabled', 'mobile_app.disabled',
            'mobile_device.registered', 'mobile_device.reregistered', 'mobile_device.registration_rejected',
            'mobile_session.created', 'mobile_session.auth_rejected', 'mobile_session.refreshed',
            'mobile_session.refresh_reuse_detected', 'mobile_session.revoked', 'mobile_device.revoked'
        )
    );
