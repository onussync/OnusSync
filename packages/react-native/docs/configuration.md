# Configuration reference

```ts
const config: OnusSyncConfig = {
  publicAppId: '…',
  baseUrl: 'https://api.example.com',
  playIntegrityCloudProjectNumber: '123456789012',
  timeoutMs: 15000,
  sendTimeoutMs: 60000,
  retry: { maxRetries: 2, baseDelayMs: 500, maxDelayMs: 8000 },
  callbacks: { onError: (e) => log(e.code) },
};
```

Configuration is validated when the client is created; a mistake throws `INVALID_CONFIG` (or, with `OnusSyncProvider`, is exposed as `useOnusSync().error` without crashing your tree).

| Option | Default | Notes |
| --- | --- | --- |
| `publicAppId` | required | Public app ID from the dashboard (16–64 chars `A-Za-z0-9_-`). Not a secret. |
| `baseUrl` | required | API origin. `https` only. No credentials, query, or fragment. |
| `playIntegrityCloudProjectNumber` | none | Numeric Google Cloud project linked in Play Console. Required when the app requires device integrity. |
| `timeoutMs` | 15000 | Per request (1000–120000). |
| `sendTimeoutMs` | 60000 | For message sends, which wait for the AI (1000–180000). |
| `retry.maxRetries` | 2 | 0–5 automatic retries. |
| `retry.baseDelayMs` | 500 | Exponential backoff with full jitter. |
| `retry.maxDelayMs` | 8000 | Cap for any wait, including `Retry-After`. |
| `callbacks` | none | See below. |
| `deepLinkScheme` | none | Custom URL scheme (e.g. `myshop`) for notification deep links (`myshop://conversations/<id>`). |
| `pushMessaging` | Firebase | Advanced/testing seam to replace the `@react-native-firebase/messaging` bridge. |
| `allowInsecureHttp` | false | Development only (for example an emulator reaching `http://10.0.2.2:3000`). Android also blocks cleartext unless your app allows it. |
| `fetch`, `security` | platform | Advanced/testing seams. |

## What is retried

Automatically, with backoff: network errors, timeouts, `429 RATE_LIMIT_EXCEEDED` (honoring `Retry-After`), 502/503/504, maintenance. Never automatically: 4xx errors, plan limits (`PLAN_LIMIT_REACHED`), and calls that consume a one-time secret (registration, session creation, **refresh-token rotation**, identity nonce/link). Message sends are retried safely because every send carries an idempotency key.

## Callbacks (`OnusSyncCallbacks`)

| Callback | When |
| --- | --- |
| `onStateChange(state)` | Any lifecycle change. |
| `onDeviceRegistered({deviceId, integrityStatus})` | First launch or after `resetDevice()`. |
| `onSessionStarted({sessionId})` | Device authentication created a session. |
| `onSessionRefreshed({sessionId})` | Tokens rotated. Tokens are never passed to callbacks. |
| `onSessionEnded({reason})` | `logout`, `logout_all`, `session_revoked`, `device_revoked`, `reset`. |
| `onIdentityChanged({identified})` | Customer linked or unlinked. |
| `onError(error)` | Every SDK error that reaches the app. |
| `onRetry({attempt, delayMs, error})` | A transient failure is being retried. |
| `onNotificationReceived(notification)` | A push notification arrived in the foreground (identifiers only). |
| `onNotificationOpened(notification)` | User tapped a push notification (background or cold start). |
| `onPushTokenRegistered({outcome})` | FCM token was `registered`, `rotated`, or `updated` with the server. |
| `onPushPermissionChanged({permission})` | Android notification permission changed. |

A callback that throws is ignored; it cannot break the SDK.

## State

`client.getState()` / `useOnusSync().state`: `status` is one of `uninitialized`, `initializing`, `ready`, `unavailable` (app disabled, tenant suspended, subscription inactive, or maintenance; retry later), `revoked` (server rejected the device; call `resetDevice()`), `error` (initialization failed; call `initialize()` again).

## Errors

All failures are `OnusSyncError` with `code`, `retryable`, optional `status`, `serverCode`, `retryAfterSeconds`. Branch on `code`:

| Group | Codes |
| --- | --- |
| Setup | `INVALID_CONFIG`, `NOT_INITIALIZED`, `UNSUPPORTED_PLATFORM`, `NATIVE_MODULE_UNAVAILABLE`, `STORAGE_ERROR` |
| Transport | `NETWORK_ERROR`, `TIMEOUT`, `RATE_LIMITED`, `SERVER_ERROR`, `MAINTENANCE`, `INVALID_RESPONSE` |
| Request | `VALIDATION_ERROR`, `NOT_FOUND`, `CONFLICT` |
| Session/device | `SESSION_EXPIRED`, `DEVICE_REVOKED`, `DEVICE_NOT_AUTHORIZED`, `CHALLENGE_REJECTED`, `SIGNING_REFUSED` |
| Service state | `APP_DISABLED`, `TENANT_SUSPENDED`, `SUBSCRIPTION_INACTIVE`, `PLAN_LIMIT_REACHED`, `PACKAGE_MISMATCH` |
| Integrity | `ATTESTATION_REQUIRED`, `ATTESTATION_FAILED`, `ATTESTATION_UNAVAILABLE` |
| Chat | `CONVERSATION_CLOSED`, `MESSAGE_LIMIT_REACHED`, `ASSISTANT_UNAVAILABLE`, `REQUEST_IN_PROGRESS` |
| Identity | `IDENTITY_PROVIDER_FAILED`, `IDENTITY_ASSERTION_REJECTED`, `IDENTITY_NONCE_INVALID`, `IDENTITY_ALREADY_LINKED`, `LOGOUT_INCOMPLETE` |
| Push | `PUSH_UNAVAILABLE` |
