import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeBackend } from './helpers/fake-backend.mjs';
import { createHarness, rejectsWithCode } from './helpers/harness.mjs';

test('registration proves possession of the Keystore key with a real signature over the server challenge', async () => {
  const { client, backend, security } = createHarness();
  await client.initialize();

  // The fake backend rejects with MOBILE_PROOF_INVALID unless the ECDSA signature verifies, so
  // reaching here already proves it. Also check what was signed and what was sent.
  const [challengeRequest] = backend.requestsTo('POST /installations/challenges');
  assert.equal(challengeRequest.body.publicKeyAlgorithm, 'ecdsa-p256');
  assert.equal(challengeRequest.body.packageName, 'com.example.shop');
  assert.equal(security.calls.sign.length, 2); // registration + first authentication
  assert.match(security.calls.sign[0], /^onussync\.mobile\.installation\.v1\n/);
  assert.match(security.calls.sign[1], /^onussync\.mobile\.authentication\.v1\n/);

  const [registration] = backend.requestsTo('POST /installations');
  assert.deepEqual(Object.keys(registration.body).sort(), ['challenge', 'challengeId', 'installation', 'integrityToken', 'publicAppId', 'signature']);
  assert.deepEqual(registration.body.installation, {
    sdkVersion: '0.1.0', appVersionName: '1.2.3', manufacturer: 'Google', model: 'Pixel 8', appVersionCode: 12, androidSdkInt: 34,
  });
});

test('requests never carry a tenant or business identifier, and unauthenticated calls carry no token', async () => {
  const { client, backend } = createHarness();
  await client.initialize();
  await client.conversations.create();

  for (const entry of backend.log) {
    const serialized = JSON.stringify(entry.body ?? {});
    assert.doesNotMatch(serialized, /tenant|businessId|mobileAppId/i, entry.route);
  }
  for (const entry of backend.log.filter((e) => /installations|auth\/challenges|auth\/sessions$|refresh/.test(e.route))) {
    assert.equal(entry.headers.get('authorization'), null, entry.route);
  }
});

test('the private key is never exposed to JavaScript: only public material crosses the bridge', async () => {
  const { client, security, backend } = createHarness();
  await client.initialize();
  const everything = JSON.stringify(backend.log.map((e) => e.body)) + JSON.stringify([...security.store.values()]);
  assert.doesNotMatch(everything, /PRIVATE KEY/);
  assert.equal(Object.keys(await security.getOrCreateKey('onussync.pub_app_0123456789abcdef.device-key')).sort().join(), 'fingerprint,hardwareBacked,publicKey');
});

test('Play Integrity: required and configured -> token bound to the challenge is sent', async () => {
  const { makeClient, backend, security } = createHarness({ backendOptions: { requireIntegrity: true } });
  const client = makeClient({ playIntegrityCloudProjectNumber: '123456789012' });
  await client.initialize();

  assert.equal(security.calls.integrity.length, 1);
  assert.equal(security.calls.integrity[0].cloudProjectNumber, '123456789012');
  assert.equal(security.calls.integrity[0].message, security.calls.sign[0]);
  assert.match(backend.requestsTo('POST /installations')[0].body.integrityToken, /^fake-integrity\./);
});

test('Play Integrity is never bypassed: required but no project number -> registration fails, nothing is sent', async () => {
  const { client, backend } = createHarness({ backendOptions: { requireIntegrity: true } });
  const error = await rejectsWithCode(client.initialize(), 'ATTESTATION_REQUIRED');
  assert.match(error.message, /playIntegrityCloudProjectNumber/);
  assert.equal(backend.requestsTo('POST /installations').length, 0);
  assert.equal(client.getState().status, 'error');
});

