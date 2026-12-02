// Mobile 05: pure logic for Android installation registration — challenge generation, P-256
// proof of possession, attestation policy (dev vs production), Play Integrity verdict checks,
// request validation, and the rate-limit policy. No database or network.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';

Object.assign(process.env, {
  PORT: '3000',
  NODE_ENV: 'test',
  CORS_ORIGIN: 'http://localhost:5173',
  AI_SERVICE_URL: 'http://127.0.0.1:8001',
  AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
  DATABASE_URL: 'postgresql://test:example-password@127.0.0.1:9/never_used',
});

const crypto = await import('../dist/modules/mobile-installations/mobile-installations.crypto.js');
const attestation = await import('../dist/modules/mobile-installations/mobile-installations.attestation.js');
const validation = await import('../dist/modules/mobile-installations/mobile-installations.validation.js');
const { createInstallationRateLimiters } = await import('../dist/modules/mobile-installations/mobile-installations.routes.js');
const { validateEnv } = await import('../dist/config/env.js');

const APP_ID = 'ma_' + 'A'.repeat(32);
const PACKAGE = 'com.example.shop';
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return 'NO_ERROR'; };

function newDevice() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  return { privateKey, spki, parsed: crypto.parseP256PublicKey(spki) };
}
const signMessage = (privateKey, message) => sign('sha256', message, { key: privateKey, dsaEncoding: 'der' }).toString('base64');

test('challenges are 256-bit, URL-safe, unique, and stored only as a hash', () => {
  const values = new Set(Array.from({ length: 200 }, () => crypto.generateChallenge()));
  assert.equal(values.size, 200);
  for (const value of values) assert.match(value, /^[A-Za-z0-9_-]{43}$/);
  const [challenge] = values;
  assert.match(crypto.hashChallenge(challenge), /^[0-9a-f]{64}$/);
  assert.notEqual(crypto.hashChallenge(challenge), challenge);
  assert.equal(crypto.hashChallenge(challenge), crypto.hashChallenge(challenge));
});

test('P-256 public keys: accepts SPKI P-256 only, fingerprints are stable', () => {
  const { spki, parsed } = newDevice();
  assert.ok(parsed);
  assert.equal(parsed.publicKey, spki);
  assert.match(parsed.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(crypto.parseP256PublicKey(spki).fingerprint, parsed.fingerprint);

  const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const ed = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const pem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'pkcs8' });
  const trailing = Buffer.concat([Buffer.from(spki, 'base64'), Buffer.from([0])]).toString('base64');
  for (const bad of [p384, rsa, ed, pem, trailing, '', 'AAAA', 'not base64!', 'A'.repeat(2000)]) {
    assert.equal(crypto.parseP256PublicKey(bad), null);
  }
});

test('proof of possession: valid signature verifies; wrong key, tampered message, and junk fail', () => {
  const device = newDevice();
  const other = newDevice();
  const message = crypto.buildSigningMessage({
    challengeId: '11111111-1111-4111-8111-111111111111', publicAppId: APP_ID, packageName: PACKAGE,
    fingerprint: device.parsed.fingerprint, challenge: crypto.generateChallenge(),
  });
  const signature = signMessage(device.privateKey, message);
  assert.equal(crypto.verifyProofOfPossession(device.parsed.der, message, signature), true);
  assert.equal(crypto.verifyProofOfPossession(other.parsed.der, message, signature), false, 'signed by a different key');
  assert.equal(crypto.verifyProofOfPossession(device.parsed.der, Buffer.concat([message, Buffer.from('x')]), signature), false);
  for (const junk of ['', 'AAAA', '!!!!', 'A'.repeat(500), signature.slice(0, -4)]) {
    assert.equal(crypto.verifyProofOfPossession(device.parsed.der, message, junk), false);
  }
});

test('the signing message binds challenge, app, package, and key', () => {
  const base = { challengeId: '11111111-1111-4111-8111-111111111111', publicAppId: APP_ID, packageName: PACKAGE, fingerprint: 'a'.repeat(64), challenge: 'c'.repeat(43) };
  const reference = crypto.buildSigningMessage(base);
  for (const change of [{ challengeId: '22222222-2222-4222-8222-222222222222' }, { publicAppId: 'ma_' + 'B'.repeat(32) },
    { packageName: 'com.other.app' }, { fingerprint: 'b'.repeat(64) }, { challenge: 'd'.repeat(43) }]) {
    assert.notDeepEqual(crypto.buildSigningMessage({ ...base, ...change }), reference);
  }
  assert.notEqual(crypto.buildIntegrityRequestHash(reference), crypto.buildIntegrityRequestHash(crypto.buildSigningMessage({ ...base, challenge: 'd'.repeat(43) })));
});

