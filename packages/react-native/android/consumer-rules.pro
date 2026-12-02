# Consumer R8/ProGuard rules for @onus-sync/react-native.
# Shipped with the Android library and merged into the app's release build automatically.
# React Native already keeps @ReactMethod members; these rules make the OnusSync guarantee explicit
# so a custom shrinker configuration in the host app cannot silently strip the security module.

-keep class com.onussync.reactnative.OnusSyncSecurityPackage { <init>(); }
-keep class com.onussync.reactnative.OnusSyncSecurityModule {
    <init>(com.facebook.react.bridge.ReactApplicationContext);
    public java.lang.String getName();
    @com.facebook.react.bridge.ReactMethod <methods>;
}
