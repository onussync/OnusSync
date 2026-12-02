package com.onussync.reactnative

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityTokenRequest
import java.nio.charset.StandardCharsets
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.ProviderException
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Native half of the OnusSync SDK.
 *
 * - Device identity: a P-256 signing key generated inside the Android Keystore. The private key is
 *   non-exportable; JavaScript only ever receives the public key and signatures.
 * - Secure storage: values are encrypted with an AES-256-GCM key held in the Keystore and stored in
 *   a private SharedPreferences file. Ciphertext is useless without the Keystore key, which is
 *   never included in backups.
 * - Play Integrity: requests a token bound to the server challenge. It never fabricates a token.
 */
class OnusSyncSecurityModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {

  // Keystore and crypto work is off the JS and UI threads, one operation at a time.
  private val executor = Executors.newSingleThreadExecutor()
  private val random = SecureRandom()

  override fun getName() = "OnusSyncSecurity"

  override fun invalidate() {
    executor.shutdown()
    super.invalidate()
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

  private fun run(promise: Promise, errorCode: String, block: () -> Unit) {
    executor.execute {
      try {
        block()
      } catch (error: Exception) {
        promise.reject(errorCode, error.message ?: error.javaClass.simpleName)
      }
    }
  }

  // ---- Device signing key --------------------------------------------------------------------

  @ReactMethod
  fun getOrCreateKey(alias: String, promise: Promise) = run(promise, "E_KEY") {
    val store = keyStore()

    if (!store.containsAlias(alias)) {
      generateSigningKey(alias)
    }

    val certificate = store.getCertificate(alias)
      ?: throw IllegalStateException("The device key could not be read.")
    val publicKeyBytes = certificate.publicKey.encoded // X.509 SubjectPublicKeyInfo DER
    val fingerprint = MessageDigest.getInstance("SHA-256").digest(publicKeyBytes)
      .joinToString("") { "%02x".format(it) }

    val result = Arguments.createMap()
    result.putString("publicKey", Base64.encodeToString(publicKeyBytes, Base64.NO_WRAP))
    result.putString("fingerprint", fingerprint)
    result.putBoolean("hardwareBacked", isHardwareBacked(alias))
    promise.resolve(result)
  }

  private fun generateSigningKey(alias: String) {
    // Prefer StrongBox (dedicated secure element) and fall back to the TEE-backed Keystore.
    val strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)

    try {
      createSigningKey(alias, strongBox)
    } catch (error: StrongBoxUnavailableException) {
      createSigningKey(alias, false)
    } catch (error: ProviderException) {
      if (!strongBox) throw error
      createSigningKey(alias, false)
    }
  }

