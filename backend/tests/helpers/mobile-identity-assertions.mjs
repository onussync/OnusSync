// Test helper: acts as a tenant's business backend, signing identity assertions (Mobile 08).
import { generateKeyPairSync, sign } from 'node:crypto';

const b64u = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export function makeBusinessKey(algorithm = 'ES256', keyId = `k-${Math.random().toString(36).slice(2, 10)}`) {
  const { publicKey, privateKey } = algorithm === 'ES256'
    ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    : generateKeyPairSync('ed25519');
  return { algorithm, keyId, privateKey, publicKeyBase64: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}

/** Sign an assertion; `header`/`claims` overrides let tests build malformed or malicious tokens. */
export function signAssertion(key, { publicAppId, sub, nonce, header = {}, claims = {}, now = Math.floor(Date.now() / 1000), signWith = key }) {
  const headerPart = b64u({ alg: key.algorithm, typ: 'JWT', kid: key.keyId, ...header });
  const payload = { aud: publicAppId, sub, nonce, iat: now, exp: now + 120, ...claims };
  for (const [name, value] of Object.entries(payload)) if (value === undefined) delete payload[name];
  const payloadPart = b64u(payload);
  const data = Buffer.from(`${headerPart}.${payloadPart}`, 'ascii');
  const signature = signWith.algorithm === 'ES256'
    ? sign('sha256', data, { key: signWith.privateKey, dsaEncoding: 'ieee-p1363' })
    : sign(null, data, signWith.privateKey);
  return `${headerPart}.${payloadPart}.${signature.toString('base64url')}`;
}