test('attestation policy: development follows config, production is always enforced', () => {
  const resolve = (nodeEnv, mode, requireDeviceIntegrity) =>
    attestation.resolveAttestationPolicy({ nodeEnv, mode, appConfig: { requireDeviceIntegrity } });
  assert.deepEqual(resolve('development', 'app_config', false), { required: false, verifyIfPresent: true });
  assert.deepEqual(resolve('development', 'app_config', true), { required: true, verifyIfPresent: true });
  assert.deepEqual(resolve('development', 'enforce', false), { required: true, verifyIfPresent: true });
  assert.deepEqual(resolve('development', 'disabled', true), { required: false, verifyIfPresent: false });
  // Production cannot be relaxed by mode or by the app config.
  for (const mode of ['enforce', 'app_config', 'disabled']) {
    for (const flag of [true, false]) assert.equal(resolve('production', mode, flag).required, true, `${mode}/${flag}`);
  }
});

test('environment: production rejects relaxed attestation and secrets are not echoed', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/d', AI_INTERNAL_AUTH_SECRET: 'x'.repeat(32),
  };
  assert.equal(validateEnv({ ...base, NODE_ENV: 'production' }).mobileAttestationMode, 'enforce');
  assert.equal(validateEnv({ ...base, NODE_ENV: 'development' }).mobileAttestationMode, 'app_config');
  assert.equal(validateEnv({ ...base, NODE_ENV: 'development', MOBILE_ATTESTATION_MODE: 'disabled' }).mobileAttestationMode, 'disabled');
  assert.throws(() => validateEnv({ ...base, NODE_ENV: 'production', MOBILE_ATTESTATION_MODE: 'disabled' }), /must be enforce in production/);
  assert.throws(() => validateEnv({ ...base, NODE_ENV: 'production', MOBILE_ATTESTATION_MODE: 'app_config' }), /must be enforce in production/);
  assert.throws(() => validateEnv({ ...base, MOBILE_ATTESTATION_MODE: 'off' }), /MOBILE_ATTESTATION_MODE/);
  const secret = '{"client_email":"x","private_key":"SECRET-PRIVATE-KEY"}';
  assert.throws(() => validateEnv({ ...base, MOBILE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: secret }), (error) => !/SECRET-PRIVATE-KEY/.test(error.message));
  assert.ok(validateEnv({ ...base, MOBILE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: '{"client_email":"a@b.iam","private_key":"' + '-----BEGIN PRIVATE' + ' KEY-----"}' }).mobilePlayIntegrityServiceAccountJson);
});

test('Play Integrity verdict checks', () => {
  const now = new Date('2026-12-02T10:00:00Z');
  const expected = { packageName: PACKAGE, requestHash: 'hash-1', now, maxAgeMs: 600_000 };
  const good = () => ({
    requestDetails: { requestPackageName: PACKAGE, requestHash: 'hash-1', timestampMillis: String(now.getTime() - 5000) },
    appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: PACKAGE },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY', 'MEETS_STRONG_INTEGRITY'] },
  });
  const run = (mutate) => { const p = good(); mutate(p); return attestation.evaluateIntegrityVerdict(p, expected); };
  assert.deepEqual(run(() => {}), { passed: true });
  assert.equal(run((p) => { p.requestDetails.requestPackageName = 'com.evil.app'; }).reason, 'package_mismatch');
  assert.equal(run((p) => { p.requestDetails.requestHash = 'other'; }).reason, 'request_hash_mismatch');
  assert.equal(run((p) => { p.requestDetails.timestampMillis = String(now.getTime() - 700_000); }).reason, 'token_stale');
  assert.equal(run((p) => { p.requestDetails.timestampMillis = String(now.getTime() + 3_600_000); }).reason, 'token_stale');
  assert.equal(run((p) => { p.appIntegrity.appRecognitionVerdict = 'UNRECOGNIZED_VERSION'; }).reason, 'app_not_recognized');
  assert.equal(run((p) => { p.appIntegrity.packageName = 'com.evil.app'; }).reason, 'app_not_recognized');
  assert.equal(run((p) => { p.deviceIntegrity.deviceRecognitionVerdict = []; }).reason, 'device_not_trusted');
  assert.equal(run((p) => { delete p.deviceIntegrity; }).reason, 'malformed_verdict');
  assert.equal(attestation.evaluateIntegrityVerdict({}, expected).reason, 'malformed_verdict');
});

