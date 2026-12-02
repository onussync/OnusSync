# @onus-sync/react-native

OnusSync Android SDK for **React Native CLI** and **Expo development builds**. TypeScript, no runtime dependencies. One package serves every customer app; there is no per-customer Android app.

> Not published to npm. Android only (no iOS).

```tsx
<OnusSyncProvider config={{ publicAppId, baseUrl }}>
  <Chat />   {/* const chat = useOnusChat(); chat.send('Hi') */}
</OnusSyncProvider>
```

## What it does

- Generates a P-256 device key in the Android Keystore and registers the installation (Mobile 05) with Play Integrity.
- Authenticates by proof of key possession and rotates refresh tokens (Mobile 06); tokens live in Keystore-encrypted storage only.
- Anonymous sessions, plus optional verified customer linking (Mobile 08) so history follows the customer across devices.
- Conversations, history pagination, idempotent AI messaging, typing/loading/error states, human handoff and return-to-AI (Mobile 07).
- Logout, logout-all, session listing/revocation, handling of revoked devices, disabled apps and suspended tenants.

## API

`OnusSyncProvider`, `useOnusSync()`, `useOnusChat()`, `OnusSyncClient` (`conversations`, `identity`, `logout`, `logoutAll`, `listSessions`, `revokeSession`, `resetDevice`), `OnusSyncError`, plus typed config, callbacks, and responses (see `src/types.ts`).

## Docs

[Installation](docs/installation.md) · [Expo](docs/expo.md) · [React Native CLI](docs/react-native-cli.md) · [Configuration](docs/configuration.md) · [Authentication lifecycle](docs/authentication.md) · [Chat](docs/chat.md) · [Identity](docs/identity.md) · [Release checklist](docs/release-checklist.md)

## Development

```bash
npm install
npm run verify        # typecheck + lint + build + tests
npm run pack:check    # shows what would be published (does not publish)
```

Tests run against an in-memory model of the Mobile 05–08 API that verifies real ECDSA signatures, token rotation with reuse detection, idempotency, and identity assertions.

## Limitations

- **Not run on a device or emulator.** The Kotlin module compiles (Gradle, via Expo prebuild) but Keystore, StrongBox and Play Integrity behavior is unexercised on hardware. The fake backend mirrors the backend source, not a live server.
- **No push.** Human replies arrive by polling while the chat is open.
- History loads forward by sequence (the API's `afterSequence` model); there is no "load older" paging.
- No Expo Go support (native module).
- Customers/devices revoked in the dashboard are discovered on the next network call.
- The SDK does not check for Play Services updates or prompt the user when Play Integrity is unavailable; it reports `ATTESTATION_UNAVAILABLE`.
- A single device-level conversation list: no per-conversation unread counts.
