import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { createHarness, eventNames, rejectsWithCode } from './helpers/harness.mjs';

/** What the host app's own backend does after authenticating the customer. */
const providerFor = (backend, customerId, extra = {}) => async ({ nonce }) => backend.signAssertion({ customerId, nonce, ...extra });

async function ready(options) {
  const harness = createHarness(options);
  await harness.client.initialize();
  return harness;
}

test('anonymous by default; linking a verified customer flips the identified state and fires the callback', async () => {
  const { client, backend, events } = await ready();
  assert.equal(client.getState().identified, false);

  const result = await client.identity.link(providerFor(backend, 'cust-1001'));

  assert.deepEqual(result, { identified: true, mergedWithExistingCustomer: false, movedConversations: 0, alreadyLinked: false });
  assert.equal(client.getState().identified, true);
  assert.ok(eventNames(events).includes('identityChanged'));
});

test('the SDK never sends a customer ID itself: only the opaque signed assertion reaches the server', async () => {
  const { client, backend } = await ready();
  await client.identity.link(providerFor(backend, 'cust-1001'));

  const [link] = backend.requestsTo('POST /identity/link');
  assert.deepEqual(Object.keys(link.body), ['assertion']);
  const [nonceRequest] = backend.requestsTo('POST /identity/nonces');
  assert.deepEqual(nonceRequest.body, {});
});

test('the provider receives the server nonce; its failure is reported without leaking its details', async () => {
  const { client } = await ready();
  let received;
  await rejectsWithCode(
    client.identity.link(async ({ nonce }) => {
      received = nonce;
      throw new Error('customer password was wrong: hunter2');
    }),
    'IDENTITY_PROVIDER_FAILED',
  );
  assert.match(received, /^[A-Za-z0-9_-]{20,}$/);
  assert.equal(client.getState().identified, false);

  const error = await rejectsWithCode(client.identity.link(async () => 12345), 'IDENTITY_PROVIDER_FAILED');
  assert.doesNotMatch(error.message, /hunter2/);
});

test('assertions the server cannot verify are rejected: wrong audience, unknown key, wrong signer, expired', async () => {
  const { client, backend } = await ready();
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

  await rejectsWithCode(client.identity.link(providerFor(backend, 'cust-1', { aud: 'pub_app_someoneelse00000' })), 'IDENTITY_ASSERTION_REJECTED');
  await rejectsWithCode(client.identity.link(providerFor(backend, 'cust-1', { kid: 'unknown-key' })), 'IDENTITY_ASSERTION_REJECTED');
  await rejectsWithCode(client.identity.link(providerFor(backend, 'cust-1', { key: other.privateKey })), 'IDENTITY_ASSERTION_REJECTED');
  await rejectsWithCode(client.identity.link(async ({ nonce }) => {
    const assertion = backend.signAssertion({ customerId: 'cust-1', nonce, lifetimeSeconds: 60 });
    backend.advance(10 * 60_000);
    return assertion;
  }), 'IDENTITY_ASSERTION_REJECTED');
  assert.equal(client.getState().identified, false);
});

test('an assertion bound to one device cannot link another (nonce is per device and single use)', async () => {
  const phone = await ready();
  const tablet = createHarness({ backend: phone.backend });
  await tablet.client.initialize();

  let stolen;
  await phone.client.identity.link(async ({ nonce }) => (stolen = phone.backend.signAssertion({ customerId: 'cust-1', nonce })));

  await rejectsWithCode(tablet.client.identity.link(async () => stolen), 'IDENTITY_NONCE_INVALID');
  assert.equal(tablet.client.getState().identified, false);
});