test('Play Integrity is never faked: required and the token cannot be obtained -> registration fails', async () => {
  const { makeClient, backend, security } = createHarness({ backendOptions: { requireIntegrity: true } });
  const { OnusSyncError } = await import('../dist/index.js');
  security.control.integrityError = new OnusSyncError('ATTESTATION_UNAVAILABLE', 'Play services missing', { retryable: true });
  const client = makeClient({ playIntegrityCloudProjectNumber: '123456789012' });

  await rejectsWithCode(client.initialize(), 'ATTESTATION_UNAVAILABLE');
  assert.equal(backend.requestsTo('POST /installations').length, 0);
});

test('Play Integrity optional: a token failure registers without a token instead of failing', async () => {
  const { makeClient, backend, security } = createHarness();
  security.control.integrityError = new Error('no play services');
  const client = makeClient({ playIntegrityCloudProjectNumber: '123456789012' });

  assert.equal((await client.initialize()).status, 'ready');
  assert.equal(backend.requestsTo('POST /installations')[0].body.integrityToken, null);
});

test('server-side attestation rejection is surfaced as ATTESTATION_FAILED', async () => {
  const { makeClient, backend } = createHarness({ backendOptions: { requireIntegrity: true } });
  const client = makeClient({ playIntegrityCloudProjectNumber: '123456789012' });
  backend.respondWith(/POST \/installations$/, () => new Response(JSON.stringify({ error: { code: 'MOBILE_ATTESTATION_FAILED', message: 'Device attestation failed.' } }), { status: 403 }));
  await rejectsWithCode(client.initialize(), 'ATTESTATION_FAILED');
});

test('the SDK refuses to sign a challenge that is not exactly the app-bound message (no signing oracle)', async () => {
  const backend = createFakeBackend();
  const real = backend.fetch;
  const tampered = async (url, init) => {
    const response = await real(url, init);
    if (!String(url).endsWith('/installations/challenges')) return response;
    const body = await response.json();
    body.signing.message = `${body.signing.message}\nextra-line`;
    return new Response(JSON.stringify(body), { status: 201 });
  };
  const evil = createHarness({ backend: { ...backend, fetch: tampered } });
  await rejectsWithCode(evil.client.initialize(), 'SIGNING_REFUSED');
  assert.equal(evil.security.calls.sign.length, 0);
});

test('a challenge for a different app or package is refused before signing', async () => {
  for (const mutate of [
    (m) => m.replace('pub_app_0123456789abcdef', 'pub_app_ffffffffffffffff'),
    (m) => m.replace('com.example.shop', 'com.evil.app'),
    (m) => m.replace(/^onussync\.mobile\.installation\.v1/, 'onussync.mobile.authentication.v1'),
  ]) {
    const backend = createFakeBackend();
    const real = backend.fetch;
    const harness = createHarness({
      backend: {
        ...backend,
        fetch: async (url, init) => {
          const response = await real(url, init);
          if (!String(url).endsWith('/installations/challenges')) return response;
          const body = await response.json();
          body.signing.message = mutate(body.signing.message);
          return new Response(JSON.stringify(body), { status: 201 });
        },
      },
    });
    await rejectsWithCode(harness.client.initialize(), 'SIGNING_REFUSED');
    assert.equal(harness.security.calls.sign.length, 0);
  }
});

test('a package mismatch reported by the server is surfaced and not retried', async () => {
  const { client, security, backend } = createHarness();
  security.control.packageName = 'com.attacker.clone';
  await rejectsWithCode(client.initialize(), 'PACKAGE_MISMATCH');
  assert.equal(backend.requestsTo('POST /installations/challenges').length, 1);
});

test('an invalid server response (bad challenge format) is rejected, not trusted', async () => {
  const { client, backend } = createHarness();
  backend.respondWith(/POST \/installations\/challenges/, () => new Response(JSON.stringify({ challengeId: 'nope', challenge: 'x', signing: { message: 'm' }, integrity: { required: false } }), { status: 201 }));
  await rejectsWithCode(client.initialize(), 'INVALID_RESPONSE');
});
