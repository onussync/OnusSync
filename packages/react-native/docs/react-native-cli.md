# React Native CLI setup

```bash
npm install @onus-sync/react-native
cd android && ./gradlew :app:dependencies >/dev/null   # optional: confirm autolinking
```

Autolinking registers `OnusSyncSecurityPackage` automatically (`react-native.config.js` is included). No `MainApplication` edits are needed.

## Checks

1. `android/build.gradle`: `minSdkVersion` is 24 or higher.
2. `applicationId` in `android/app/build.gradle` equals the package registered in the dashboard.
3. Hermes or JSC both work; the SDK needs `fetch`, `AbortController`, and `URL`, which React Native provides.
4. Release builds: the library ships `consumer-rules.pro` (merged automatically) that keeps the security module. If you add custom shrinking rules, do not strip `com.onussync.reactnative.*`.
5. Signing and backup rules for production: see [release-signing.md](release-signing.md).

## Backups

Stored tokens are encrypted with a Keystore key that is **not** included in Android backups. If a backup restores the encrypted values on a new phone, they are unreadable; the SDK treats that as "no session" and registers the new device. To avoid restoring dead data, exclude the preferences file in your backup rules:

```xml
<!-- res/xml/data_extraction_rules.xml (and fullBackupContent for API < 31) -->
<exclude domain="sharedpref" path="onussync_secure_store.xml" />
```
