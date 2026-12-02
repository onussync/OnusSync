// Mobile 08: assertion verification and request validation (no database).
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import {
  parseIdentityPublicKey, readAssertionHeader, validateAssertionClaims, verifyAssertionSignature,
} from '../dist/modules/mobile-identity/mobile-identity.crypto.js';
import {
  validateCreateIdentityKey, validateEmptyBody, validateLinkRequest,
} from '../dist/modules/mobile-identity/mobile-identity.validation.js';
import { makeBusinessKey, signAssertion } from './helpers/mobile-identity-assertions.mjs';

const APP = 'ma_unit_test_public_app_id_0001';
const NONCE = 'A'.repeat(43);
const NOW = new Date();
const nowSeconds = Math.floor(NOW.getTime() / 1000);

const verify = (key, token, { registered = key } = {}) => {
  const header = readAssertionHeader(token);
  return header !== null && verifyAssertionSignature(header, { algorithm: registered.algorithm, publicKey: registered.publicKeyBase64 });
};

for (const algorithm of ['ES256', 'EdDSA']) {
  test(`${algorithm}: a correctly signed assertion verifies; tampering and other keys do not`, () => {
    const key = makeBusinessKey(algorithm);
    const token = signAssertion(key, { publicAppId: APP, sub: 'cust-1', nonce: NONCE });
    assert.equal(verify(key, token), true);

    const [h, p, s] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ aud: APP, sub: 'cust-2', nonce: NONCE, iat: nowSeconds, exp: nowSeconds + 60 })).toString('base64url');
    assert.equal(verify(key, `${h}.${forgedPayload}.${s}`), false, 'payload swap');
    const flipped = Buffer.from(s, 'base64url');
    flipped[0] ^= 0xff;
    assert.equal(verify(key, `${h}.${p}.${flipped.toString('base64url')}`), false, 'corrupted signature');
    assert.equal(verify(key, signAssertion(key, { publicAppId: APP, sub: 'x', nonce: NONCE, signWith: makeBusinessKey(algorithm, key.keyId) })), false, 'signed by another key');
  });
}

test('the algorithm comes from the registered key, never from the token header', () => {
  const es = makeBusinessKey('ES256', 'k1');
  const ed = makeBusinessKey('EdDSA', 'k1');
  // Token claims EdDSA but the registered key is ES256 (and vice versa).
  assert.equal(verify(es, signAssertion(ed, { publicAppId: APP, sub: 'c', nonce: NONCE }), { registered: es }), false);
  assert.equal(verify(ed, signAssertion(es, { publicAppId: APP, sub: 'c', nonce: NONCE }), { registered: ed }), false);
  for (const alg of ['none', 'HS256', 'RS256', 'es256', '']) {
    assert.equal(verify(es, signAssertion(es, { publicAppId: APP, sub: 'c', nonce: NONCE, header: { alg } })), false, `alg ${alg}`);
  }
  // An HMAC signed with the public key as the secret (classic confusion attack) is not accepted.
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'k1' })).toString('base64url');
  assert.equal(readAssertionHeader(`${header}.e30.c2ln`)?.algorithm, 'HS256');
  assert.equal(verifyAssertionSignature(readAssertionHeader(`${header}.e30.c2ln`), { algorithm: 'ES256', publicKey: es.publicKeyBase64 }), false);
});

test('headers that change verification behavior or are malformed are refused', () => {
  const key = makeBusinessKey('ES256', 'k1');
  for (const header of [{ crit: ['x'] }, { jku: 'https://evil.test/keys' }, { jwk: {} }, { x5u: 'https://evil.test' }, { x5c: [] }]) {
    assert.equal(readAssertionHeader(signAssertion(key, { publicAppId: APP, sub: 'c', nonce: NONCE, header })), null);
  }
  assert.equal(readAssertionHeader(signAssertion(key, { publicAppId: APP, sub: 'c', nonce: NONCE, header: { kid: 7 } })), null);
  for (const bad of ['', 'a.b', 'a.b.c.d', 'a..c', '%%%.b.c', `${'a'.repeat(5000)}.b.c`, 'e30.e30.']) {
    assert.equal(readAssertionHeader(bad), null, bad.slice(0, 20));
  }
});

