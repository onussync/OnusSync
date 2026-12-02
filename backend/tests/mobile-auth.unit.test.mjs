// Mobile 06: pure unit tests for token generation, the authentication signing message, and strict
// request validation. No database is used.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgresql://sentinel:sentinel@127.0.0.1:9/never_used';
process.env.AI_INTERNAL_AUTH_SECRET ??= 'test-internal-auth-secret-32-chars-minimum';

const crypto = await import('../dist/modules/mobile-auth/mobile-auth.crypto.js');
const validation = await import('../dist/modules/mobile-auth/mobile-auth.validation.js');
const installCrypto = await import('../dist/modules/mobile-installations/mobile-installations.crypto.js');

test('token pairs are opaque, prefixed, unique, and hashed with SHA-256', () => {
  const a = crypto.generateTokenPair();
  const b = crypto.generateTokenPair();
  assert.match(a.accessToken, crypto.ACCESS_TOKEN_PATTERN);
  assert.match(a.refreshToken, crypto.REFRESH_TOKEN_PATTERN);
  assert.notEqual(a.accessToken, b.accessToken);
  assert.notEqual(a.refreshToken, b.refreshToken);
  assert.equal(a.accessTokenHash, createHash('sha256').update(a.accessToken).digest('hex'));
  assert.equal(a.refreshTokenHash, createHash('sha256').update(a.refreshToken).digest('hex'));
  assert.notEqual(a.accessTokenHash, a.refreshTokenHash);
  assert.equal(crypto.ACCESS_TOKEN_PATTERN.test(a.refreshToken), false, 'kinds are not interchangeable');
  assert.equal(crypto.REFRESH_TOKEN_PATTERN.test(a.accessToken), false);
});

test('the authentication signing message is domain-separated from registration and binds every field', () => {
  const base = { challengeId: randomUUID(), publicAppId: `ma_${'a'.repeat(24)}`, packageName: 'com.example.app', deviceId: randomUUID(), fingerprint: 'f'.repeat(64), challenge: 'c'.repeat(43) };
  const message = crypto.buildAuthSigningMessage(base).toString('utf8');
  assert.ok(message.startsWith('onussync.mobile.authentication.v1\n'));
  for (const key of Object.keys(base)) {
    const changed = crypto.buildAuthSigningMessage({ ...base, [key]: `${base[key]}x` }).toString('utf8');
    assert.notEqual(changed, message, `${key} is bound`);
  }

  // A registration signature never verifies as an authentication proof and vice versa.
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = publicKey.export({ format: 'der', type: 'spki' });
  const registration = installCrypto.buildSigningMessage({ challengeId: base.challengeId, publicAppId: base.publicAppId, packageName: base.packageName, fingerprint: base.fingerprint, challenge: base.challenge });
  const regSignature = sign('sha256', registration, { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  assert.equal(installCrypto.verifyProofOfPossession(der, crypto.buildAuthSigningMessage(base), regSignature), false);
  const authSignature = sign('sha256', crypto.buildAuthSigningMessage(base), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  assert.equal(installCrypto.verifyProofOfPossession(der, crypto.buildAuthSigningMessage(base), authSignature), true);
  assert.equal(installCrypto.verifyProofOfPossession(der, registration, authSignature), false);
});

test('request validation is strict: exact fields, formats, and no tenant identifiers', () => {
  const appId = `ma_${'a'.repeat(24)}`;
  const deviceId = randomUUID();
  assert.deepEqual(validation.validateAuthChallengeRequest({ publicAppId: appId, deviceId }), { publicAppId: appId, deviceId });
  for (const body of [null, [], 'x', { publicAppId: appId }, { publicAppId: appId, deviceId, businessId: randomUUID() },
    { publicAppId: 'short', deviceId }, { publicAppId: appId, deviceId: 'nope' }]) {
    assert.throws(() => validation.validateAuthChallengeRequest(body), { code: 'VALIDATION_ERROR' });
  }

  const session = { publicAppId: appId, deviceId, challengeId: randomUUID(), challenge: 'c'.repeat(43), signature: 'A'.repeat(96) };
  assert.deepEqual(validation.validateCreateSession(session), session);
  for (const bad of [{ challenge: 'short' }, { signature: 'tiny' }, { signature: 'A'.repeat(201) }, { challengeId: 'x' }, { publicKey: 'A'.repeat(100) }, { business_id: deviceId }]) {
    assert.throws(() => validation.validateCreateSession({ ...session, ...bad }), { code: 'VALIDATION_ERROR' });
  }

  const refresh = { publicAppId: appId, refreshToken: crypto.generateTokenPair().refreshToken };
  assert.deepEqual(validation.validateRefreshSession(refresh), refresh);
  assert.throws(() => validation.validateRefreshSession({ ...refresh, refreshToken: crypto.generateTokenPair().accessToken }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validation.validateRefreshSession({ ...refresh, extra: 1 }), { code: 'VALIDATION_ERROR' });
});

test('bearer parsing accepts only a single well-formed access token', () => {
  const { accessToken, refreshToken } = crypto.generateTokenPair();
  assert.equal(validation.parseBearerToken(`Bearer ${accessToken}`), accessToken);
  for (const header of [undefined, '', 'Bearer', `bearer ${accessToken}`, `Bearer ${refreshToken}`, `Bearer ${accessToken} x`,
    `Bearer  ${accessToken}`, `Basic ${accessToken}`, `Bearer ${accessToken}\n`, 'Bearer oma_short']) {
    assert.equal(validation.parseBearerToken(header), null, String(header));
  }
});
