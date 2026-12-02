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
- Android push notifications via FCM (`client.push`, `useOnusPush`, deep-link parsing, per-device preferences) with optional `@react-native-firebase/*` peer dependencies (Mobile 11).
- Logout, logout-all, session listing/revocation, handling of revoked devices, disabled apps and suspended tenants.

## API

`OnusSyncProvider`, `useOnusSync()`, `useOnusChat()`, `useOnusPush()`, `OnusSyncClient` (`conversations`, `identity`, `push`, `logout`, `logoutAll`, `listSessions`, `revokeSession`, `resetDevice`), `OnusSyncError`, `parseConversationDeepLink`, `buildConversationDeepLink`, `NOTIFICATION_CHANNEL_ID`, plus typed config, callbacks, and responses (see `src/types.ts`).

## Docs

[Prebuilt & Customizable UI](docs/ui.md) · [Installation](docs/installation.md) · [Expo](docs/expo.md) · [React Native CLI](docs/react-native-cli.md) · [Configuration](docs/configuration.md) · [Authentication lifecycle](docs/authentication.md) · [Chat](docs/chat.md) · [Identity](docs/identity.md) · [Push notifications](docs/push-notifications.md) · [Release signing](docs/release-signing.md) · [Release checklist](docs/release-checklist.md) · Example: [example/](example)

## Development

```bash
npm install
npm run verify        # typecheck + lint + build + tests
npm run pack:check    # shows what would be published (does not publish)
cd example && npm install && npm run validate   # typecheck + Metro Android bundle
```

Tests run against an in-memory model of the Mobile 05–08 and 11 APIs that verifies real ECDSA signatures, token rotation with reuse detection, idempotency, identity assertions, and push registration.

## Status & Roadmap

- **Implemented in SDK (Headless & Optional UI)**: Android Keystore P-256 device keys, AES-GCM encrypted token storage, Play Integrity bridge, Mobile 05–08 & 11 client/hooks, optional `@onus-sync/react-native/ui` (`OnusChatView`, `OnusConversationHistoryView`, light/dark themes, English/Tamil localization, component overrides), Expo config plugin, consumer R8 rules, and Expo example app.
- **Requires backend & environment setup**: Live OnusSync Mobile 05–08 & 11 endpoints, registered `publicAppId` + Android `packageName`, Play Console / Google Cloud project linking for Play Integrity (`enforce` mode), and Firebase project + `google-services.json` + server FCM credentials for push.
- **Future roadmap**: Optional Prebuilt Chat UI SDK layer, accepted-handoff termination API (if added to backend), and iOS support.

## Troubleshooting

- `NATIVE_MODULE_UNAVAILABLE`: You are running in Expo Go or forgot to rebuild native code. Use an Expo development build (`npx expo run:android`) or React Native CLI build.
- `PACKAGE_MISMATCH`: Your Android `applicationId` / `expo.android.package` does not match the package name registered in the OnusSync dashboard.
- `ATTESTATION_REQUIRED` / `ATTESTATION_UNAVAILABLE`: Set `playIntegrityCloudProjectNumber` and ensure Play Services + Play Console linking are configured.
- `PUSH_UNAVAILABLE`: Install `@react-native-firebase/app` and `@react-native-firebase/messaging` and configure `google-services.json`.
- `LOGOUT_INCOMPLETE`: Server was unreachable during `logout()`; retry or pass `{ force: true }` to clear local tokens anyway.
- `http://` in local dev: Pass `allowInsecureHttp: true` (development only) and ensure Android cleartext traffic is permitted for your dev host.

## Limitations

- **Not yet verified on a physical device.** The Kotlin module and release APK/AAB compile and pass R8/signing/alignment checks, but Keystore, StrongBox, Play Integrity, and FCM behavior require real-device testing against a live backend.
- History loads forward by sequence (the API's `afterSequence` model); there is no "load older" paging.
- No Expo Go support (native module).
- Customers/devices revoked in the dashboard are discovered on the next network call.
- The SDK does not check for Play Services updates or prompt the user when Play Integrity is unavailable; it reports `ATTESTATION_UNAVAILABLE`.
- A single device-level conversation list: no per-conversation unread counts.