test('claims: audience, subject, nonce, lifetime, and clock window are enforced', () => {
  const key = makeBusinessKey();
  const claimsOf = (claims) => validateAssertionClaims(
    signAssertion(key, { publicAppId: APP, sub: 'cust-1', nonce: NONCE, claims, now: nowSeconds }).split('.')[1], APP, NOW);

  assert.deepEqual(claimsOf({}), { ok: true, claims: { externalCustomerId: 'cust-1', nonce: NONCE } });
  assert.equal(claimsOf({ aud: 'ma_another_app_id_000000001' }).reason, 'wrong_audience');
  assert.equal(claimsOf({ aud: [APP] }).reason, 'wrong_audience', 'audience must be the exact string');
  assert.equal(claimsOf({ iat: nowSeconds - 200, exp: nowSeconds - 1 }).reason, 'expired');
  assert.equal(claimsOf({ iat: nowSeconds - 10, exp: nowSeconds }).reason, 'expired', 'exp is exclusive');
  assert.equal(claimsOf({ iat: nowSeconds + 3600, exp: nowSeconds + 3700 }).reason, 'not_yet_valid');
  assert.equal(claimsOf({ iat: nowSeconds, exp: nowSeconds + 301 }).reason, 'malformed', 'lifetime above five minutes');
  assert.equal(claimsOf({ exp: nowSeconds - 5, iat: nowSeconds }).reason, 'malformed', 'exp before iat');
  for (const bad of [{ sub: undefined }, { sub: 'a@b.com' }, { sub: 'has space' }, { sub: '' }, { sub: 'x'.repeat(129) }, { sub: 12 },
    { nonce: undefined }, { nonce: 'short' }, { iat: '1' }, { exp: 1.5 }, { iat: undefined }]) {
    assert.equal(claimsOf(bad).ok, false, JSON.stringify(bad));
  }
});

test('public keys: only well-formed ES256 (P-256) and Ed25519 SPKI keys are accepted, never private keys', () => {
  const es = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  const ed = generateKeyPairSync('ed25519');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = (pair) => pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

  assert.ok(parseIdentityPublicKey('ES256', spki(es)));
  assert.ok(parseIdentityPublicKey('EdDSA', spki(ed)));
  assert.match(parseIdentityPublicKey('ES256', spki(es)).fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(parseIdentityPublicKey('ES256', spki(ed)), null, 'wrong algorithm for key');
  assert.equal(parseIdentityPublicKey('EdDSA', spki(es)), null);
  assert.equal(parseIdentityPublicKey('ES256', spki(p384)), null, 'wrong curve');
  assert.equal(parseIdentityPublicKey('ES256', spki(rsa)), null);
  assert.equal(parseIdentityPublicKey('ES256', es.privateKey.export({ format: 'pem', type: 'pkcs8' })), null, 'a private key is refused');
  assert.equal(parseIdentityPublicKey('EdDSA', ed.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')), null);
  assert.equal(parseIdentityPublicKey('ES256', `${spki(es)}AAAA`), null, 'trailing bytes');
});

test('request validation: strict bodies, no tenant or customer identifiers from the client', () => {
  const key = makeBusinessKey();
  const assertion = signAssertion(key, { publicAppId: APP, sub: 'c', nonce: NONCE });
  assert.deepEqual(validateLinkRequest({ assertion }), { assertion });
  for (const body of [null, [], 'x', {}, { assertion: 5 }, { assertion: 'short' }, { assertion: 'x'.repeat(5000) },
    { assertion, externalUserId: 'victim' }, { assertion, businessId: 'x' }, { assertion, customerId: 'victim' }]) {
    assert.throws(() => validateLinkRequest(body), { code: 'VALIDATION_ERROR' });
  }
  validateEmptyBody(undefined); validateEmptyBody({});
  assert.throws(() => validateEmptyBody({ externalUserId: 'victim' }), { code: 'VALIDATION_ERROR' });

  const good = { keyId: 'prod-2026.1', algorithm: 'ES256', publicKey: key.publicKeyBase64 };
  assert.equal(validateCreateIdentityKey(good).keyId, 'prod-2026.1');
  for (const bad of [{ keyId: '' }, { keyId: 'a b' }, { keyId: 'x'.repeat(65) }, { algorithm: 'RS256' }, { algorithm: 'none' },
    { publicKey: 'AAAA' }, { publicKey: undefined }, { businessId: 'x' }, { mobileAppId: 'x' }]) {
    assert.throws(() => validateCreateIdentityKey({ ...good, ...bad }), { code: 'VALIDATION_ERROR' }, JSON.stringify(bad));
  }
});
