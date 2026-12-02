# Authentication lifecycle

The SDK implements Mobile 05 (registration) and Mobile 06 (sessions). The app never handles a password, API key, or tenant ID.

```
first launch                       every launch / expiry
─────────────                      ─────────────────────
1 create P-256 key in Keystore     access token valid?  → use it
2 POST /installations/challenges   expired (<30 s left) → refresh (rotates both tokens)
3 sign challenge + Play Integrity  refresh token dead   → device authentication
4 POST /installations → deviceId   device rejected      → state "revoked"
5 device authentication ───────►   
   POST /auth/challenges → sign → POST /auth/sessions → access + refresh token
```

## Device key

- A P-256 signing key is generated **inside the Android Keystore** (StrongBox when available). The private key is non-exportable; JavaScript only receives the public key and signatures.
- The SDK signs only the exact server message for this app, package, device, and key. Any other text (wrong app, wrong package, extra lines, wrong context) is refused with `SIGNING_REFUSED` before signing, so a hostile or misconfigured server cannot use the device as a signing oracle.
- Play Integrity: when the server requires it, the SDK requests a token bound to the challenge and sends it. If it cannot (no project number, no Play services, throttled) registration fails with `ATTESTATION_REQUIRED` or `ATTESTATION_UNAVAILABLE`. The SDK never substitutes a fake token and never skips the check.

## Tokens

- Access token (short lived) and refresh token (rotating, single use) are stored only in **Keystore-encrypted storage** (AES-256-GCM, key held in the Keystore). Nothing is written to AsyncStorage.
- Refresh rotates both tokens; the new pair is persisted before use. Concurrent requests share one refresh.
- Refresh is never retried automatically: a blind repeat could present an already-rotated token, which the server treats as theft and answers by revoking the session. If that happens, the SDK recovers by authenticating again with the device key.
- A network failure during refresh keeps the stored session; only a definitive "refresh token invalid" falls back to device authentication.
- The server remains the authority. If it rejects an access token early (clock skew, revocation) the SDK refreshes once and retries the original call.

## Terminal and unavailable states

| Server says | SDK |
| --- | --- |
| Device revoked / not authorized | `status: 'revoked'`, stops calling the server, `onSessionEnded('device_revoked')`. Recover with `resetDevice()` (deletes key and tokens locally and registers a new device; the old device record stays until staff remove it). |
| App disabled, tenant suspended, subscription inactive, maintenance | `status: 'unavailable'`; the device identity is kept; the next successful call returns to `ready`. |
| Package mismatch | `PACKAGE_MISMATCH`; the app's application ID is not the registered one. |

## Ending a session

| Call | Effect |
| --- | --- |
| `logout()` | Unlinks the verified customer (so the next person on the phone does not inherit them), revokes the current session, deletes local tokens. If the server cannot be reached it throws `LOGOUT_INCOMPLETE` and keeps the session (the user is not told they are signed out when they are not). `logout({ force: true })` clears local state regardless. |
| `logoutAll()` | Revokes every session of this device. |
| `listSessions()`, `revokeSession(id)` | Inspect and revoke this device's sessions. |
| `resetDevice()` | Best-effort logout, then wipes tokens, registration and the Keystore key. |

The device stays registered after `logout()`; the next call silently starts a new anonymous session.

## What the client does not decide

Tenant, app, device and customer always come from the server session. The SDK sends no tenant or business identifier, no usage counts, and no customer ID (only a server-verified signed assertion).
