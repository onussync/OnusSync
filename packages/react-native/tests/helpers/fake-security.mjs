import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/**
 * In-memory stand-in for the Android Keystore bridge. It uses real P-256 keys and real
 * SHA256withECDSA (DER) signatures, so the fake backend verifies genuine proof of possession.
 * The private key lives only in this closure, mirroring the "never leaves the Keystore" rule.
 */
export function createFakeSecurity(options = {}) {
  const keys = new Map();
  const store = new Map();
  const calls = { sign: [], integrity: [], getOrCreateKey: 0, secureSet: [] };
  const control = {
    integrityError: null,
    storageWriteError: null,
    packageName: options.packageName ?? 'com.example.shop',
  };

  return {
    keys,
    store,
    calls,
    control,

    async getOrCreateKey(alias) {
      calls.getOrCreateKey += 1;
      if (!keys.has(alias)) {
        const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const der = pair.publicKey.export({ format: 'der', type: 'spki' });
        keys.set(alias, {
          privateKey: pair.privateKey,
          publicKey: der.toString('base64'),
          fingerprint: createHash('sha256').update(der).digest('hex'),
        });
      }
      const key = keys.get(alias);
      return { publicKey: key.publicKey, fingerprint: key.fingerprint, hardwareBacked: true };
    },

    async sign(alias, message) {
      calls.sign.push(message);
      return sign('sha256', Buffer.from(message, 'utf8'), { key: keys.get(alias).privateKey, dsaEncoding: 'der' }).toString('base64');
    },

    async deleteKey(alias) {
      keys.delete(alias);
    },

    async secureGet(name) {
      return store.get(name) ?? null;
    },

    async secureSet(name, value) {
      if (control.storageWriteError) throw control.storageWriteError;
      calls.secureSet.push(name);
      store.set(name, value);
    },

    async secureDelete(name) {
      store.delete(name);
    },

    async getInstallationInfo() {
      return {
        packageName: control.packageName,
        appVersionName: '1.2.3',
        appVersionCode: 12,
        androidSdkInt: 34,
        manufacturer: 'Google',
        model: 'Pixel 8',
      };
    },

    async requestIntegrityToken(message, cloudProjectNumber) {
      calls.integrity.push({ message, cloudProjectNumber });
      if (control.integrityError) throw control.integrityError;
      return `fake-integrity.${createHash('sha256').update(message).digest('base64url')}`;
    },

    async randomHex(byteLength) {
      return randomBytes(byteLength).toString('hex');
    },
  };
}
