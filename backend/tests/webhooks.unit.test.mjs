import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../dist/modules/webhooks/webhooks.crypto.js';
import {
  DestinationError,
  isAllowedAddress,
  parseWebhookUrl,
  resolvePinnedAddress,
} from '../dist/modules/webhooks/webhooks.transport.js';
import { buildWebhookEnvelope } from '../dist/modules/webhooks/webhooks.contract.js';
import { classifyHttpStatus, computeBackoffSeconds } from '../dist/modules/webhooks/webhooks.worker.js';
import {
  validateCreateEndpointInput,
  validateListDeliveriesQuery,
  validateRotateSecretInput,
  validateUpdateEndpointInput,
} from '../dist/modules/webhooks/webhooks.validation.js';

const strict = { allowLoopback: false };
const dev = { allowLoopback: true };

test('signature verifies, binds id/timestamp/body, and rejects stale or tampered deliveries', () => {
  const secret = generateWebhookSecret();
  assert.match(secret, /^whsec_[A-Za-z0-9+/]+=*$/);
  const id = randomUUID();
  const ts = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ hello: 'world' });
  const header = signWebhookPayload([secret], id, ts, body);
  assert.match(header, /^v1,[A-Za-z0-9+/]+=*$/);

  const base = { secrets: [secret], deliveryId: id, timestamp: String(ts), signatureHeader: header, body };
  assert.deepEqual(verifyWebhookSignature(base), { valid: true });
  assert.equal(verifyWebhookSignature({ ...base, body: `${body} ` }).reason, 'signature_mismatch');
  assert.equal(verifyWebhookSignature({ ...base, deliveryId: randomUUID() }).reason, 'signature_mismatch');
  assert.equal(verifyWebhookSignature({ ...base, secrets: [generateWebhookSecret()] }).reason, 'signature_mismatch');
  assert.equal(
    verifyWebhookSignature({ ...base, nowSeconds: ts + 301 }).reason,
    'timestamp_out_of_tolerance',
  );
  assert.equal(verifyWebhookSignature({ ...base, timestamp: 'abc' }).reason, 'missing_headers');
  assert.equal(verifyWebhookSignature({ ...base, signatureHeader: undefined }).reason, 'missing_headers');
  assert.throws(() => signWebhookPayload([], id, ts, body));
});

test('rotation header carries one signature per valid secret; receivers holding either verify', () => {
  const oldSecret = generateWebhookSecret();
  const newSecret = generateWebhookSecret();
  const id = randomUUID();
  const ts = Math.floor(Date.now() / 1000);
  const header = signWebhookPayload([newSecret, oldSecret], id, ts, '{}');
  assert.equal(header.split(' ').length, 2);
  for (const secret of [oldSecret, newSecret]) {
    assert.equal(
      verifyWebhookSignature({ secrets: [secret], deliveryId: id, timestamp: String(ts), signatureHeader: header, body: '{}' }).valid,
      true,
    );
  }
});

test('AES-256-GCM secret encryption is bound to tenant, endpoint, and secret id', () => {
  const key = randomBytes(32);
  const ref = { businessId: randomUUID(), endpointId: randomUUID(), secretId: randomUUID() };
  const secret = generateWebhookSecret();
  const encrypted = encryptWebhookSecret(key, ref, secret);
  assert.equal(encrypted.iv.length, 12);
  assert.equal(encrypted.authTag.length, 16);
  assert.ok(!encrypted.ciphertext.toString('utf8').includes(secret.slice(6, 20)));
  assert.equal(decryptWebhookSecret(key, ref, encrypted), secret);
  assert.throws(() => decryptWebhookSecret(key, { ...ref, businessId: randomUUID() }, encrypted));
  assert.throws(() => decryptWebhookSecret(key, { ...ref, endpointId: randomUUID() }, encrypted));
  assert.throws(() => decryptWebhookSecret(randomBytes(32), ref, encrypted));
  const tampered = Buffer.from(encrypted.ciphertext);
  tampered[0] ^= 1;
  assert.throws(() => decryptWebhookSecret(key, ref, { ...encrypted, ciphertext: tampered }));
});

test('SSRF address policy blocks private, loopback, link-local, metadata, and mapped ranges', () => {
  for (const address of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::1', 'not-an-ip',
  ]) {
    assert.equal(isAllowedAddress(address, strict), false, address);
  }
  for (const address of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isAllowedAddress(address, strict), true, address);
  }
  assert.equal(isAllowedAddress('127.0.0.1', dev), true);
  assert.equal(isAllowedAddress('::1', dev), true);
  assert.equal(isAllowedAddress('10.0.0.1', dev), false, 'dev mode only relaxes loopback');
});

test('URL policy requires https, rejects credentials/fragments/blocked literals, allows http only for loopback dev', () => {
  const code = (fn) => {
    try {
      fn();
      return 'ok';
    } catch (error) {
      assert.ok(error instanceof DestinationError);
      return error.code;
    }
  };
  assert.equal(code(() => parseWebhookUrl('https://hooks.example.com/x', strict)), 'ok');
  assert.equal(code(() => parseWebhookUrl('http://hooks.example.com/x', strict)), 'invalid_destination');
  assert.equal(code(() => parseWebhookUrl('ftp://hooks.example.com/x', strict)), 'invalid_destination');
  assert.equal(code(() => parseWebhookUrl('https://u:p@hooks.example.com/x', strict)), 'invalid_destination');
  assert.equal(code(() => parseWebhookUrl('https://hooks.example.com/x#frag', strict)), 'invalid_destination');
  assert.equal(code(() => parseWebhookUrl(' https://hooks.example.com/x', strict)), 'invalid_destination');
  assert.equal(code(() => parseWebhookUrl('https://169.254.169.254/latest', strict)), 'blocked_destination');
  assert.equal(code(() => parseWebhookUrl('https://[::1]/x', strict)), 'blocked_destination');
  assert.equal(code(() => parseWebhookUrl('https://0x7f000001/x', strict)), 'blocked_destination');
  assert.equal(code(() => parseWebhookUrl('https://localhost/x', strict)), 'blocked_destination');
  assert.equal(code(() => parseWebhookUrl('https://app.localhost/x', strict)), 'blocked_destination');
  assert.equal(code(() => parseWebhookUrl('http://127.0.0.1:9000/x', dev)), 'ok');
});

