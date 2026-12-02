import { OnusSyncError } from '../errors';
import type { DeviceKey, DeviceSecurity, InstallationInfo } from './device-security';

// The Android module is `OnusSyncSecurity` (android/src/main/java/com/onussync/reactnative).
// `react-native` is required lazily so the rest of the SDK can be loaded and tested in plain
// Node.js without a React Native runtime.

interface NativeModuleShape {
  getOrCreateKey(alias: string): Promise<DeviceKey>;
  sign(alias: string, message: string): Promise<string>;
  deleteKey(alias: string): Promise<void>;
  secureGet(name: string): Promise<string | null>;
  secureSet(name: string, value: string): Promise<void>;
  secureDelete(name: string): Promise<void>;
  getInstallationInfo(): Promise<InstallationInfo>;
  requestIntegrityToken(message: string, cloudProjectNumber: string): Promise<string>;
  randomHex(byteLength: number): Promise<string>;
}

declare const require: (id: string) => unknown;

function loadNativeModule(): NativeModuleShape {
  let reactNative: { Platform: { OS: string }; NativeModules: Record<string, unknown> };

  try {
    reactNative = require('react-native') as typeof reactNative;
  } catch (cause) {
    throw new OnusSyncError('NATIVE_MODULE_UNAVAILABLE', 'react-native could not be loaded.', { cause });
  }

  if (reactNative.Platform.OS !== 'android') {
    throw new OnusSyncError('UNSUPPORTED_PLATFORM', 'The OnusSync SDK supports Android only.');
  }

  const module = reactNative.NativeModules.OnusSyncSecurity as NativeModuleShape | undefined;

  if (!module) {
    throw new OnusSyncError(
      'NATIVE_MODULE_UNAVAILABLE',
      'The OnusSync native module is not linked. Rebuild the Android app (Expo Go is not supported; use a development build).',
    );
  }

  return module;
}

// Native rejections carry a stable `code`; translate them into SDK errors.
function translateNativeError(error: unknown): OnusSyncError {
  if (error instanceof OnusSyncError) return error;

  const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : '';
  const message = error instanceof Error ? error.message.slice(0, 300) : 'Native operation failed.';

  switch (code) {
    case 'E_INTEGRITY_UNAVAILABLE':
      return new OnusSyncError('ATTESTATION_UNAVAILABLE', message, { retryable: true, cause: error });
    case 'E_INTEGRITY_FAILED':
      return new OnusSyncError('ATTESTATION_FAILED', message, { cause: error });
    case 'E_KEY':
    case 'E_STORAGE':
      return new OnusSyncError('STORAGE_ERROR', message, { cause: error });
    default:
      return new OnusSyncError('STORAGE_ERROR', message, { cause: error });
  }
}

/** Create the production bridge. Throws `UNSUPPORTED_PLATFORM` or `NATIVE_MODULE_UNAVAILABLE`. */
export function createNativeDeviceSecurity(): DeviceSecurity {
  const native = loadNativeModule();

  const guard = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw translateNativeError(error);
    }
  };

  return {
    getOrCreateKey: (alias) => guard(() => native.getOrCreateKey(alias)),
    sign: (alias, message) => guard(() => native.sign(alias, message)),
    deleteKey: (alias) => guard(() => native.deleteKey(alias)),
    secureGet: (name) => guard(() => native.secureGet(name)),
    secureSet: (name, value) => guard(() => native.secureSet(name, value)),
    secureDelete: (name) => guard(() => native.secureDelete(name)),
    getInstallationInfo: () => guard(() => native.getInstallationInfo()),
    requestIntegrityToken: (message, project) => guard(() => native.requestIntegrityToken(message, project)),
    randomHex: (length) => guard(() => native.randomHex(length)),
  };
}
