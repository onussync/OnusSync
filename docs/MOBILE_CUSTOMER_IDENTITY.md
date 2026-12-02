# Mobile customer identity (Mobile 08)

Optional, verified customer identity for the OnusSync Android (React Native / Expo) SDK. It lets a business's logged-in customer keep one conversation history across several devices, without OnusSync ever trusting a customer ID that the phone merely claims.

## Anonymous vs identified customers

| | Anonymous (default) | Identified |
| --- | --- | --- |
| How it starts | The first time a registered device authenticates (Mobile 06), the server creates an anonymous `mobile_end_users` row for that device. | The app links the device to a customer with a signed assertion from the business backend. |
| Who owns conversations | The device's end user. | The customer's end user, shared by every linked device. |
| `external_user_id` | `NULL` | The business's opaque customer ID. |
| Works without any setup | Yes. Nothing about Mobile 05–07 changes. | Needs one registered verification key per app. |

Linking never loses anything. When a device with existing anonymous conversations links to a customer, those conversations move to the customer (documented consent point: the app should only link after the customer has logged in on this device). **Unlinking** gives the device a *new* anonymous identity, so the customer's history stays with the customer and the next person to use the device sees nothing of it.

## How the business backend identifies its customers

OnusSync never sees the customer's password or the business's session. Instead the business backend, after authenticating the customer itself, signs a short-lived **identity assertion** that OnusSync verifies. There is no shared secret: the business keeps a private key, OnusSync stores only the public key.

### One-time setup (business owner)

1. Generate a key pair. ES256 (P-256) or EdDSA (Ed25519). Keep the private key on the business backend only.
2. Register the **public** key (base64 SubjectPublicKeyInfo DER) for the mobile app:

```
POST /api/v1/businesses/{businessId}/mobile-apps/{mobileAppId}/identity-keys
{ "keyId": "prod-2026-01", "algorithm": "ES256", "publicKey": "<base64 SPKI DER>" }
```

   Only owners may register or revoke keys (`DELETE .../identity-keys/{keyId}`); owners and operators may list. At most five active keys per app (rotate by adding the new key, switching the backend, then revoking the old one). A `keyId` is never reusable. Revoking a key stops *new* links; it does not unlink devices already linked.

Quick key generation (OpenSSL):

```
openssl ecparam -name prime256v1 -genkey -noout -out private.pem
openssl ec -in private.pem -pubout -outform DER | base64 -w0   # value for "publicKey"
```

### Per login (runtime flow)

```
App (device session)        Business backend               OnusSync
   | POST /mobile/identity/nonces ----------------------------> |  nonce bound to this device
   | <------------------------------------------ {nonce} ------ |
   | -- customer is logged in; send nonce -->|
   |                                         | sign assertion
   | <------------ {assertion} --------------|
   | POST /mobile/identity/link {assertion} -------------------> |  verify, then link
```

The assertion is a compact JWT (JWS) with this shape:

```
header : { "alg": "ES256" | "EdDSA", "kid": "<keyId>" }          (no other behavior-changing headers)
payload: {
  "aud":   "<the app's publicAppId>",       // exactly the string the SDK is configured with
  "sub":   "<your customer ID>",            // 1-128 chars of A-Z a-z 0-9 . _ : -   (no "@", no spaces)
  "nonce": "<nonce from /mobile/identity/nonces>",
  "iat":   <unix seconds>,
  "exp":   <unix seconds>                   // at most 300 s after iat
}
```

Use an opaque customer ID, **not** an email address or other personal data. The server rejects an `@` or whitespace.

Node.js example for the business backend (no extra library needed beyond `jose`, or any JWT library that can produce ES256/EdDSA):

```ts
import { SignJWT, importPKCS8 } from 'jose';

const key = await importPKCS8(process.env.ONUSSYNC_IDENTITY_PRIVATE_KEY!, 'ES256');

export async function identityAssertion(customerId: string, nonce: string) {
  return new SignJWT({ nonce })
    .setProtectedHeader({ alg: 'ES256', kid: 'prod-2026-01' })
    .setAudience(process.env.ONUSSYNC_PUBLIC_APP_ID!)
    .setSubject(customerId)
    .setIssuedAt()
    .setExpirationTime('2m')
    .sign(key);
}
```

Only issue an assertion for the customer that is authenticated in *that* request, and only for a nonce the logged-in app just fetched.

## What the server checks

1. The session is a live Mobile 06 device session. Tenant, app, device and current end user come from it, never from the request. A suspended tenant, a disabled app, or a revoked device is refused.
2. The tenant's subscription is active (`SUBSCRIPTION_INACTIVE` otherwise) before a new link.
3. The `kid` names an **active** key registered for **this app** of **this tenant**; the algorithm is taken from that key, not the header (`alg: none`, HS256, algorithm mismatch, `jku`/`jwk`/`x5*`/`crit` headers are all refused).
4. Signature verifies.
5. `aud` equals this app's `publicAppId`; `sub` is a well-formed opaque ID; `iat`/`exp` present, `exp - iat <= 300 s`, not expired, not issued in the future (30 s skew).
6. The `nonce` was issued to **this device**, is unexpired, and is unspent. It is spent atomically in the same transaction as the link, so an assertion works once, on one device. A stolen assertion cannot link another device.
7. The device is not already linked to a *different* customer (`409 MOBILE_IDENTITY_ALREADY_LINKED`; unlink first).

