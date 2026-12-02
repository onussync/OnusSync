/**
 * Everything the SDK needs from the Android platform. The production implementation is the
 * native Keystore module; tests and advanced hosts can supply their own.
 *
 * Contract highlights:
 * - Private keys are generated inside the Android Keystore and are never exported to JavaScript.
 * - Secure storage values are encrypted with a Keystore-held AES-GCM key; they are never written
 *   to AsyncStorage, MMKV, or plain SharedPreferences.
 */
export interface DeviceKey {
  /** Base64 (standard alphabet) SubjectPublicKeyInfo DER of the P-256 public key. */
  publicKey: string;
  /** Lowercase hex SHA-256 of the SPKI DER bytes; must match the server's key fingerprint. */
  fingerprint: string;
  /** True when the key lives in secure hardware (TEE or StrongBox). */
  hardwareBacked: boolean;
}

export interface InstallationInfo {
  /** The Android application ID of the running app (from the OS, not from JavaScript). */
  packageName: string;
  appVersionName?: string;
  appVersionCode?: number;
  androidSdkInt?: number;
  manufacturer?: string;
  model?: string;
}

export interface DeviceSecurity {
  /** Return the key stored under `alias`, creating a non-exportable P-256 signing key if absent. */
  getOrCreateKey(alias: string): Promise<DeviceKey>;
  /** ECDSA P-256 / SHA-256 over the UTF-8 `message`; returns base64 ASN.1 DER. */
  sign(alias: string, message: string): Promise<string>;
  deleteKey(alias: string): Promise<void>;

  secureGet(name: string): Promise<string | null>;
  secureSet(name: string, value: string): Promise<void>;
  secureDelete(name: string): Promise<void>;

  getInstallationInfo(): Promise<InstallationInfo>;
  /**
   * Request a Play Integrity token bound to `message` (the native layer sends
   * base64url(SHA-256(message)) as the request hash). Must reject rather than fake a token.
   */
  requestIntegrityToken(message: string, cloudProjectNumber: string): Promise<string>;
  /** `byteLength` cryptographically secure random bytes as lowercase hex. */
  randomHex(byteLength: number): Promise<string>;
}