test('DNS pinning rejects hostnames resolving to blocked addresses and http to non-loopback', async () => {
  await assert.rejects(resolvePinnedAddress(new URL('https://localhost/x'), strict), { code: 'blocked_destination' });
  await assert.rejects(resolvePinnedAddress(new URL('https://10.0.0.1/x'), dev), { code: 'blocked_destination' });
  assert.deepEqual(await resolvePinnedAddress(new URL('http://127.0.0.1:1/x'), dev), { address: '127.0.0.1', family: 4 });
  await assert.rejects(resolvePinnedAddress(new URL('https://does-not-exist.invalid/x'), strict), { code: 'dns_error' });
});

test('status classification and bounded jittered exponential backoff honour Retry-After', () => {
  assert.equal(classifyHttpStatus(204).outcome, 'succeeded');
  assert.deepEqual(classifyHttpStatus(302), { outcome: 'permanent_failure', errorCode: 'redirect_not_followed' });
  for (const status of [408, 425, 429, 500, 503]) assert.equal(classifyHttpStatus(status).outcome, 'retryable_failure');
  for (const status of [400, 401, 404, 410, 422]) assert.equal(classifyHttpStatus(status).outcome, 'permanent_failure');

  // Defaults: base 30s, max 3600s, +/-20% jitter.
  assert.equal(computeBackoffSeconds(1, null, () => 0.5), 30);
  assert.equal(computeBackoffSeconds(3, null, () => 0.5), 120);
  assert.equal(computeBackoffSeconds(1, null, () => 0), 24);
  assert.equal(computeBackoffSeconds(1, null, () => 1), 36);
  assert.equal(computeBackoffSeconds(20, null, () => 1), 3600);
  assert.equal(computeBackoffSeconds(1, 600, () => 0.5), 600);
  assert.equal(computeBackoffSeconds(1, 999_999, () => 0.5), 3600);
});

test('thin envelope carries only identifiers and contract metadata', () => {
  const envelope = buildWebhookEnvelope({
    id: 'evt', eventType: 'lead.created', businessId: 'biz', occurredAt: new Date(0), payload: { leadId: 'l1' },
  });
  assert.deepEqual(envelope, {
    id: 'evt', type: 'lead.created', contractVersion: 'v1', businessId: 'biz',
    occurredAt: '1970-01-01T00:00:00.000Z', data: { leadId: 'l1' },
  });
});

test('endpoint and delivery input validation rejects unsafe or malformed input', () => {
  const ok = validateCreateEndpointInput({ name: ' CRM ', url: 'https://hooks.example.com/in', eventTypes: ['lead.created', 'lead.created'] });
  assert.deepEqual(ok, { name: 'CRM', url: 'https://hooks.example.com/in', eventTypes: ['lead.created'] });
  const status = (fn) => {
    try {
      fn();
      return 'ok';
    } catch (error) {
      return error.code;
    }
  };
  assert.equal(status(() => validateCreateEndpointInput({ name: 'x', url: 'https://10.0.0.1/', eventTypes: ['lead.created'] })), 'WEBHOOK_DESTINATION_BLOCKED');
  assert.equal(status(() => validateCreateEndpointInput({ name: 'x', url: 'http://hooks.example.com/', eventTypes: ['lead.created'] })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateCreateEndpointInput({ name: 'x', url: 'https://hooks.example.com/', eventTypes: ['order.paid'] })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateCreateEndpointInput({ name: 'x', url: 'https://hooks.example.com/', eventTypes: [] })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateCreateEndpointInput({ name: 'x', url: 'https://hooks.example.com/', eventTypes: ['lead.created'], secret: 'x' })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateCreateEndpointInput([])), 'VALIDATION_ERROR');
  assert.equal(status(() => validateUpdateEndpointInput({})), 'VALIDATION_ERROR');
  assert.equal(status(() => validateUpdateEndpointInput({ status: 'paused' })), 'VALIDATION_ERROR');
  assert.deepEqual(validateUpdateEndpointInput({ status: 'disabled' }), { status: 'disabled' });
  assert.deepEqual(validateRotateSecretInput(undefined), { graceSeconds: 86_400 });
  assert.deepEqual(validateRotateSecretInput({ graceSeconds: 0 }), { graceSeconds: 0 });
  assert.equal(status(() => validateRotateSecretInput({ graceSeconds: -1 })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateRotateSecretInput({ graceSeconds: 1.5 })), 'VALIDATION_ERROR');
  assert.deepEqual(validateListDeliveriesQuery({}), { limit: 25, offset: 0 });
  assert.equal(status(() => validateListDeliveriesQuery({ limit: '1000' })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateListDeliveriesQuery({ status: 'done' })), 'VALIDATION_ERROR');
  assert.equal(status(() => validateListDeliveriesQuery({ endpointId: 'nope' })), 'VALIDATION_ERROR');
});
