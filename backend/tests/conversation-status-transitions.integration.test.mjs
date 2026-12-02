// Conversation status PATCH transitions (fix for the defect recorded in Step 11.03).
// PATCH may only move active <-> closed and close a handoff; handoff states change only
// through the AI handoff tool, handoff/accept, and handoff/return-to-ai.
// Runs against an isolated schema; skipped unless TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

test('live conversation status transitions: matrix, handoff cleanup, approvals, roles, tenants, and races', { skip: !databaseUrl, timeout: 60_000 }, async (t) => {
  // The AI service is only contacted for checkpoint cleanup; answer every call with success.
  const aiServer = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ deleted: true, threadId: 'mock' }));
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_status_${randomUUID().replaceAll('-', '')}`;
  const { Pool } = await import('pg');
  const setupPool = new Pool({ connectionString: databaseUrl });
  await setupPool.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema}`);
  Object.assign(process.env, {
    DATABASE_URL: scopedUrl.toString(),
    AI_SERVICE_URL: `http://127.0.0.1:${aiServer.address().port}`,
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-32-chars-minimum',
    AUTH_SESSION_SECRET: 'test-session-secret-32-chars-minimum',
    NODE_ENV: 'test',
  });

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  const { hashPassword } = await import('../dist/utils/password.js');
  const { executeToolProposals } = await import('../dist/modules/conversations/tool-proposal-executor.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  // --- Two tenants. ownerA also belongs to B (to probe a conversation under the wrong business);
  // ownerB belongs only to B.
  const [ownerA, op1, op2, ownerB] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [bizA, bizB] = [randomUUID(), randomUUID()];
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'owner-a@test.local'], [op1, 'op1@test.local'], [op2, 'op2@test.local'], [ownerB, 'owner-b@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta')", [bizA, bizB]);
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES
       ($1, $3, 'owner'), ($1, $4, 'operator'), ($1, $5, 'operator'), ($2, $6, 'owner'), ($2, $3, 'owner')`,
    [bizA, bizB, ownerA, op1, op2, ownerB],
  );

  async function login(email) {
    const res = await fetch(`${api}/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'StrongPassword123!' }),
    });
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const csrf = decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]);
    return { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': csrf };
  }
  const asOwnerA = await login('owner-a@test.local');
  const asOp1 = await login('op1@test.local');
  const asOp2 = await login('op2@test.local');
  const asOwnerB = await login('owner-b@test.local');

  async function call(method, path, headers, body) {
    const res = await fetch(`${api}${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
  const conv = (id, business = bizA) => `/businesses/${business}/conversations/${id}`;
  const patch = (id, status, headers = asOp1, business = bizA) => call('PATCH', conv(id, business), headers, { status });

  // --- Published assistant and a slot for booking approvals.
  const assistant = await call('POST', `/businesses/${bizA}/assistants`, asOwnerA, {
    displayName: 'Status Assistant', welcomeMessage: 'Hi', systemInstructions: 'Help', fallbackMessage: 'Fallback',
    allowedTools: ['request_appointment_booking', 'request_human_handoff'],
  });
  assert.equal(assistant.status, 201);
  const assistantId = assistant.json.assistant.id;
  assert.equal((await call('POST', `/businesses/${bizA}/assistants/${assistantId}/versions/${assistant.json.version.id}/publish`, asOwnerA, {})).status, 200);
  const resource = await call('POST', `/businesses/${bizA}/appointments/resources`, asOwnerA, { name: 'Room', serviceType: 'Consultation' });
  const slot = await call('POST', `/businesses/${bizA}/appointments/slots`, asOwnerA, {
    resourceId: resource.json.resource.id, startsAt: '2027-02-01T10:00:00Z', endsAt: '2027-02-01T10:30:00Z', capacity: 3,
  });
  assert.equal(slot.status, 201);

  async function newConversation() {
    const res = await call('POST', `/businesses/${bizA}/conversations`, asOp1, { assistantId });
    assert.equal(res.status, 201);
    return res.json.conversation.id;
  }
  // The real handoff path: the AI tool executor moves the conversation to pending_human.
  async function requestHandoff(id) {
    const [result] = await executeToolProposals({
      businessId: bizA, locationId: null, conversationId: id, userId: op1,
      allowedTools: ['request_human_handoff'], turnIdempotencyKey: `handoff-${randomUUID()}`, aiRequestId: `ai-${randomUUID()}`,
      proposals: [{ toolName: 'request_human_handoff', argumentsJson: JSON.stringify({ reason: 'Customer asked for a person' }) }],
    });
    assert.equal(result.status, 'executed');
  }
  async function requestBookingApproval(id) {
    const [result] = await executeToolProposals({
      businessId: bizA, locationId: null, conversationId: id, userId: op1,
      allowedTools: ['request_appointment_booking'], turnIdempotencyKey: `booking-${randomUUID()}`, aiRequestId: `ai-${randomUUID()}`,
      consent: { granted: true, consentText: 'Yes', scope: ['appointment_booking'] },
      pendingInterrupt: { interruptId: `int-${randomUUID()}`, threadId: `tenant:${bizA}:conv:${id}`, workflowRunId: `wf-${randomUUID()}`, actionVersion: 1, kind: 'booking_approval', proposalCount: 1 },
      proposals: [{ toolName: 'request_appointment_booking', argumentsJson: JSON.stringify({ slot_id: slot.json.slot.id, customer_name: 'Status Guest', customer_email: 'guest@example.com', consent_granted: true }) }],
    });
    assert.equal(result.status, 'executed');
  }
  const handoffRows = async (id) => (await postgresPool.query(
    'SELECT status, resolved_at FROM conversation_handoffs WHERE business_id = $1 AND conversation_id = $2 ORDER BY created_at', [bizA, id],
  )).rows;
  const stored = async (id) => (await postgresPool.query(
    'SELECT status, assigned_operator_user_id, handoff_reason FROM conversations WHERE business_id = $1 AND id = $2', [bizA, id],
  )).rows[0];
  const rejected = (res, label) => {
    assert.equal(res.status, 409, label);
    assert.equal(res.json.error.code, 'INVALID_STATUS_TRANSITION', label);
  };

  await t.test('active: only closed is allowed; same status is an idempotent no-op', async () => {
    const id = await newConversation();
    rejected(await patch(id, 'pending_human'), 'active -> pending_human');
    rejected(await patch(id, 'human_active'), 'active -> human_active');
    assert.equal((await stored(id)).status, 'active');
    assert.deepEqual(await handoffRows(id), [], 'no handoff row was created');
    const same = await patch(id, 'active');
    assert.equal(same.status, 200);
    assert.equal(same.json.conversation.status, 'active');
    const closed = await patch(id, 'closed');
    assert.equal(closed.status, 200);
    assert.equal(closed.json.conversation.status, 'closed');
    assert.equal((await patch(id, 'closed')).status, 200, 'repeated close succeeds');
  });

  await t.test('closed: only reopening to active is allowed', async () => {
    const id = await newConversation();
    assert.equal((await patch(id, 'closed')).status, 200);
    rejected(await patch(id, 'pending_human'), 'closed -> pending_human');
    rejected(await patch(id, 'human_active'), 'closed -> human_active');
    const reopened = await patch(id, 'active', asOwnerA);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.json.conversation.status, 'active');
  });

  await t.test('pending_human: cannot be set active or human_active by PATCH; closing cancels the pending handoff', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    rejected(await patch(id, 'active'), 'pending_human -> active');
    rejected(await patch(id, 'human_active'), 'pending_human -> human_active (accept is the only way)');
    assert.equal((await handoffRows(id))[0].status, 'pending', 'handoff row untouched by rejected PATCH');
    const closed = await patch(id, 'closed');
    assert.equal(closed.status, 200);
    assert.equal(closed.json.conversation.handoffReason, null);
    const [row] = await handoffRows(id);
    assert.equal(row.status, 'cancelled');
    assert.ok(row.resolved_at);
    const accept = await call('POST', `${conv(id)}/handoff/accept`, asOp1, {});
    assert.equal(accept.status, 409, 'a closed conversation cannot be accepted');
  });

  await t.test('human_active: PATCH to active is refused for everyone, so return-to-AI ownership cannot be skipped', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    assert.equal((await call('POST', `${conv(id)}/handoff/accept`, asOp1, {})).status, 200);
    for (const [who, headers] of [['assigned operator', asOp1], ['other operator', asOp2], ['owner', asOwnerA]]) {
      rejected(await patch(id, 'active', headers), `human_active -> active by ${who}`);
      rejected(await patch(id, 'pending_human', headers), `human_active -> pending_human by ${who}`);
    }
    const state = await stored(id);
    assert.equal(state.status, 'human_active');
    assert.equal(state.assigned_operator_user_id, op1);
    assert.equal((await handoffRows(id))[0].status, 'accepted');
    // The dedicated endpoint still enforces ownership.
    assert.equal((await call('POST', `${conv(id)}/handoff/return-to-ai`, asOp2, {})).status, 403);
  });

  await t.test('human_active -> closed: an unassigned operator gets 403 and nothing changes', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    assert.equal((await call('POST', `${conv(id)}/handoff/accept`, asOp1, {})).status, 200);
    await requestBookingApproval(id);
    const denied = await patch(id, 'closed', asOp2);
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error.code, 'HANDOFF_OWNED_BY_OTHER_OPERATOR');
    assert.deepEqual(await stored(id), { status: 'human_active', assigned_operator_user_id: op1, handoff_reason: 'Customer asked for a person' });
    assert.equal((await handoffRows(id))[0].status, 'accepted', 'handoff untouched');
    const approvals = await postgresPool.query("SELECT status FROM approval_requests WHERE business_id = $1 AND conversation_id = $2", [bizA, id]);
    assert.deepEqual(approvals.rows.map((r) => r.status), ['pending'], 'the rolled-back close cancelled no approval');
    assert.equal((await patch(id, 'human_active', asOp2)).status, 200, 'same status stays a harmless no-op');
  });

  await t.test('human_active -> closed by the assigned operator resolves the handoff, clears ownership, and a reopened conversation can hand off again', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    assert.equal((await call('POST', `${conv(id)}/handoff/accept`, asOp1, {})).status, 200);
    const closed = await patch(id, 'closed', asOp1);
    assert.equal(closed.status, 200);
    assert.equal(closed.json.conversation.assignedOperatorUserId, null);
    assert.deepEqual(await stored(id), { status: 'closed', assigned_operator_user_id: null, handoff_reason: null });
    const [row] = await handoffRows(id);
    assert.equal(row.status, 'resolved');
    assert.ok(row.resolved_at);

    assert.equal((await patch(id, 'active', asOwnerA)).status, 200);
    await requestHandoff(id);
    const rows = await handoffRows(id);
    assert.deepEqual(rows.map((r) => r.status), ['resolved', 'pending'], 'no stale open handoff after reopen');
    assert.equal((await call('POST', `${conv(id)}/handoff/accept`, asOp2, {})).status, 200);
  });

  await t.test('human_active -> closed by the business owner is allowed even when another operator is assigned', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    assert.equal((await call('POST', `${conv(id)}/handoff/accept`, asOp1, {})).status, 200);
    const closed = await patch(id, 'closed', asOwnerA);
    assert.equal(closed.status, 200);
    assert.equal(closed.json.conversation.status, 'closed');
    assert.equal((await handoffRows(id))[0].status, 'resolved');
  });

  await t.test('pending_human -> closed is not restricted by assignment (no operator owns it yet)', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    assert.equal((await patch(id, 'closed', asOp2)).status, 200);
  });

  await t.test('closing cancels pending approvals and their bookings in the same change, recording the actor', async () => {
    const id = await newConversation();
    await requestBookingApproval(id);
    const before = await postgresPool.query("SELECT id, target_resource_id FROM approval_requests WHERE business_id = $1 AND conversation_id = $2 AND status = 'pending'", [bizA, id]);
    assert.equal(before.rows.length, 1);
    const { id: approvalId, target_resource_id: bookingId } = before.rows[0];

    assert.equal((await patch(id, 'closed', asOp2)).status, 200);
    const approval = await postgresPool.query('SELECT status FROM approval_requests WHERE business_id = $1 AND id = $2', [bizA, approvalId]);
    assert.equal(approval.rows[0].status, 'cancelled');
    const booking = await postgresPool.query('SELECT status FROM booking_requests WHERE business_id = $1 AND id = $2', [bizA, bookingId]);
    assert.equal(booking.rows[0].status, 'cancelled');
    const audit = await postgresPool.query("SELECT actor_user_id FROM approval_audit_events WHERE business_id = $1 AND approval_id = $2 AND event_type = 'cancelled'", [bizA, approvalId]);
    assert.deepEqual(audit.rows.map((r) => r.actor_user_id), [op2]);
  });

  await t.test('roles, authentication, CSRF, validation, and cross-tenant access', async () => {
    const id = await newConversation();
    assert.equal((await patch(id, 'closed', asOwnerA)).status, 200, 'owner may close');
    assert.equal((await patch(id, 'active', asOp2)).status, 200, 'operator may reopen');

    assert.equal((await call('PATCH', conv(id), {}, { status: 'closed' })).status, 401, 'no session');
    assert.equal((await call('PATCH', conv(id), { cookie: asOp1.cookie }, { status: 'closed' })).status, 403, 'missing CSRF token');

    const foreign = await patch(id, 'closed', asOwnerB);
    assert.equal(foreign.status, 403, 'a member of another business cannot reach this business');
    assert.equal(foreign.json.error.code, 'TENANT_ACCESS_DENIED');
    const wrongTenantPath = await patch(id, 'closed', asOwnerA, bizB);
    assert.equal(wrongTenantPath.status, 404, 'a conversation is not found under another business');
    assert.equal(wrongTenantPath.json.error.code, 'CONVERSATION_NOT_FOUND');
    assert.equal((await stored(id)).status, 'active', 'cross-tenant attempts changed nothing');

    const invalid = await patch(id, 'archived');
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, 'VALIDATION_ERROR');
    const extra = await call('PATCH', conv(id), asOp1, { status: 'closed', assignedOperatorUserId: op1 });
    assert.equal(extra.status, 400, 'unknown fields are rejected');
    assert.equal((await patch(randomUUID(), 'closed')).status, 404);
  });

  await t.test('a close racing return-to-AI ends closed with no open handoff', async () => {
    const id = await newConversation();
    await requestHandoff(id);
    assert.equal((await call('POST', `${conv(id)}/handoff/accept`, asOp1, {})).status, 200);
    const [ret, close] = await Promise.all([
      call('POST', `${conv(id)}/handoff/return-to-ai`, asOp1, {}),
      patch(id, 'closed', asOwnerA),
    ]);
    // Row locks serialize the two: return-then-close gives 200/200; close-then-return gives 409/200.
    assert.equal(close.status, 200);
    assert.ok([200, 409].includes(ret.status), `return-to-ai status ${ret.status}`);
    assert.equal((await stored(id)).status, 'closed');
    assert.ok((await handoffRows(id)).every((row) => ['resolved', 'cancelled'].includes(row.status)));
  });
});
