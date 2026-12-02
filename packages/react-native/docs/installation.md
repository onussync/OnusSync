# Installation

`@onus-sync/react-native` is a single package for **Android only**. One SDK serves every customer app: the app is identified by its `publicAppId`, not by a per-customer build.

> Status: this package is **not published to npm**. Until it is, install it from the repository (a `file:` dependency, a workspace, or `npm pack`).

## Requirements

| | |
| --- | --- |
| React Native | 0.73+ (verified against 0.88) |
| React | 18.2+ |
| Android | minSdk 24 (7.0), compile/target SDK 35 |
| Expo | Development builds / prebuild (SDK 50+; verified against 58). **Not Expo Go** |
| OnusSync | A registered mobile app (`publicAppId`) and the Mobile 05–08 APIs |

## Install

```bash
npm install ../path/to/packages/react-native      # or: npm install @onus-sync/react-native once published
```

The package has no runtime dependencies. `react` and `react-native` are peer dependencies.

What the native module adds to your Android build (all via autolinking):

- `com.google.android.play:integrity` (Play Integrity API).
- Kotlin sources that use the Android Keystore for the device key and for encrypting stored tokens.

No permissions are added. `INTERNET` is already declared by React Native apps.

## Next

- Expo: [expo.md](expo.md)
- React Native CLI: [react-native-cli.md](react-native-cli.md)
- Options: [configuration.md](configuration.md)

## Minimal use

```tsx
import { OnusSyncProvider, useOnusChat } from '@onus-sync/react-native';

export default function App() {
  return (
    <OnusSyncProvider config={{ publicAppId: 'YOUR_PUBLIC_APP_ID', baseUrl: 'https://api.your-onussync-host.com' }}>
      <Chat />
    </OnusSyncProvider>
  );
}

function Chat() {
  const chat = useOnusChat();
  // chat.messages, chat.send(text), chat.isAssistantTyping, ...
  return null;
}
```