  private fun createSigningKey(alias: String, strongBox: Boolean) {
    val builder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .setUserAuthenticationRequired(false)

    if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      builder.setIsStrongBoxBacked(true)
    }

    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE).apply {
      initialize(builder.build())
      generateKeyPair()
    }
  }

  private fun isHardwareBacked(alias: String): Boolean = try {
    val key = keyStore().getKey(alias, null)
    val factory = java.security.KeyFactory.getInstance(key.algorithm, ANDROID_KEYSTORE)
    val info = factory.getKeySpec(key, android.security.keystore.KeyInfo::class.java)
    info.isInsideSecureHardware
  } catch (error: Exception) {
    false
  }

  @ReactMethod
  fun sign(alias: String, message: String, promise: Promise) = run(promise, "E_KEY") {
    val privateKey = keyStore().getKey(alias, null) as? java.security.PrivateKey
      ?: throw IllegalStateException("The device key does not exist.")
    val signer = Signature.getInstance("SHA256withECDSA")
    signer.initSign(privateKey)
    signer.update(message.toByteArray(StandardCharsets.UTF_8))
    // ASN.1 DER, which is what the OnusSync server verifies.
    promise.resolve(Base64.encodeToString(signer.sign(), Base64.NO_WRAP))
  }

  @ReactMethod
  fun deleteKey(alias: String, promise: Promise) = run(promise, "E_KEY") {
    val store = keyStore()
    if (store.containsAlias(alias)) store.deleteEntry(alias)
    promise.resolve(null)
  }

  // ---- Secure storage ------------------------------------------------------------------------

  private fun prefs() = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun storageKey(): SecretKey {
    val store = keyStore()
    (store.getKey(STORAGE_KEY_ALIAS, null) as? SecretKey)?.let { return it }

    val spec = KeyGenParameterSpec.Builder(
      STORAGE_KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setUserAuthenticationRequired(false)
      .build()

    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
      .apply { init(spec) }
      .generateKey()
  }

  @ReactMethod
  fun secureSet(name: String, value: String, promise: Promise) = run(promise, "E_STORAGE") {
    val cipher = Cipher.getInstance(AES_GCM)
    cipher.init(Cipher.ENCRYPT_MODE, storageKey()) // the Keystore generates a fresh random IV
    val ciphertext = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
    val packed = cipher.iv + ciphertext
    // commit() so a rotated refresh token is on disk before the promise resolves.
    val saved = prefs().edit().putString(name, Base64.encodeToString(packed, Base64.NO_WRAP)).commit()
    if (!saved) throw IllegalStateException("Secure storage write failed.")
    promise.resolve(null)
  }

  @ReactMethod
  fun secureGet(name: String, promise: Promise) = run(promise, "E_STORAGE") {
    val stored = prefs().getString(name, null)

    if (stored == null) {
      promise.resolve(null)
      return@run
    }

    try {
      val packed = Base64.decode(stored, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(AES_GCM)
      cipher.init(
        Cipher.DECRYPT_MODE,
        storageKey(),
        GCMParameterSpec(GCM_TAG_BITS, packed, 0, GCM_IV_BYTES),
      )
      val plain = cipher.doFinal(packed, GCM_IV_BYTES, packed.size - GCM_IV_BYTES)
      promise.resolve(String(plain, StandardCharsets.UTF_8))
    } catch (error: Exception) {
      // Unreadable ciphertext (for example restored by a device-to-device transfer without the
      // Keystore key) is treated as absent, so the SDK re-registers instead of failing forever.
      prefs().edit().remove(name).commit()
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun secureDelete(name: String, promise: Promise) = run(promise, "E_STORAGE") {
    val deleted = prefs().edit().remove(name).commit()
    if (!deleted) throw IllegalStateException("Secure storage delete failed.")
    promise.resolve(null)
  }

  // ---- Installation info ---------------------------------------------------------------------

  @ReactMethod
  fun getInstallationInfo(promise: Promise) = run(promise, "E_STORAGE") {
    val info = Arguments.createMap()
    info.putString("packageName", context.packageName) // from the OS, not from JavaScript
    info.putInt("androidSdkInt", Build.VERSION.SDK_INT)
    Build.MANUFACTURER?.let { info.putString("manufacturer", it) }
    Build.MODEL?.let { info.putString("model", it) }

    try {
      val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
      pkg.versionName?.let { info.putString("appVersionName", it) }
      val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pkg.longVersionCode else @Suppress("DEPRECATION") pkg.versionCode.toLong()
      if (code in 1..Int.MAX_VALUE) info.putInt("appVersionCode", code.toInt())
    } catch (error: Exception) {
      // Version metadata is optional.
    }

    promise.resolve(info)
  }

  // ---- Play Integrity ------------------------------------------------------------------------

  @ReactMethod
  fun requestIntegrityToken(message: String, cloudProjectNumber: String, promise: Promise) {
    val projectNumber = cloudProjectNumber.toLongOrNull()

    if (projectNumber == null) {
      promise.reject("E_INTEGRITY_FAILED", "The Google Cloud project number is not valid.")
      return
    }

    // The same value the server derives from the signed message, so a verdict cannot be reused
    // for another registration.
    val digest = MessageDigest.getInstance("SHA-256").digest(message.toByteArray(StandardCharsets.UTF_8))
    val requestHash = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    try {
      IntegrityManagerFactory.create(context)
        .requestIntegrityToken(
          IntegrityTokenRequest.builder()
            .setCloudProjectNumber(projectNumber)
            .setNonce(requestHash)
            .build(),
        )
        .addOnSuccessListener { response -> promise.resolve(response.token()) }
        .addOnFailureListener { error ->
          // Play services missing, no network, throttling, or an unlinked project: the caller must
          // treat these as "attestation unavailable" and must not substitute a fake token.
          promise.reject("E_INTEGRITY_UNAVAILABLE", error.message ?: "Play Integrity is unavailable.")
        }
    } catch (error: Exception) {
      promise.reject("E_INTEGRITY_UNAVAILABLE", error.message ?: "Play Integrity is unavailable.")
    }
  }

  // ---- Randomness ----------------------------------------------------------------------------

  @ReactMethod
  fun randomHex(byteLength: Int, promise: Promise) {
    if (byteLength < 1 || byteLength > 64) {
      promise.reject("E_STORAGE", "byteLength must be between 1 and 64.")
      return
    }

    val bytes = ByteArray(byteLength)
    random.nextBytes(bytes)
    promise.resolve(bytes.joinToString("") { "%02x".format(it) })
  }

  private companion object {
    const val ANDROID_KEYSTORE = "AndroidKeyStore"
    const val PREFS_NAME = "onussync_secure_store"
    const val STORAGE_KEY_ALIAS = "onussync.storage-key.v1"
    const val AES_GCM = "AES/GCM/NoPadding"
    const val GCM_IV_BYTES = 12
    const val GCM_TAG_BITS = 128
  }
}
