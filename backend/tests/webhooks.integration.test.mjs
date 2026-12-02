import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

async function call(method, url, headers, body) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, text };
}

test('live Step 09.04 webhooks: outbox, signing, retries, SSRF, leases, rotation, redelivery, tenant isolation', {
  skip: !databaseUrl,
  timeout: 90_000,
}, async (t) => {
  // ---- Local mock receiver: verifies signatures and deduplicates on webhook-id. ----
  const received = [];
  const seenIds = new Set();
  const responders = [];
  let receiverSecrets = [];
  let verifyWebhookSignature;
  const receiver = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const id = req.headers['webhook-id'];
      const record = {
        path: req.url,
        id,
        timestamp: req.headers['webhook-timestamp'],
        signature: req.headers['webhook-signature'],
        eventType: req.headers['webhook-event-type'],
        contractVersion: req.headers['webhook-contract-version'],
        body,
        duplicate: seenIds.has(id),
        verification: verifyWebhookSignature({
          secrets: receiverSecrets,
          deliveryId: id,
          timestamp: req.headers['webhook-timestamp'],
          signatureHeader: req.headers['webhook-signature'],
          body,
        }),
      };
      received.push(record);
      const respond = responders.shift();
      if (respond) {
        respond(res, record);
        return;
      }
      if (record.verification.valid) seenIds.add(id);
      res.writeHead(record.verification.valid ? 204 : 401);
      res.end();
    });
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => new Promise((resolve) => {
    receiver.closeAllConnections();
    receiver.close(() => resolve());
  }));
  const receiverUrl = `http://127.0.0.1:${receiver.address().port}`;

  // ---- Isolated schema + environment (must be set before importing dist modules). ----
  const schema = `onussync_webhook_test_${randomUUID().replaceAll('-', '')}`;
  const observer = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  await observer.query(`CREATE SCHEMA "${schema}"`);
  let closeDatabasePool;
  t.after(async () => {
    try {
      if (closeDatabasePool) await closeDatabasePool();
      await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await observer.end();
    }
  });
  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema},public`);
  Object.assign(process.env, {
    DATABASE_URL: scopedUrl.toString(),
    NODE_ENV: 'test',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-chars',
    AUTH_SESSION_SECRET: 'test-session-secret-32-chars-minimum',
    WEBHOOK_SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    WEBHOOK_ALLOW_LOOPBACK_TARGETS: 'true',
    WEBHOOK_MAX_ATTEMPTS: '3',
    WEBHOOK_RETRY_BASE_SECONDS: '30',
    WEBHOOK_RETRY_MAX_SECONDS: '60',
    WEBHOOK_DELIVERY_TIMEOUT_MS: '800',
    WEBHOOK_LEASE_SECONDS: '10',
    WEBHOOK_WORKER_POLL_INTERVAL_MS: '250',
  });

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const pg = await import('../dist/integrations/database/postgres.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  ({ verifyWebhookSignature } = await import('../dist/modules/webhooks/webhooks.crypto.js'));
  const { enqueueWebhookEvent } = await import('../dist/modules/webhooks/webhooks.outbox.js');
  const repo = await import('../dist/modules/webhooks/webhooks.repository.js');
  const worker = await import('../dist/modules/webhooks/webhooks.worker.js');
  closeDatabasePool = pg.closeDatabasePool;
  const db = pg.postgresPool;
  await runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  const [bizA, bizB] = [randomUUID(), randomUUID()];
  await db.query(`INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta')`, [bizA, bizB]);
  const pwHash = await hashPassword('StrongPassword123!');
  for (const [email, biz, role] of [
    ['owner-a@test.local', bizA, 'owner'],
    ['op-a@test.local', bizA, 'operator'],
    ['owner-b@test.local', bizB, 'owner'],
  ]) {
    const id = (await db.query(`INSERT INTO users (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).rows[0].id;
    await db.query(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`, [id, pwHash]);
    await db.query(`INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, $3)`, [biz, id, role]);
  }
  async function login(email) {
    const res = await fetch(`${api}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'StrongPassword123!' }),
    });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1];
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': decodeURIComponent(csrf) };
  }
  const owner = await login('owner-a@test.local');
  const operator = await login('op-a@test.local');
  const ownerB = await login('owner-b@test.local');
  const hooks = `${api}/businesses/${bizA}/webhooks`;

  let leadCounter = 0;
  async function createLead() {
    leadCounter += 1;
    const res = await call('POST', `${api}/businesses/${bizA}/leads`, owner, {
      contactName: `Lead ${leadCounter}`,
      contactEmail: `pii-${leadCounter}@example.com`,
      consentGranted: true,
      consentText: 'I consent to follow-up.',
      source: 'staff',
    });
    assert.equal(res.status, 201, res.text);
    return res.json.lead.id;
  }
  async function deliveryFor(aggregateId) {
    const row = (await db.query(
      `SELECT d.* FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.event_id
       WHERE e.aggregate_id = $1`,
      [aggregateId],
    )).rows;
    assert.equal(row.length, 1, 'exactly one delivery per fact and endpoint');
    return row[0];
  }
  // Skip backoff waits instead of sleeping for real retry intervals.
  const makeDue = () => db.query(`UPDATE webhook_deliveries SET next_attempt_at = CURRENT_TIMESTAMP WHERE status = 'queued'`);
  const runBatch = () => worker.runWebhookDeliveryBatch({ workerId: 'test-worker' });

  // 1. Contract, RBAC, and SSRF checks at registration.
  assert.equal((await call('GET', `${hooks}/contract`, operator)).json.contract.contractVersion, 'v1');
  const endpointBody = { name: 'CRM sink', url: `${receiverUrl}/hooks`, eventTypes: ['lead.created', 'booking.confirmed'] };
  assert.equal((await call('POST', `${hooks}/endpoints`, operator, endpointBody)).status, 403);
  assert.equal((await call('GET', `${hooks}/endpoints`, operator)).status, 403);
  for (const url of ['https://169.254.169.254/latest/meta-data', 'https://10.0.0.5/x', 'http://192.168.1.10/x']) {
    const blocked = await call('POST', `${hooks}/endpoints`, owner, { ...endpointBody, url });
    assert.equal(blocked.status, 400, url);
    assert.equal(blocked.json.error.code, 'WEBHOOK_DESTINATION_BLOCKED', url);
  }
  assert.equal((await call('POST', `${hooks}/endpoints`, owner, { ...endpointBody, url: 'https://u:p@example.com/x' })).status, 400);

  // A disabled endpoint must never receive deliveries (checked in step 4).
  const probe = await call('POST', `${hooks}/endpoints`, owner, { ...endpointBody, name: 'Disabled probe' });
  assert.equal(probe.status, 201);
  assert.equal((await call('PATCH', `${hooks}/endpoints/${probe.json.endpoint.id}`, owner, { status: 'disabled' })).status, 200);

  // Active endpoint; the plaintext secret is returned exactly once.
  const created = await call('POST', `${hooks}/endpoints`, owner, endpointBody);
  assert.equal(created.status, 201);
  const endpointId = created.json.endpoint.id;
  let secret = created.json.signingSecret;
  receiverSecrets = [secret];
  assert.match(secret, /^whsec_/);
  const fetched = await call('GET', `${hooks}/endpoints/${endpointId}`, owner);
  assert.equal(fetched.status, 200);
  assert.ok(!fetched.text.includes(secret) && !fetched.text.includes('signingSecret'));
  assert.equal(fetched.json.endpoint.secrets.length, 1);
  const leaked = await db.query(
    `SELECT count(*)::int AS n FROM webhook_endpoint_secrets WHERE position($1::bytea IN secret_ciphertext) > 0`,
    [Buffer.from(secret.slice(6, 30))],
  );
  assert.equal(leaked.rows[0].n, 0, 'secret is stored encrypted');

  // 2. Tenant isolation.
  assert.equal((await call('GET', `${hooks}/endpoints`, ownerB)).status, 403);
  assert.equal((await call('GET', `${api}/businesses/${bizB}/webhooks/endpoints/${endpointId}`, ownerB)).status, 404);

  // 3. Transactional outbox: a rolled-back producer leaves no event or delivery.
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const rolledBackId = randomUUID();
    const inserted = await enqueueWebhookEvent(client, {
      businessId: bizA,
      eventType: 'lead.created',
      aggregateId: rolledBackId,
      payload: { leadId: rolledBackId, locationId: null, conversationId: null, source: 'staff', status: 'new' },
    });
    assert.equal(inserted, 1);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  assert.equal((await db.query('SELECT count(*)::int AS n FROM webhook_events')).rows[0].n, 0);

  // 4. Lead -> event committed with the lead; idempotent replay adds no event.
  const leadReplayHeaders = { ...owner, 'idempotency-key': 'lead-webhook-1' };
  const leadBody = { contactName: 'Priya', contactEmail: 'priya@example.com', consentGranted: true, consentText: 'Yes.', source: 'staff' };
  const firstLead = await call('POST', `${api}/businesses/${bizA}/leads`, leadReplayHeaders, leadBody);
  const replayLead = await call('POST', `${api}/businesses/${bizA}/leads`, leadReplayHeaders, leadBody);
  assert.equal(firstLead.status, 201);
  assert.equal(replayLead.json.replayed, true);
  const leadId = firstLead.json.lead.id;
  assert.equal((await db.query('SELECT count(*)::int AS n FROM webhook_events')).rows[0].n, 1);
  const queued = await deliveryFor(leadId);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.endpoint_id, endpointId, 'disabled endpoints receive no deliveries');

  // 5. Retryable 500 -> backoff -> success with the same delivery ID and fresh signature.
  responders.push((res) => { res.writeHead(500); res.end(); });
  assert.deepEqual(await runBatch(), { recovered: 0, claimed: 1, succeeded: 0, retried: 1, failed: 0, leaseLost: 0 });
  let state = await deliveryFor(leadId);
  assert.equal(state.status, 'queued');
  assert.equal(state.attempt_count, 1);
  assert.equal(state.last_http_status, 500);
  assert.ok(state.next_attempt_at > new Date(Date.now() + 20_000), 'backoff schedules the retry later');
  assert.equal((await runBatch()).claimed, 0, 'not retried before next_attempt_at');
  await delay(1100); // distinct signature timestamp
  await makeDue();
  assert.equal((await runBatch()).succeeded, 1);
  state = await deliveryFor(leadId);
  assert.equal(state.status, 'succeeded');
  assert.ok(state.succeeded_at);
  const [r1, r2] = received;
  assert.equal(r1.id, state.id);
  assert.equal(r2.id, state.id, 'stable webhook-id across retries');
  assert.notEqual(r1.timestamp, r2.timestamp, 'fresh timestamp per attempt');
  assert.ok(r1.verification.valid && r2.verification.valid);
  assert.equal(r2.eventType, 'lead.created');
  assert.equal(r2.contractVersion, 'v1');
  const envelope = JSON.parse(r2.body);
  assert.equal(envelope.type, 'lead.created');
  assert.equal(envelope.data.leadId, leadId);
  assert.ok(!r2.body.includes('priya@example.com') && !r2.body.includes('Priya'), 'thin payload without PII');
  const tamper = verifyWebhookSignature({
    secrets: [secret], deliveryId: r2.id, timestamp: r2.timestamp, signatureHeader: r2.signature,
    body: r2.body.replace(leadId, randomUUID()),
  });
  assert.equal(tamper.valid, false);
  const replayedLater = verifyWebhookSignature({
    secrets: [secret], deliveryId: r2.id, timestamp: r2.timestamp, signatureHeader: r2.signature,
    body: r2.body, nowSeconds: Number(r2.timestamp) + 600,
  });
  assert.equal(replayedLater.reason, 'timestamp_out_of_tolerance', 'captured request cannot be replayed later');

  const detail = await call('GET', `${hooks}/deliveries/${state.id}`, operator);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.json.attempts.map((a) => [a.attemptNumber, a.outcome, a.httpStatus, a.trigger]), [
    [1, 'retryable_failure', 500, 'automatic'],
    [2, 'succeeded', 204, 'automatic'],
  ]);

  // 6. Manual redelivery: same ID (receiver detects duplicate), manual trigger, owner-only.
  assert.equal((await call('POST', `${hooks}/deliveries/${state.id}/redeliver`, operator)).status, 403);
  assert.equal((await call('POST', `${hooks}/deliveries/${state.id}/redeliver`, owner)).status, 202);
  assert.equal((await call('POST', `${hooks}/deliveries/${state.id}/redeliver`, owner)).json.error.code, 'WEBHOOK_DELIVERY_IN_PROGRESS');
  assert.equal((await runBatch()).succeeded, 1);
  const manual = received.at(-1);
  assert.equal(manual.id, state.id);
  assert.equal(manual.duplicate, true, 'receiver deduplicates the redelivered webhook-id');
  const afterManual = await call('GET', `${hooks}/deliveries/${state.id}`, owner);
  assert.equal(afterManual.json.delivery.manualRedeliveryCount, 1);
  assert.equal(afterManual.json.attempts.at(-1).trigger, 'manual');
  assert.equal((await call('GET', `${api}/businesses/${bizB}/webhooks/deliveries/${state.id}`, ownerB)).status, 404);

  // 7. Permanent 4xx failure is not retried.
  const lead2 = await createLead();
  responders.push((res) => { res.writeHead(400); res.end(); });
  assert.equal((await runBatch()).failed, 1);
  state = await deliveryFor(lead2);
  assert.deepEqual([state.status, state.attempt_count, state.last_http_status], ['failed', 1, 400]);
  assert.ok(state.failed_at);
  const failedList = await call('GET', `${hooks}/deliveries?status=failed`, operator);
  assert.ok(failedList.json.deliveries.some((d) => d.id === state.id));

  // 8. Retry budget exhaustion (503 x WEBHOOK_MAX_ATTEMPTS=3) ends in failed.
  const lead3 = await createLead();
  for (let i = 0; i < 3; i += 1) {
    responders.push((res) => { res.writeHead(503, { 'retry-after': '5' }); res.end(); });
    await makeDue();
    await runBatch();
  }
  state = await deliveryFor(lead3);
  assert.deepEqual([state.status, state.attempt_count, state.last_error_code], ['failed', 3, 'http_error']);
  await makeDue();
  assert.equal((await runBatch()).claimed, 0);

  // 9. Redirects are never followed.
  const lead4 = await createLead();
  const beforeRedirect = received.length;
  responders.push((res) => { res.writeHead(302, { location: `${receiverUrl}/redirected` }); res.end(); });
  await runBatch();
  state = await deliveryFor(lead4);
  assert.deepEqual([state.status, state.last_error_code], ['failed', 'redirect_not_followed']);
  assert.equal(received.length, beforeRedirect + 1);
  assert.ok(!received.some((r) => r.path === '/redirected'));

  // 10. Timeout is retryable; a later attempt succeeds.
  const lead5 = await createLead();
  responders.push((res) => { setTimeout(() => { res.writeHead(200); res.end(); }, 1500); });
  assert.equal((await runBatch()).retried, 1);
  state = await deliveryFor(lead5);
  assert.deepEqual([state.status, state.last_error_code], ['queued', 'timeout']);
  await makeDue();
  assert.equal((await runBatch()).succeeded, 1);

  // 11. Leases: SKIP LOCKED prevents double-claims; expired leases are recovered and the
  // stale worker's completion is fenced out by the lease token.
  const [lead6, lead7] = [await createLead(), await createLead()];
  const [claimA, claimB] = await Promise.all([repo.claimDeliveries('w-a', 10), repo.claimDeliveries('w-b', 10)]);
  const claimedIds = [...claimA, ...claimB].map((c) => c.id);
  assert.equal(claimedIds.length, 2);
  assert.equal(new Set(claimedIds).size, 2, 'no delivery claimed twice');
  await db.query(`UPDATE webhook_deliveries SET lease_expires_at = CURRENT_TIMESTAMP - interval '1 second' WHERE status = 'leased'`);
  assert.equal(await repo.recoverExpiredLeases(), 2);
  const stale = [...claimA, ...claimB][0];
  const staleResult = await repo.completeAttempt(stale, {
    outcome: 'succeeded', httpStatus: 200, errorCode: null, durationMs: 1, signatureTimestamp: null, nextAttemptDelaySeconds: null,
  });
  assert.equal(staleResult.applied, false, 'stale lease holder cannot overwrite state');
  const expiredAttempts = await db.query(`SELECT outcome FROM webhook_delivery_attempts WHERE delivery_id = ANY($1::uuid[])`, [claimedIds]);
  assert.deepEqual(expiredAttempts.rows.map((r) => r.outcome), ['lease_expired', 'lease_expired']);
  assert.equal((await runBatch()).succeeded, 2);
  assert.equal((await deliveryFor(lead6)).status, 'succeeded');
  assert.equal((await deliveryFor(lead7)).status, 'succeeded');

  // 12. Secret rotation with grace: both secrets sign; grace 0 revokes immediately.
  const oldSecret = secret;
  const rotated = await call('POST', `${hooks}/endpoints/${endpointId}/rotate-secret`, owner, { graceSeconds: 3600 });
  assert.equal(rotated.status, 200);
  secret = rotated.json.signingSecret;
  assert.notEqual(secret, oldSecret);
  assert.deepEqual(rotated.json.endpoint.secrets.map((s) => s.status).sort(), ['active', 'retiring']);
  await createLead();
  receiverSecrets = [oldSecret];
  await runBatch();
  const dual = received.at(-1);
  assert.equal(dual.signature.split(' ').length, 2);
  assert.ok(dual.verification.valid, 'receiver still on old secret verifies during grace');
  assert.ok(verifyWebhookSignature({ secrets: [secret], deliveryId: dual.id, timestamp: dual.timestamp, signatureHeader: dual.signature, body: dual.body }).valid);
  const revoked = await call('POST', `${hooks}/endpoints/${endpointId}/rotate-secret`, owner, { graceSeconds: 0 });
  secret = revoked.json.signingSecret;
  assert.deepEqual(revoked.json.endpoint.secrets.map((s) => s.status), ['active']);
  receiverSecrets = [secret];
  await createLead();
  await runBatch();
  const single = received.at(-1);
  assert.equal(single.signature.split(' ').length, 1);
  assert.ok(single.verification.valid);
  assert.equal(verifyWebhookSignature({ secrets: [oldSecret], deliveryId: single.id, timestamp: single.timestamp, signatureHeader: single.signature, body: single.body }).valid, false);

  // 13. booking.confirmed is emitted inside the approval transaction.
  const resource = await call('POST', `${api}/businesses/${bizA}/appointments/resources`, owner, { name: 'Room', serviceType: 'Consultation' });
  const slot = await call('POST', `${api}/businesses/${bizA}/appointments/slots`, owner, {
    resourceId: resource.json.resource.id, startsAt: '2027-03-01T10:00:00Z', endsAt: '2027-03-01T10:30:00Z', capacity: 1,
  });
  const booking = await call('POST', `${api}/businesses/${bizA}/appointments/bookings`, owner, {
    slotId: slot.json.slot.id, customerName: 'Guest', customerEmail: 'guest@example.com', consentGranted: true,
  });
  assert.equal(booking.status, 201, booking.text);
  const bookingId = booking.json.bookingRequest.id;
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM webhook_events WHERE aggregate_id = $1`, [bookingId])).rows[0].n, 0);
  const approvals = await call('GET', `${api}/businesses/${bizA}/approvals?status=pending`, owner);
  const approval = approvals.json.approvals.find((a) => a.targetResourceId === bookingId);
  assert.equal((await call('POST', `${api}/businesses/${bizA}/approvals/${approval.id}/approve`, owner, {})).status, 200);
  await runBatch();
  const bookingHook = received.at(-1);
  assert.equal(bookingHook.eventType, 'booking.confirmed');
  assert.deepEqual(JSON.parse(bookingHook.body).data, { bookingId, slotId: slot.json.slot.id, approvalId: approval.id });
  assert.ok(!bookingHook.body.includes('guest@example.com'));

  // 14. Disabling cancels queued work, stops new events, and blocks redelivery.
  const lead8 = await createLead();
  await call('PATCH', `${hooks}/endpoints/${endpointId}`, owner, { status: 'disabled' });
  state = await deliveryFor(lead8);
  assert.deepEqual([state.status, state.last_error_code], ['cancelled', 'endpoint_disabled']);
  const lead9 = await createLead();
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM webhook_events WHERE aggregate_id = $1`, [lead9])).rows[0].n, 0);
  assert.equal((await call('POST', `${hooks}/deliveries/${state.id}/redeliver`, owner)).json.error.code, 'WEBHOOK_ENDPOINT_DISABLED');

  // 15. A tampered ciphertext is never used to sign (permanent failure, no request sent).
  await call('PATCH', `${hooks}/endpoints/${endpointId}`, owner, { status: 'active' });
  await db.query(`UPDATE webhook_endpoint_secrets SET secret_auth_tag = decode(repeat('00', 16), 'hex') WHERE status = 'active'`);
  const lead10 = await createLead();
  const beforeTamper = received.length;
  await runBatch();
  state = await deliveryFor(lead10);
  assert.deepEqual([state.status, state.last_error_code], ['failed', 'no_signing_secret']);
  assert.equal(received.length, beforeTamper);
  const healed = await call('POST', `${hooks}/endpoints/${endpointId}/rotate-secret`, owner, { graceSeconds: 0 });
  receiverSecrets = [healed.json.signingSecret];

  // 16. The background worker loop delivers end to end and stops cleanly.
  worker.startWebhookWorker();
  const lead11 = await createLead();
  for (let i = 0; i < 40 && (await deliveryFor(lead11)).status !== 'succeeded'; i += 1) await delay(100);
  await worker.stopWebhookWorker();
  assert.equal((await deliveryFor(lead11)).status, 'succeeded');
  assert.ok(received.at(-1).verification.valid);
  assert.ok(received.every((r) => r.verification.valid), 'every delivered request carried a valid signature');
});
