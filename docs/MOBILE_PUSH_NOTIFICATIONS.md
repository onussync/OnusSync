# Mobile push notifications (Mobile 11)

Android push notifications for the OnusSync mobile SDK, delivered with Firebase Cloud Messaging (FCM HTTP v1). The first use case is human handoff: when a team member replies to a customer who asked for a person, the customer's phone is notified and the app fetches the reply through the normal, authenticated conversation API.

Android only. iOS, Flutter, and the Kotlin SDK are out of scope.

## How it works

```
 staff reply / accept / return-to-AI / close            (existing conversation APIs)
        │  after the change commits, not awaited
        ▼
 enqueue ──► mobile_push_deliveries (Postgres outbox, one row per device per event)
                         │  unique (device, event_key)  → an event is never queued twice
                         ▼
 push worker (leased, SKIP LOCKED, same pattern as the webhook worker)
   1. re-check eligibility in the database (tenant active, app active, device active,
      token registered, preference on, a live session exists, conversation exists)
   2. send generic FCM message  ──► Google FCM ──► device
   3. sent | retry with backoff (bounded) | token invalid → delete token | failed
```

There is no second queue system: the outbox is a Postgres table drained by a worker that mirrors `webhooks.worker.ts`. Conversation requests only perform one `INSERT … SELECT` after their own transaction commits; they never call FCM and a push failure can never fail or slow a staff action.

### What a notification contains

Nothing sensitive. The text is fixed and generic ("You have a new reply. Open the app to read it."). The `data` payload is exactly:

| Key | Value |
| --- | --- |
| `onussync` | `"1"` (contract version; the SDK ignores anything else) |
| `type` | `handoff_reply`, `handoff_status` or `conversation_update` |
| `conversationId` | UUID of the conversation |

No prompts, message text, names, emails, phone numbers, or tenant identifiers are ever sent. The Android channel is `onussync_conversations`; notifications for one conversation collapse into one (`collapse_key`/`tag` = conversation ID).

**Deep-link contract.** With `deepLinkScheme: 'myshop'` configured, the SDK exposes `myshop://conversations/<conversationId>` and `parseConversationDeepLink()` accepts only that exact shape. The conversation ID in a notification or link is untrusted input: opening it makes the SDK call `GET /mobile/conversations/:id`, which returns 404 unless the verified end user owns it.

### Events

| Event | Trigger | Dedupe key |
| --- | --- | --- |
| `handoff_reply` | Staff `operator-messages` stored a **new** message | `reply:<message id>` (an idempotent replay creates no message, so no second push) |
| `handoff_status` | Staff accepts a handoff, or returns the conversation to the AI | `status:<accepted\|returned_to_ai>:<handoff id>` |
| `conversation_update` | Staff closes the conversation | `closed:<conversation id>:<message count>` |

## Backend API

All routes are under `/api/v1/mobile/push`, require a live Mobile 06 access token, are `Cache-Control: no-store`, and are rate limited per verified device (plus a per-IP limit before authentication; Redis when enabled). The tenant, app, and device come only from the session. Request bodies containing `businessId`, `tenantId`, `mobileAppId`, `mobileDeviceId`, `customerId` or any other unknown field are rejected with `VALIDATION_ERROR`.

| Method and path | Purpose |
| --- | --- |
| `PUT /token` `{ token, appVersionName?, preferences? }` | Register or rotate this device's FCM token. `201 registered`, or `200 updated` / `rotated`. A token already held by another non-revoked device is `409 PUSH_TOKEN_CONFLICT`. |
| `GET /token` | `{ registered, preferences, lastRegisteredAt }`. Never returns the token. |
| `PATCH /preferences` `{ handoffReplies?, handoffStatus?, conversationUpdates? }` | Per-device notification preferences (`404 PUSH_TOKEN_NOT_REGISTERED` without a token). |
| `DELETE /token` | Unregister (idempotent, `204`). The session stays signed in. |

### Token lifecycle and revocation

- One token per device (`UNIQUE (mobile_device_id)`); a token can belong to one device only (`UNIQUE (fcm_token_hash)`). Rotation replaces the row.
- The token is removed, in the same transaction, when the device's last live session is signed out (`/auth/logout`, `/auth/logout-all`, staff "sign out device", session revoke), when a device is revoked, when refresh-token reuse revokes a session family, and when the app is disabled.
- At **send time** the worker re-checks everything, so a delivery queued before a suspension, revocation, or refresh-token expiry is skipped (`tenant_suspended`, `app_disabled`, `device_revoked`, `no_live_session`, `preference_off`, `no_token`, `conversation_unavailable`) instead of sent.
- FCM `UNREGISTERED` / sender mismatch / invalid token → the token is deleted (only if it is still the token that was sent, so a concurrent rotation is not undone) and the SDK re-registers on its next sync.

