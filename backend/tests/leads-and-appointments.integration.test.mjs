import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const sep = pair.indexOf('=');
    if (sep > 0) cookies[pair.slice(0, sep)] = pair.slice(sep + 1);
  }
  return cookies;
}

test('live lead capture with consent, fixed appointment slots, pending booking requests, idempotency, and tenant isolation', {
  skip: !databaseUrl,
  timeout: 45_000,
}, async (t) => {
  const schema = `onussync_lead_test_${randomUUID().replaceAll('-', '')}`;
  const observer = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 2000,
    query_timeout: 5000,
    statement_timeout: 5000,
  });
  let closeDatabasePool;
  let schemaCreated = false;

  t.after(async () => {
    try {
      if (closeDatabasePool) await closeDatabasePool();
      if (schemaCreated) await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await observer.end();
    }
  });

  await observer.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;

  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema},public`);
  process.env.DATABASE_URL = scopedUrl.toString();
  process.env.NODE_ENV = 'test';
  process.env.AI_INTERNAL_AUTH_SECRET = 'test-internal-auth-secret-at-least-32-chars';

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { signInternalServiceToken } = await import('../dist/integrations/ai/ai-auth.js');
  const { closeDatabasePool: closePool, postgresPool } = await import('../dist/integrations/database/postgres.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');

  closeDatabasePool = closePool;
  await runMigrations();

  const passwordHash = await hashPassword('StrongPass123!');
  const userA = (
    await postgresPool.query(
      `INSERT INTO users (email, display_name) VALUES ('owner-a@test.local', 'Owner A') RETURNING id`,
    )
  ).rows[0].id;
  await postgresPool.query(
    `INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`,
    [userA, passwordHash],
  );
  const bizA = (
    await postgresPool.query(`INSERT INTO businesses (name) VALUES ('Biz A') RETURNING id`)
  ).rows[0].id;
  const bizB = (
    await postgresPool.query(`INSERT INTO businesses (name) VALUES ('Biz B') RETURNING id`)
  ).rows[0].id;
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [bizA, userA],
  );

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner-a@test.local', password: 'StrongPass123!' }),
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  const cookies = extractCookies(loginRes);
  const cookieHeader = `onussync_session=${cookies.onussync_session}; onussync_csrf=${cookies.onussync_csrf}`;
  const csrfToken = loginJson.session.csrfToken;

  // 1. Lead capture with consent + idempotency replay & conflict
  const leadPayload = {
    contactName: 'Priya Nair',
    contactEmail: 'priya@example.com',
    consentGranted: true,
    consentText: 'I consent to follow-up regarding room availability.',
    source: 'staff',
  };
  const leadCreate = await fetch(`${baseUrl}/businesses/${bizA}/leads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'lead-idem-1',
    },
    body: JSON.stringify(leadPayload),
  });
  assert.equal(leadCreate.status, 201);
  const leadBody = await leadCreate.json();
  assert.equal(leadBody.replayed, false);
  assert.equal(leadBody.lead.status, 'new');
  const leadId = leadBody.lead.id;

  const leadReplay = await fetch(`${baseUrl}/businesses/${bizA}/leads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'lead-idem-1',
    },
    body: JSON.stringify(leadPayload),
  });
  assert.equal(leadReplay.status, 200);
  const leadReplayBody = await leadReplay.json();
  assert.equal(leadReplayBody.replayed, true);
  assert.equal(leadReplayBody.lead.id, leadId);

  const leadConflict = await fetch(`${baseUrl}/businesses/${bizA}/leads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'lead-idem-1',
    },
    body: JSON.stringify({ ...leadPayload, contactName: 'Different Name' }),
  });
  assert.equal(leadConflict.status, 409);

  // 2. Resource + fixed slot + overlap rejection
  const resCreate = await fetch(`${baseUrl}/businesses/${bizA}/appointments/resources`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ name: 'Concierge Desk', serviceType: 'Tour' }),
  });
  assert.equal(resCreate.status, 201);
  const resourceId = (await resCreate.json()).resource.id;

  const futureStart = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 30 * 60 * 1000);
  const slotCreate = await fetch(`${baseUrl}/businesses/${bizA}/appointments/slots`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      resourceId,
      startsAt: futureStart.toISOString(),
      endsAt: futureEnd.toISOString(),
      capacity: 1,
    }),
  });
  assert.equal(slotCreate.status, 201);
  const slotId = (await slotCreate.json()).slot.id;

  const slotOverlap = await fetch(`${baseUrl}/businesses/${bizA}/appointments/slots`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      resourceId,
      startsAt: new Date(futureStart.getTime() + 10 * 60 * 1000).toISOString(),
      endsAt: new Date(futureEnd.getTime() + 10 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(slotOverlap.status, 409);

  // 3. Pending booking request (never confirmed without Phase 08 approval) + idempotency + cancel
  const bookingPayload = {
    slotId,
    leadId,
    customerName: 'Priya Nair',
    customerEmail: 'priya@example.com',
    consentGranted: true,
    notes: 'Prefers morning tour',
  };
  const bookingCreate = await fetch(`${baseUrl}/businesses/${bizA}/appointments/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'booking-idem-1',
    },
    body: JSON.stringify(bookingPayload),
  });
  assert.equal(bookingCreate.status, 201);
  const bookingBody = await bookingCreate.json();
  assert.equal(bookingBody.bookingRequest.status, 'pending_approval');
  const bookingId = bookingBody.bookingRequest.id;

  const bookingReplay = await fetch(`${baseUrl}/businesses/${bizA}/appointments/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': 'booking-idem-1',
    },
    body: JSON.stringify(bookingPayload),
  });
  assert.equal(bookingReplay.status, 200);
  assert.equal((await bookingReplay.json()).replayed, true);

  // Cross-tenant access rejected
  const foreignRes = await fetch(`${baseUrl}/businesses/${bizB}/leads`, {
    headers: { Cookie: cookieHeader },
  });
  assert.equal(foreignRes.status, 403);

  // Cancel pending booking
  const cancelRes = await fetch(
    `${baseUrl}/businesses/${bizA}/appointments/bookings/${bookingId}/cancel`,
    {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
    },
  );
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).bookingRequest.status, 'cancelled');

  // 4. Internal read-only availability endpoint (Step 07.03)
  const workerToken = signInternalServiceToken({
    secret: process.env.AI_INTERNAL_AUTH_SECRET,
    issuer: 'onussync-ai-backend',
    audience: 'onussync-backend',
    subject: 'service:ai-worker',
    ttlSeconds: 60,
    scope: 'appointments:read',
  });
  const availRes = await fetch(`${baseUrl}/internal/appointments/availability`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${workerToken}`,
    },
    body: JSON.stringify({ businessId: bizA, limit: 5 }),
  });
  assert.equal(availRes.status, 200);
  const availJson = await availRes.json();
  assert.equal(availJson.slots.length, 1);
  assert.equal(availJson.slots[0].slotId, slotId);

  // Foreign business cannot query bizA's resourceId
  const foreignResLookup = await fetch(`${baseUrl}/internal/appointments/availability`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${workerToken}`,
    },
    body: JSON.stringify({ businessId: bizB, resourceId }),
  });
  assert.equal(foreignResLookup.status, 404);

  // Wrong scope rejected
  const wrongScopeToken = signInternalServiceToken({
    secret: process.env.AI_INTERNAL_AUTH_SECRET,
    issuer: 'onussync-ai-backend',
    audience: 'onussync-backend',
    subject: 'service:ai-worker',
    ttlSeconds: 60,
    scope: 'ingestion:worker',
  });
  const unauthAvail = await fetch(`${baseUrl}/internal/appointments/availability`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${wrongScopeToken}`,
    },
    body: JSON.stringify({ businessId: bizA }),
  });
  assert.equal(unauthAvail.status, 403);
});

