# Expo setup

The SDK contains native code (Android Keystore, Play Integrity), so it needs a **development build**. Expo Go cannot load it; the SDK reports `NATIVE_MODULE_UNAVAILABLE` there.

Expo autolinks the module during prebuild. Add the optional-but-recommended config plugin for production: it excludes the secure token store from backups and adds upload-key release signing ([release-signing.md](release-signing.md)).

```json
{ "expo": { "plugins": ["@onus-sync/react-native"] } }
```

```bash
npx expo install expo-dev-client            # optional but recommended for development
npm install @onus-sync/react-native
npx expo prebuild --platform android        # generates android/ (CNG)
npx expo run:android                        # or: eas build --profile development --platform android
```

## app.json

Use a stable Android application ID. **It must equal the package name registered for the mobile app in the OnusSync dashboard**; the server rejects any other package (`PACKAGE_MISMATCH`).

```json
{ "expo": { "platforms": ["android"], "android": { "package": "com.yourcompany.shop" } } }
```

## Environment

`EXPO_PUBLIC_*` values are bundled into the app. Only put public values there (`publicAppId`, API URL, Play Integrity project number). Never put server secrets, identity private keys, or admin tokens in the app.

## Verified

The example in [`example/`](../example) type-checks and bundles for Android with `expo export --platform android` (Expo SDK 58, React Native 0.88). The Kotlin module was compiled with Gradle through `expo prebuild`. It has not been run on a device or emulator.
