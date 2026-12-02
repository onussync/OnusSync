# Mobile 12: Release readiness (Android SDK + mobile backend)

Scope: Mobile 02-10. Push notifications (Mobile 11) are on hold and were not audited or changed.
Evidence was gathered on the local test database only (`127.0.0.1:5434/onussync_test`).

## What is proven by automated tests

| Area | Evidence |
| --- | --- |
| Registration, attestation policy, replay | `mobile-installations.*` |
| Device auth, rotation, reuse detection, revocation | `mobile-auth.*`, `mobile-release-readiness` journey 6 |
| Conversations, ownership, idempotency, handoff | `mobile-conversations.*`, journey 4 |
| Customer identity (assertion verification, nonce binding) | `mobile-identity.*` |
| Shared widget + mobile plan allowance, concurrency | `ai-usage-metering`, `tenant-enforcement`, journey 5 |
| Super Admin -> owner -> app -> device -> chat | `mobile-release-readiness` journeys 1-6 (HTTP only) |
| SQL injection, token misuse, cross-tenant staff access, leakage | `mobile-release-readiness` security battery |
| SDK build, packaging, storage rules | `packages/react-native` `npm run verify` |

## Deployment checklist (manual; none of this can be proven from this repository)

1. **Proxy hops**: set `TRUST_PROXY_HOPS=1` on Render (done in `render.yaml`). Without it every client shares the proxy's IP and the per-IP limiters throttle all users together.
2. **Redis**: provision Redis and set `REDIS_ENABLED=true` and `REDIS_URL` (`rediss://`). With Redis off, only the database caps (challenge limits, plan limits, per-user conversation/message caps) protect the mobile APIs; IP, app, device and per-user request limiters are inactive. Keep `REDIS_RATE_LIMIT_FAIL_CLOSED=true`.
3. **Attestation**: production forces `MOBILE_ATTESTATION_MODE=enforce`. Set `MOBILE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON` (secret) and verify one real Play-signed build end to end; this has never been exercised against Google.
4. **Secrets**: only in the Render dashboard / secret store (`AI_INTERNAL_AUTH_SECRET`, `MOBILE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON`, `REDIS_URL`, `DATABASE_URL`). Never in `.env.example`.
5. **Migrations**: the chain `0001`-`0046` (0039 intentionally absent) verifies in an isolated schema (`node dist/verify-migrations.js` against the test DB). `preDeployCommand: npm run db:migrate` applies them to production; review `0038`-`0046` before the first production deploy. Neon already holds 0038 and 0040 from an earlier incident; their checksums must be confirmed with `db:verify` before deploying.
6. **Monitoring**: the backend emits JSON `security_event` lines (`mobile.refresh_reuse_detected` is `critical`). Add a log alert on that event type and on `api.error`.
7. **SDK release**: `cd packages/react-native && npm run verify && npm run pack:check` (tarball must contain no `android/build`), then follow `packages/react-native/docs/release-checklist.md`. Build an Android release APK/AAB of the example app on a machine with the Android SDK (not done here).
8. **Out of scope until Mobile 11 resumes**: Firebase/FCM, push worker, push SDK integration, real-device push tests.

## Known limits

- An attacker who knows a valid device ID can consume that device's hourly challenge allowance (60/h by default); the real device then waits. Device IDs are random UUIDs known only to the device and staff.
- Access tokens die immediately when the refresh token rotates; an in-flight request that still carries the old access token fails with 401 (confirm the SDK retries after refresh on a real device).
- Rate-limit keys for `/mobile/auth/*` and `/mobile/installations/*` use the client IP; carrier-grade NAT users share a bucket (IP limit is 20/min by default, tune `MOBILE_RATE_LIMIT_IP_MAX`).