Uniqueness: one customer ID maps to exactly one end user per app (`mobile_end_users_external_user_unique`), enforced by the database and by a per-customer lock, so parallel logins on several devices cannot create duplicates. Customer IDs are scoped to the tenant's app: `cust-1` in two tenants (or two apps) is unrelated.

## API contract (SDK)

All routes are under `/api/v1/mobile/identity` and require `Authorization: Bearer <access token>` from Mobile 06. No request accepts a tenant, business, app or customer identifier; unknown body fields are rejected with `400 VALIDATION_ERROR`.

| Method & path | Body | Success | Notes |
| --- | --- | --- | --- |
| `GET /` | none | `200 { "identified": boolean }` | Whether this device is linked to a customer. |
| `POST /nonces` | `{}` | `201 { "nonce", "expiresAt" }` | Single-use, valid for `MOBILE_CHALLENGE_TTL_SECONDS` (default 300 s). Capped per device per hour (`429`, `Retry-After`). |
| `POST /link` | `{ "assertion": "<jwt>" }` | `200 { "identified": true, "mergedWithExistingCustomer", "movedConversations", "alreadyLinked" }` | Re-linking the same customer is idempotent (`alreadyLinked: true`) with a fresh nonce. |
| `POST /unlink` | `{}` | `200 { "identified": false, "unlinked": boolean }` | `unlinked: false` when the device was already anonymous. |

Errors (the `error.code` field):

| Code | Status | Meaning / SDK action |
| --- | --- | --- |
| `MOBILE_SESSION_INVALID` | 401 | Refresh the session (Mobile 06). |
| `MOBILE_IDENTITY_ASSERTION_INVALID` | 403 | Bad signature, unknown/revoked key, wrong audience, malformed claims. Deliberately one code, so nothing leaks. |
| `MOBILE_IDENTITY_ASSERTION_EXPIRED` | 400 | Fetch a new nonce and a new assertion. |
| `MOBILE_IDENTITY_NONCE_INVALID` | 400 | Nonce expired, already used, or issued to another device. Start again. |
| `MOBILE_IDENTITY_ALREADY_LINKED` | 409 | This device belongs to another customer. Call `/unlink` first (on logout). |
| `TENANT_SUSPENDED`, `MOBILE_APP_DISABLED`, `SUBSCRIPTION_INACTIVE` | 403 | Service unavailable for this business. |
| `RATE_LIMIT_EXCEEDED` | 429 | Honor `Retry-After`. |

### Conversation history

There is no new history API. After linking, the existing Mobile 07 routes (`GET /mobile/conversations`, `GET /mobile/conversations/{id}`, `GET /mobile/conversations/{id}/messages?limit=&afterSequence=`) automatically return the customer's conversations from every linked device, with the same ownership checks and pagination. Another customer's conversation, or one from another tenant, is `404 CONVERSATION_NOT_FOUND`. The device's existing access token starts using the customer immediately; refresh tokens keep working.

### Expo / React Native sketch

```ts
async function signIn(customerSession: string) {            // after your own login succeeds
  const { nonce } = await onus.post('/mobile/identity/nonces', {});
  const { assertion } = await myBackend.post('/onussync/identity', { nonce }, customerSession);
  await onus.post('/mobile/identity/link', { assertion });  // history now follows the customer
}

async function signOut() {
  await onus.post('/mobile/identity/unlink', {});            // device returns to anonymous
  await myBackend.post('/logout');
}
```

## Privacy and audit

- Customer IDs are opaque and may not contain `@` or whitespace; do not put personal data in them.
- Audit events (`mobile_app_audit_events`): `mobile_identity_key.created|revoked`, `mobile_customer.linked|unlinked|link_rejected`. Rows hold the device ID and a 16-hex **hash reference** of the customer ID, the link mode and moved-conversation count, or a rejection reason. They never contain assertions, nonces, keys or the raw customer ID. Security-monitor events: `mobile.identity_linked|unlinked|rejected`.
- Unlinking does not delete a customer's data. Retention and deletion keep following the existing conversation retention policy.

## Limits and notes

- Revoking an identity key, or the business logging a customer out elsewhere, does not unlink already-linked devices. Devices are unlinked by the app (`/unlink`), by revoking the device (staff), or by revoking its sessions.
- Identity is per mobile app, not per tenant: the same customer using two apps of one business has two identities.
- Migration `0044` adds `mobile_identity_keys` and `mobile_identity_nonces` and widens the audit action list. It reuses `mobile_end_users.external_user_id`, `mobile_devices.mobile_end_user_id` and the conversation ownership column unchanged.
