# Release signing, backup and R8 (Android)

Applies to the Expo plugin path and to React Native CLI apps. Expo generates the Gradle changes for you; CLI apps copy them by hand (see the end).

## 1. Upload-key signing

Release builds are signed with **your upload key**, read from Gradle properties or environment variables. Nothing is hardcoded, and the keystore never lives in the repo.

| Name | Meaning |
| --- | --- |
| `ONUSSYNC_UPLOAD_STORE_FILE` | Absolute path to the upload keystore (a relative path resolves from `android/`) |
| `ONUSSYNC_UPLOAD_STORE_PASSWORD` | Keystore password |
| `ONUSSYNC_UPLOAD_KEY_ALIAS` | Key alias |
| `ONUSSYNC_UPLOAD_KEY_PASSWORD` | Key password |

Each can be a `-P` flag, a line in `~/.gradle/gradle.properties` (user-level, outside the repo), or an environment variable (CI secret).

### Create the upload key (once, by you)

```bash
keytool -genkeypair -v -keystore ~/secure/onussync-upload.keystore -alias upload \
  -keyalg RSA -keysize 2048 -validity 10000
```

Store it in a password manager or secret store and back it up; losing it means a Play Console upload-key reset. Enrol the app in **Play App Signing** so Google holds the app-signing key and this key is only the upload key. Never commit `*.keystore`, `*.jks`, or passwords.

### Build

```bash
export ONUSSYNC_UPLOAD_STORE_FILE=$HOME/secure/onussync-upload.keystore
export ONUSSYNC_UPLOAD_STORE_PASSWORD=...   # from your secret store
export ONUSSYNC_UPLOAD_KEY_ALIAS=upload
export ONUSSYNC_UPLOAD_KEY_PASSWORD=...
cd android && ./gradlew bundleRelease       # Play Store AAB
```

Behaviour:
- All four set: release is signed with that key.
- Any missing on a release task (`assemble/bundle/install/package...Release`): the build **fails** with the missing names. It never falls back to the debug key silently.
- `-PONUSSYNC_ALLOW_DEBUG_SIGNED_RELEASE=true` is an explicit opt-out for local, non-distributable builds.
- Debug builds are untouched (debug keystore).

## 2. Backup exclusion

The encrypted token store (`onussync_secure_store.xml`) is excluded from cloud backup and device transfer, so a restore never brings back ciphertext whose Keystore key did not move. The Expo plugin writes `res/xml/onussync_data_extraction_rules.xml` (API 31+) and `onussync_backup_rules.xml` (API < 31) and points the manifest at them.

If your app already sets `android:dataExtractionRules` or `android:fullBackupContent`, the plugin leaves yours alone and prints a warning. Add this line to your own files:

```xml
<exclude domain="sharedpref" path="onussync_secure_store.xml" />
```
(inside `<cloud-backup>` and `<device-transfer>` for data extraction rules, and directly inside `<full-backup-content>` for the older format).

## 3. R8 / ProGuard

The Android library ships `consumer-rules.pro`, merged automatically into the app's release configuration. It keeps `OnusSyncSecurityPackage`, `OnusSyncSecurityModule`, its constructor, `getName()`, and every `@ReactMethod`. No action is needed in the app. Check `app/build/outputs/mapping/release/configuration.txt` after a release build to see the merged rules.

## Expo

```json
{ "expo": { "plugins": ["@onus-sync/react-native"] } }
```

Then `npx expo prebuild --platform android`. Only Groovy `android/app/build.gradle` is supported; for Kotlin DSL copy the signing block by hand.

## React Native CLI (manual)

1. Copy the XML files from the section above into `android/app/src/main/res/xml/` and reference them from `<application>` in `AndroidManifest.xml` (`android:dataExtractionRules`, `android:fullBackupContent`).
2. Add a release `signingConfig` in `android/app/build.gradle` that reads the four properties above, and set `buildTypes.release.signingConfig` to it. Remove any `signingConfig signingConfigs.debug` from `release`.
3. Consumer R8 rules are automatic.

## Still manual (cannot be automated here)

Real upload key, Play App Signing enrolment, production `google-services.json` (never use a placeholder file in a distributable build), and an internal-testing-track install on a real device.
