# Production release checklist

## Backend and dashboard
- [ ] Mobile app registered; **package name equals your `applicationId`**; app enabled.
- [ ] `requireDeviceIntegrity` on, and `MOBILE_ATTESTATION_MODE` is `enforce` (production always enforces).
- [ ] Play Integrity: Google Cloud project linked in Play Console; server service account configured; `playIntegrityCloudProjectNumber` set in the app.
- [ ] Identity verification key registered (if using identity); private key only on your backend; rotation plan.
- [ ] Rate limits and plan limits reviewed.

## App
- [ ] `baseUrl` is `https`; no `allowInsecureHttp`; no cleartext in the manifest.
- [ ] Config contains only public values (no secrets, no private keys).
- [ ] Upload key supplied through `ONUSSYNC_UPLOAD_*` properties/env, never committed ([release-signing.md](release-signing.md)); release build signed with the upload/app-signing key that Play Integrity will recognize (`PLAY_RECOGNIZED`); test with an internal-testing track build, not a debug build.
- [ ] Backup rules exclude `onussync_secure_store.xml` (Expo plugin does it; CLI apps: [release-signing.md](release-signing.md)).
- [ ] Logging: never log tokens, assertions, nonces, or message content; `onError` receives codes only.
- [ ] UI handles `unavailable` (retry later), `revoked` (offer `resetDevice()`), `LOGOUT_INCOMPLETE`, and failed-message retry.
- [ ] Logout path calls `logout()` so the customer is unlinked on shared devices.

## Verification on real hardware (not covered by automated tests)
- [ ] First launch registers; airplane-mode first launch shows a retryable error.
- [ ] Kill and relaunch: no re-registration; session resumes.
- [ ] Wait past access-token expiry: seamless refresh.
- [ ] Revoke the device in the dashboard: app shows `revoked`; `resetDevice()` recovers.
- [ ] Disable the app / suspend the tenant: `unavailable`, then recovery.
- [ ] Rooted/emulator device with Play Integrity enforced is rejected.
- [ ] Two devices, same customer: shared history.
- [ ] R8-minified release build works (native module not stripped).

## Push notifications (if enabled)
See the checklist in [docs/MOBILE_PUSH_NOTIFICATIONS.md](../../../docs/MOBILE_PUSH_NOTIFICATIONS.md): production `google-services.json`, FCM service account on the backend, and the real-device delivery checks (foreground, background, killed, logout, revoke).

## Known limitations
See the README.