test('without a service account the Google verifier fails closed as unavailable', async () => {
  const verifier = attestation.createGooglePlayIntegrityVerifier(null);
  await assert.rejects(() => verifier.decode('token', PACKAGE), (error) => error.kind === 'unavailable');
});

test('request validation: strict fields, no tenant IDs, bounded values', () => {
  const challenge = { publicAppId: APP_ID, packageName: PACKAGE, publicKey: 'A'.repeat(100) };
  assert.equal(validation.validateChallengeRequest(challenge).publicKeyAlgorithm, 'ecdsa-p256');
  for (const bad of [null, [], 'x', { ...challenge, businessId: '1' }, { ...challenge, tenantId: 'x' }, { ...challenge, publicAppId: 'short' },
    { ...challenge, packageName: 'nodots' }, { ...challenge, publicKey: 'A' }, { ...challenge, publicKeyAlgorithm: 'ed25519' }]) {
    assert.equal(codeOf(() => validation.validateChallengeRequest(bad)), 'VALIDATION_ERROR', JSON.stringify(bad));
  }

  const register = {
    publicAppId: APP_ID, challengeId: '11111111-1111-4111-8111-111111111111', challenge: 'c'.repeat(43),
    signature: 'AAAAAAAA', installation: { appVersionName: '1.2.3', appVersionCode: 12, androidSdkInt: 34, model: 'Pixel 8' },
  };
  assert.equal(validation.validateRegisterInstallation(register).integrityToken, null);
  assert.equal(validation.validateRegisterInstallation({ ...register, integrityToken: 'tok' }).integrityToken, 'tok');
  for (const bad of [{ ...register, businessId: 'x' }, { ...register, challengeId: 'nope' }, { ...register, challenge: 'short' },
    { ...register, signature: '' }, { ...register, integrityToken: 5 }, { ...register, integrityToken: 'x'.repeat(20_001) },
    { ...register, installation: { evil: 1 } }, { ...register, installation: { androidSdkInt: 'a' } },
    { ...register, installation: { model: '<script>' } }, { ...register, installation: [] }]) {
    assert.equal(codeOf(() => validation.validateRegisterInstallation(bad)), 'VALIDATION_ERROR', JSON.stringify(bad));
  }
});

test('rate limiters: per-IP and per-app limits return 429 with Retry-After; invalid app IDs share one bucket', async () => {
  const counts = new Map();
  const evaluator = {
    async consume(key, max) {
      const n = (counts.get(key) ?? 0) + 1; counts.set(key, n);
      return { allowed: n <= max, limit: max, remaining: Math.max(0, max - n), retryAfterSeconds: 30 };
    },
  };
  const [ipLimiter, appLimiter] = createInstallationRateLimiters({ evaluator, isEnabled: () => true });
  const run = async (limiter, req) => {
    const headers = {};
    let outcome;
    await limiter({ ip: '203.0.113.9', body: {}, requestId: 'r', ...req }, { set: (k, v) => { headers[k] = v; } }, (e) => { outcome = e; });
    return { error: outcome, headers };
  };
  let last;
  for (let i = 0; i < 21; i += 1) last = await run(ipLimiter, {});
  assert.equal(last.error.statusCode, 429);
  assert.equal(last.error.code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(last.headers['Retry-After'], '30');
  assert.equal((await run(ipLimiter, { ip: '203.0.113.10' })).error, undefined, 'other IPs are unaffected');

  for (let i = 0; i < 120; i += 1) assert.equal((await run(appLimiter, { body: { publicAppId: APP_ID } })).error, undefined);
  assert.equal((await run(appLimiter, { body: { publicAppId: APP_ID } })).error.statusCode, 429);
  assert.equal((await run(appLimiter, { body: { publicAppId: 'ma_' + 'B'.repeat(32) } })).error, undefined);
  for (const body of [{ publicAppId: 'bad id!' }, { publicAppId: 5 }, {}]) await run(appLimiter, { body });
  assert.ok(counts.has(Array.from(counts.keys()).find((k) => k.endsWith(':app:invalid'))), 'garbage IDs fall into one bucket');
});

test('rate limiter fails closed when the limiter backend errors', async () => {
  const [ipLimiter] = createInstallationRateLimiters({ evaluator: { consume: async () => { throw new Error('down'); } }, isEnabled: () => true });
  let outcome;
  await ipLimiter({ ip: '1.2.3.4', body: {} }, { set() {} }, (e) => { outcome = e; });
  assert.equal(outcome?.statusCode, 503);
});