test('multi-device history: a customer sees the same conversations after linking on a second device', async () => {
  const phone = await ready();
  await phone.client.identity.link(providerFor(phone.backend, 'cust-1001'));
  const { id } = await phone.client.conversations.create();
  await phone.client.conversations.sendMessage(id, 'My order is late');

  const tablet = createHarness({ backend: phone.backend });
  await tablet.client.initialize();
  assert.deepEqual((await tablet.client.conversations.list()).conversations, [], 'anonymous tablet sees nothing');
  await rejectsWithCode(tablet.client.conversations.get(id), 'NOT_FOUND');

  const linked = await tablet.client.identity.link(providerFor(phone.backend, 'cust-1001'));
  assert.equal(linked.alreadyLinked, false);

  const list = await tablet.client.conversations.list();
  assert.deepEqual(list.conversations.map((c) => c.id), [id]);
  const history = await tablet.client.conversations.listMessages(id);
  assert.deepEqual(history.messages.map((m) => m.content), ['My order is late', 'Echo: My order is late']);

  // And the conversation continues seamlessly from the second device.
  await tablet.client.conversations.sendMessage(id, 'Any update?');
  const fromPhone = await phone.client.conversations.listMessages(id);
  assert.equal(fromPhone.messages.length, 4);
});

test('linking merges the anonymous device history into an existing customer and reports how much moved', async () => {
  const phone = await ready();
  await phone.client.identity.link(providerFor(phone.backend, 'cust-7'));

  const tablet = createHarness({ backend: phone.backend });
  await tablet.client.initialize();
  await tablet.client.conversations.create();
  await tablet.client.conversations.create();

  const result = await tablet.client.identity.link(providerFor(phone.backend, 'cust-7'));
  assert.equal(result.mergedWithExistingCustomer, true);
  assert.equal(result.movedConversations, 2);
});

test('relinking the same customer is idempotent; linking a different customer first requires unlinking', async () => {
  const { client, backend } = await ready();
  await client.identity.link(providerFor(backend, 'cust-1'));

  assert.equal((await client.identity.link(providerFor(backend, 'cust-1'))).alreadyLinked, true);
  await rejectsWithCode(client.identity.link(providerFor(backend, 'cust-2')), 'IDENTITY_ALREADY_LINKED');

  assert.deepEqual(await client.identity.unlink(), { unlinked: true });
  assert.equal(client.getState().identified, false);
  await client.identity.link(providerFor(backend, 'cust-2'));
  assert.equal(client.getState().identified, true);
});

test('unlinking gives the device a fresh anonymous identity: the next person never sees the customer\'s history', async () => {
  const { client, backend } = await ready();
  await client.identity.link(providerFor(backend, 'cust-1'));
  const { id } = await client.conversations.create();
  await client.conversations.sendMessage(id, 'private billing question');

  await client.identity.unlink();

  assert.deepEqual((await client.conversations.list()).conversations, []);
  await rejectsWithCode(client.conversations.get(id), 'NOT_FOUND');
  assert.deepEqual(await client.identity.unlink(), { unlinked: false }, 'unlinking an anonymous device is a harmless no-op');
});

test('logout unlinks the customer and revokes the session; the next use is a clean anonymous session', async () => {
  const { client, backend, events } = await ready();
  await client.identity.link(providerFor(backend, 'cust-1'));
  const { id } = await client.conversations.create();

  await client.logout();

  assert.equal(client.getState().identified, false);
  assert.equal(client.getState().hasSession, false);
  assert.ok(events.some((e) => e.name === 'sessionEnded' && e.info.reason === 'logout'));
  assert.ok(events.some((e) => e.name === 'identityChanged' && e.info.identified === false));

  assert.deepEqual((await client.conversations.list()).conversations, []);
  await rejectsWithCode(client.conversations.get(id), 'NOT_FOUND');
  assert.equal(backend.counters.authentications, 2);
});

test('identity operations fail clearly when the session cannot be used', async () => {
  const { client, backend } = await ready();
  backend.tenant.suspended = true;
  await rejectsWithCode(client.identity.link(providerFor(backend, 'cust-1')), 'TENANT_SUSPENDED');
});