### Retries

Transient FCM results (HTTP 429, 5xx, 401, network error/timeout) are retried with exponential backoff, ±20 % jitter, `Retry-After` honored, capped at one hour, at most `MOBILE_PUSH_MAX_ATTEMPTS` (default 5) attempts per device event. Permanent rejections fail immediately. A crashed worker's lease expires and the row is retried or failed at budget.

### Audit and logging

`mobile_app_audit_events` records `mobile_push_token.registered | rotated | updated | removed | invalidated` with the device ID and a reason. Rows never contain the token, its hash, or notification content, and the token is never logged.

### Migration

`0046_create_mobile_push_notifications.sql` (forward-only; 0045 and earlier untouched) adds `mobile_push_tokens`, `mobile_push_deliveries` (both with the standard fail-closed tenant RLS policy and composite foreign keys to the same tenant's device/app/conversation) and widens the audit-action constraint.

## Firebase project setup

1. In the [Firebase console](https://console.firebase.google.com) create a project (or reuse your company's) and note the **project ID**.
2. **Add an Android app** with your exact application ID (it must equal the package registered for the mobile app in the OnusSync dashboard, for example `com.yourcompany.shop`).
3. **SHA certificates.** FCM itself does **not** require SHA-1/SHA-256 fingerprints. Add them (Project settings → Your apps → Add fingerprint) for the debug keystore, your upload key, and the Play App Signing key *if* you also use features that need them (Google Sign-In, Firebase App Check with Play Integrity, dynamic links). Get them with `./gradlew signingReport` or from Play Console → App integrity.
4. Download **`google-services.json`** for that Android app. This is client configuration (not a secret), but it is specific to your project: keep it out of the OnusSync repo (the example's `.gitignore` already excludes it) and supply it per build (for EAS: a file environment variable).
5. Make sure the **Firebase Cloud Messaging API (V1)** is enabled (Project settings → Cloud Messaging). Legacy server keys are not used.

## Server credentials (FCM HTTP v1)

The backend authenticates to FCM with a Google service account. **This is a secret: never commit it, never put it in `.env.example`, never send it to a client, never log it.**

1. Google Cloud console (the Firebase project's GCP project) → IAM & Admin → Service accounts → create `onussync-fcm-sender` (or reuse an existing one).
2. Grant it least privilege: the **Firebase Cloud Messaging API Admin** role (or a custom role containing only `cloudmessaging.messages.create`).
3. Create a JSON key, store it in the deployment's secret manager, and expose it to the backend as one environment variable:

```
MOBILE_PUSH_WORKER_ENABLED=true
MOBILE_FCM_PROJECT_ID=your-firebase-project-id
MOBILE_FCM_SERVICE_ACCOUNT_JSON={"client_email":"…","private_key":"-----BEGIN PRIVATE KEY-----\n…"}
```

The backend validates the variable at startup (it must contain `client_email` and `private_key`; the value is never echoed in errors). If the worker is enabled without the project ID and credential it logs that it did not start and nothing is sent; notifications keep queuing safely and are delivered once configured (rows older than their retry budget fail rather than pile up).

Other settings (all optional): `MOBILE_PUSH_MAX_ATTEMPTS`, `MOBILE_PUSH_RETRY_BASE_SECONDS`, `MOBILE_PUSH_LEASE_SECONDS`, `MOBILE_PUSH_POLL_INTERVAL_MS`, `MOBILE_PUSH_BATCH_SIZE`, `MOBILE_PUSH_RATE_LIMIT_MAX`. Defaults are in `backend/.env.example`.

## App setup (Expo development build or React Native CLI)

Expo Go is **not** supported (native modules). Use a development build or a bare React Native app.

```bash
npm install @onus-sync/react-native @react-native-firebase/app @react-native-firebase/messaging
```

**Expo** (`app.json`):

```json
{
  "expo": {
    "scheme": "myshop",
    "android": {
      "package": "com.yourcompany.shop",
      "googleServicesFile": "./google-services.json",
      "permissions": ["POST_NOTIFICATIONS"]
    },
    "plugins": ["expo-asset", "@react-native-firebase/app"]
  }
}
```

Then `npx expo prebuild --platform android` and `npx expo run:android` (or an EAS development build). **React Native CLI**: put `google-services.json` in `android/app/`, apply the `com.google.gms.google-services` Gradle plugin as described in the React Native Firebase docs, add `<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>` to `AndroidManifest.xml`, and register your deep-link scheme in an `intent-filter`.

**Android 13+ permission.** `POST_NOTIFICATIONS` is a runtime permission. React Native Firebase does not show the prompt on Android, so the SDK requests it through React Native's `PermissionsAndroid`. Below Android 13 no prompt exists; the SDK reads the system "notifications enabled" switch. If the user denies, `push.enable()` returns `{ status: 'permission_denied' }`: no token is requested and nothing is sent to the server.

SDK usage is documented in [`packages/react-native/docs/push-notifications.md`](../packages/react-native/docs/push-notifications.md).

## Testing

| Layer | What it proves | Real Firebase? |
| --- | --- | --- |
| `backend/tests/mobile-push.unit.test.mjs` | Payload contract, FCM response classification, backoff, validation, the HTTP client against a **local mock** of Google OAuth + FCM | No (mock) |
| `backend/tests/mobile-push.integration.test.mjs` | Token lifecycle, tenant isolation, outbox dedupe, retries, invalid-token cleanup, logout/revocation, suspension, preferences, session expiry, rate limits against the Docker test Postgres (`127.0.0.1:5434/onussync_test`) with a **mock sender** | No (mock) |
| `packages/react-native/tests/push*.test.mjs` | Permission denial, registration, refresh sync, taps, deep links, cold start, logout/reset teardown, token hygiene, the Firebase adapter against a **stub module** | No (stub) |
| Manual device test below | Real FCM delivery and notification UI | **Yes** |

Automated tests never contact Google. Real delivery must be verified by hand before release.

### Production deployment and testing checklist

Backend
- [ ] Migration `0046` applied through the normal release process (verified first with `npm run db:verify` against an isolated schema).
- [ ] `MOBILE_FCM_PROJECT_ID` and `MOBILE_FCM_SERVICE_ACCOUNT_JSON` set from the secret manager; `MOBILE_PUSH_WORKER_ENABLED=true` on exactly the worker instance(s) you intend (multiple instances are safe: rows are leased with `SKIP LOCKED`).
- [ ] The service account has only the FCM send permission; the JSON key is not in the repository, build logs, or error tracking.
- [ ] Startup log shows `Mobile push worker started.`

App
- [ ] `google-services.json` for the **production** Firebase project is supplied to release builds; application ID matches the registered mobile app.
- [ ] `POST_NOTIFICATIONS` is in the merged release manifest; `deepLinkScheme` matches a registered `intent-filter`.
- [ ] R8/ProGuard keeps React Native Firebase classes (the library ships consumer rules).

Real-device verification (not covered by automated tests)
- [ ] Android 13+: the permission prompt appears; denying leaves chat working and `push.enable()` returns `permission_denied`.
- [ ] Enable → `GET /mobile/push/token` reports `registered: true`.
- [ ] Customer taps "Talk to a person"; staff accept and reply → the phone shows a generic notification in all three states: foreground (in-app banner), background, and killed (cold start).
- [ ] Tapping opens that conversation and the reply loads; the notification text contains no message content.
- [ ] Reply twice quickly and replay the staff request → one notification per distinct message.
- [ ] Log out → no further notifications; log in as another customer on the same phone → no notifications for the first.
- [ ] Revoke the device in the dashboard, suspend the tenant, disable the app → no notifications.
- [ ] Clear the app's data / reinstall → a new token registers; the old one is rejected by FCM and removed.
- [ ] Airplane mode during a token refresh → token syncs when connectivity or the app foreground returns.

## Known limitations

- Delivery is best effort and subject to FCM/OEM battery policies; the app should still fetch messages when opened (the chat hook already polls).
- Notification channel creation is left to FCM's default channel unless the host creates `onussync_conversations` itself (SDK option `ensureChannel`, for example with Notifee). The SDK does not add native code for this.
- The outbox is not yet purged; completed rows accumulate (small, identifiers only). A retention sweep can be added with the existing retention worker.
- `conversation_update` currently covers "closed by the team" only.
- Not exercised against real Firebase or on a physical device in this change.
