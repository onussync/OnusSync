import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

// Explicit TEST_DATABASE_URL only; never DATABASE_URL (see tests/helpers/test-database.mjs).
const testDatabase = resolveTestDatabaseUrl();
const hasLiveDb = Boolean(testDatabase.url);

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, json };
}

test(
  'live Step 08.03 approvals, capacity races, cancellation release, resume recovery, and handoffs',
  { skip: !hasLiveDb },
  async (t) => {
    let aiMode = 'ok';
    const aiServer = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/api/v1/internal/respond/resume') {
          if (aiMode === 'fail-503') {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ detail: 'AI unavailable' }));
            return;
          }
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              contractVersion: '1.0',
              requestId: parsed.requestId,
              mode: 'gemini',
              model: 'gemini-2.5-flash-lite',
              promptVersion: 'langgraph-v1',
              grounded: parsed.bookingStatus === 'confirmed',
              status: 'completed',
              answer: `Resumed booking ${parsed.bookingId} (${parsed.bookingStatus}).`,
              citations: [],
              toolProposals: [],
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, latencyMs: 5 },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ deleted: true, threadId: 'mock' }));
      });
    }).listen(0, '127.0.0.1');
    await once(aiServer, 'listening');
    t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));
    const aiPort = aiServer.address().port;

    const schema = `onussync_test_0803_${randomUUID().replaceAll('-', '')}`;
    const baseDbUrl = testDatabase.url;
    const { Pool } = await import('pg');
    const setupPool = new Pool({ connectionString: baseDbUrl });
    await setupPool.query(`CREATE SCHEMA ${schema}`);
    t.after(async () => {
      await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await setupPool.end();
    });

    const parsedUrl = new URL(baseDbUrl);
    parsedUrl.searchParams.set('options', `-c search_path=${schema}`);
    process.env.DATABASE_URL = parsedUrl.toString();
    process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiPort}`;
    process.env.AI_INTERNAL_AUTH_SECRET = 'test-internal-auth-secret-32-chars-minimum';
    process.env.AUTH_SESSION_SECRET = 'test-session-secret-32-chars-minimum';
    process.env.NODE_ENV = 'test';

    const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
    t.after(async () => {
      await closeDatabasePool();
    });
    const { runMigrations } = await import('../dist/integrations/database/migrations.js');
    await runMigrations();

    const { hashPassword } = await import('../dist/utils/password.js');
    const { app } = await import('../dist/app.js');
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(() => resolve())));
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

    // Seed owner, operator, second operator, and foreign tenant
    const ownerId = randomUUID();
    const op1Id = randomUUID();
    const op2Id = randomUUID();
    const bizId = randomUUID();
    const foreignBizId = randomUUID();
    const pwHash = await hashPassword('StrongPassword123!');

    for (const [id, email, name] of [
      [ownerId, 'owner@test.local', 'Owner One'],
      [op1Id, 'op1@test.local', 'Operator One'],
      [op2Id, 'op2@test.local', 'Operator Two'],
    ]) {
      await postgresPool.query(`INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)`, [
        id,
        email,
        name,
      ]);
      await postgresPool.query(
        `INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`,
        [id, pwHash],
      );
    }
    await postgresPool.query(`INSERT INTO businesses (id, name) VALUES ($1, 'Alpha Biz'), ($2, 'Beta Biz')`, [
      bizId,
      foreignBizId,
    ]);
    await postgresPool.query(
      `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'operator'), ($1, $4, 'operator')`,
      [bizId, ownerId, op1Id, op2Id],
    );

    async function login(email) {
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'StrongPassword123!' }),
      });
      assert.equal(res.status, 200);
      const cookies = res.headers.getSetCookie();
      const cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
      const csrfCookie = cookies.find((c) => c.startsWith('onussync_csrf='));
      const csrf = decodeURIComponent(csrfCookie.split(';')[0].split('=')[1]);
      return { cookie: cookieHeader, 'x-csrf-token': csrf };
    }

    const ownerHeaders = await login('owner@test.local');
    const op1Headers = await login('op1@test.local');
    const op2Headers = await login('op2@test.local');

    // Create resource + capacity-1 slot + capacity-2 slot
    const resCreate = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/resources`,
      { name: 'Room A', serviceType: 'Consultation' },
      ownerHeaders,
    );
    assert.equal(resCreate.status, 201);
    const resourceId = resCreate.json.resource.id;

    const slot1Res = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/slots`,
      {
        resourceId,
        startsAt: '2027-01-10T10:00:00Z',
        endsAt: '2027-01-10T10:30:00Z',
        capacity: 1,
      },
      ownerHeaders,
    );
    assert.equal(slot1Res.status, 201);
    const slot1Id = slot1Res.json.slot.id;

    const slot2Res = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/slots`,
      {
        resourceId,
        startsAt: '2027-01-10T11:00:00Z',
        endsAt: '2027-01-10T11:30:00Z',
        capacity: 2,
      },
      ownerHeaders,
    );
    assert.equal(slot2Res.status, 201);
    const slot2Id = slot2Res.json.slot.id;

    // 1. Concurrent approvals against capacity-1 slot -> 1 succeeds, 1 fails 409
    const b1 = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/bookings`,
      {
        slotId: slot1Id,
        customerName: 'Guest 1',
        customerEmail: 'g1@example.com',
        consentGranted: true,
      },
      op1Headers,
    );
    const b2 = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/bookings`,
      {
        slotId: slot1Id,
        customerName: 'Guest 2',
        customerEmail: 'g2@example.com',
        consentGranted: true,
      },
      op1Headers,
    );
    assert.equal(b1.status, 201);
    assert.equal(b2.status, 201);

    const listApps = await fetch(`${baseUrl}/businesses/${bizId}/approvals?status=pending`, {
      headers: op1Headers,
    }).then((r) => r.json());
    const app1 = listApps.approvals.find((a) => a.targetResourceId === b1.json.bookingRequest.id);
    const app2 = listApps.approvals.find((a) => a.targetResourceId === b2.json.bookingRequest.id);
    assert.ok(app1 && app2);

    const [r1, r2] = await Promise.all([
      postJson(
        `${baseUrl}/businesses/${bizId}/approvals/${app1.id}/approve`,
        { reason: 'Approved 1' },
        { ...op1Headers, 'idempotency-key': 'approve-1' },
      ),
      postJson(
        `${baseUrl}/businesses/${bizId}/approvals/${app2.id}/approve`,
        { reason: 'Approved 2' },
        { ...op2Headers, 'idempotency-key': 'approve-2' },
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    // 2. Cancelling confirmed booking releases capacity
    const confirmedBookingId = r1.status === 200 ? b1.json.bookingRequest.id : b2.json.bookingRequest.id;
    const cancelConfirmed = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/bookings/${confirmedBookingId}/cancel`,
      {},
      op1Headers,
    );
    assert.equal(cancelConfirmed.status, 200);
    assert.equal(cancelConfirmed.json.bookingRequest.status, 'cancelled');

    const slot1Row = await postgresPool.query(
      `SELECT confirmed_count, status FROM appointment_slots WHERE id = $1`,
      [slot1Id],
    );
    assert.equal(slot1Row.rows[0].confirmed_count, 0);
    assert.equal(slot1Row.rows[0].status, 'available');

    // 3. Multi-capacity slot (capacity=2) allows 2 confirmations, rejects 3rd
    const m1 = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/bookings`,
      { slotId: slot2Id, customerName: 'M1', customerEmail: 'm1@example.com', consentGranted: true },
      op1Headers,
    );
    const m2 = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/bookings`,
      { slotId: slot2Id, customerName: 'M2', customerEmail: 'm2@example.com', consentGranted: true },
      op1Headers,
    );
    const m3 = await postJson(
      `${baseUrl}/businesses/${bizId}/appointments/bookings`,
      { slotId: slot2Id, customerName: 'M3', customerEmail: 'm3@example.com', consentGranted: true },
      op1Headers,
    );
    const apps2 = await fetch(`${baseUrl}/businesses/${bizId}/approvals?status=pending`, {
      headers: op1Headers,
    }).then((r) => r.json());
    const am1 = apps2.approvals.find((a) => a.targetResourceId === m1.json.bookingRequest.id);
    const am2 = apps2.approvals.find((a) => a.targetResourceId === m2.json.bookingRequest.id);
    const am3 = apps2.approvals.find((a) => a.targetResourceId === m3.json.bookingRequest.id);

    assert.equal((await postJson(`${baseUrl}/businesses/${bizId}/approvals/${am1.id}/approve`, {}, op1Headers)).status, 200);
    assert.equal((await postJson(`${baseUrl}/businesses/${bizId}/approvals/${am2.id}/approve`, {}, op1Headers)).status, 200);
    assert.equal((await postJson(`${baseUrl}/businesses/${bizId}/approvals/${am3.id}/approve`, {}, op1Headers)).status, 409);

    // 4. Resume failure after booking commit + idempotent retry recovery
    const assistantRes = await postJson(
      `${baseUrl}/businesses/${bizId}/assistants`,
      {
        displayName: 'Test Assistant',
        welcomeMessage: 'Hi',
        systemInstructions: 'Help',
        fallbackMessage: 'Fallback',
        allowedTools: ['request_appointment_booking', 'request_human_handoff'],
      },
      ownerHeaders,
    );
    assert.equal(assistantRes.status, 201);
    const pubRes = await postJson(
      `${baseUrl}/businesses/${bizId}/assistants/${assistantRes.json.assistant.id}/versions/${assistantRes.json.version.id}/publish`,
      {},
      ownerHeaders,
    );
    assert.equal(pubRes.status, 200);

    const convRes = await postJson(
      `${baseUrl}/businesses/${bizId}/conversations`,
      { assistantId: assistantRes.json.assistant.id },
      op1Headers,
    );
    assert.equal(convRes.status, 201);
    const convId = convRes.json.conversation.id;

    const { executeToolProposals } = await import('../dist/modules/conversations/tool-proposal-executor.js');
    aiMode = 'fail-503';
    const execRes = await executeToolProposals({
      businessId: bizId,
      locationId: null,
      conversationId: convId,
      userId: op1Id,
      allowedTools: ['request_appointment_booking', 'request_human_handoff'],
      turnIdempotencyKey: 'turn-resume-test',
      aiRequestId: 'ai-req-resume-1',
      consent: { granted: true, consentText: 'Yes', scope: ['appointment_booking'] },
      pendingInterrupt: {
        interruptId: 'int-1',
        threadId: `tenant:${bizId}:conv:${convId}`,
        workflowRunId: 'wf-1',
        actionVersion: 1,
        kind: 'booking_approval',
        proposalCount: 1,
      },
      proposals: [
        {
          toolName: 'request_appointment_booking',
          argumentsJson: JSON.stringify({
            slot_id: slot1Id,
            customer_name: 'Resume Guest',
            customer_email: 'rg@example.com',
            consent_granted: true,
          }),
        },
      ],
    });
    assert.equal(execRes[0].status, 'executed');

    const apps3 = await fetch(`${baseUrl}/businesses/${bizId}/approvals?status=pending`, {
      headers: op1Headers,
    }).then((r) => r.json());
    const resumeApp = apps3.approvals.find((a) => a.conversationId === convId);
    assert.ok(resumeApp);

    const approveFailResume = await postJson(
      `${baseUrl}/businesses/${bizId}/approvals/${resumeApp.id}/approve`,
      {},
      op1Headers,
    );
    assert.equal(approveFailResume.status, 200);
    assert.equal(approveFailResume.json.bookingStatus, 'confirmed');
    assert.equal(approveFailResume.json.resumeSucceeded, false);
    assert.equal(approveFailResume.json.approval.resumeStatus, 'failed');

    // Recover resume once AI service comes back
    aiMode = 'ok';
    const retryResume = await postJson(
      `${baseUrl}/businesses/${bizId}/approvals/${resumeApp.id}/resume`,
      {},
      op1Headers,
    );
    assert.equal(retryResume.status, 200);
    assert.equal(retryResume.json.resumeSucceeded, true);
    assert.equal(retryResume.json.approval.resumeStatus, 'completed');
    assert.ok(retryResume.json.approval.resumedMessageId);

    // 5. Human handoff: pending_human -> concurrent accept -> operator message -> return-to-ai
    const handoffExec = await executeToolProposals({
      businessId: bizId,
      locationId: null,
      conversationId: convId,
      userId: op1Id,
      allowedTools: ['request_human_handoff'],
      turnIdempotencyKey: 'turn-handoff-1',
      aiRequestId: 'ai-req-handoff-1',
      proposals: [
        {
          toolName: 'request_human_handoff',
          argumentsJson: JSON.stringify({ reason: 'User wants a human' }),
        },
      ],
    });
    assert.equal(handoffExec[0].status, 'executed');

    // AI turn must be blocked while pending_human
    const blockedTurn = await postJson(
      `${baseUrl}/businesses/${bizId}/conversations/${convId}/turns`,
      { content: 'Can AI reply?' },
      op1Headers,
    );
    assert.equal(blockedTurn.status, 409);
    assert.equal(blockedTurn.json.error.code, 'CONVERSATION_NOT_ACTIVE');

    // Concurrent handoff accept -> 1 succeeds, 1 gets 409
    const [acc1, acc2] = await Promise.all([
      postJson(`${baseUrl}/businesses/${bizId}/conversations/${convId}/handoff/accept`, {}, op1Headers),
      postJson(`${baseUrl}/businesses/${bizId}/conversations/${convId}/handoff/accept`, {}, op2Headers),
    ]);
    assert.deepEqual([acc1.status, acc2.status].sort(), [200, 409]);

    const winnerHeaders = acc1.status === 200 ? op1Headers : op2Headers;
    const loserHeaders = acc1.status === 200 ? op2Headers : op1Headers;

    // Other operator cannot post operator message; assigned operator can
    const deniedOpMsg = await postJson(
      `${baseUrl}/businesses/${bizId}/conversations/${convId}/operator-messages`,
      { content: 'Unauthorized operator' },
      loserHeaders,
    );
    assert.equal(deniedOpMsg.status, 403);

    const okOpMsg = await postJson(
      `${baseUrl}/businesses/${bizId}/conversations/${convId}/operator-messages`,
      { content: 'Hello, I am the assigned operator.' },
      winnerHeaders,
    );
    assert.equal(okOpMsg.status, 201);
    assert.equal(okOpMsg.json.message.role, 'operator');

    // Return to AI (owner override allowed)
    const retAi = await postJson(
      `${baseUrl}/businesses/${bizId}/conversations/${convId}/handoff/return-to-ai`,
      {},
      ownerHeaders,
    );
    assert.equal(retAi.status, 200);
    assert.equal(retAi.json.conversation.status, 'active');

    // Operator cannot reply after handoff ended
    const postEndOpMsg = await postJson(
      `${baseUrl}/businesses/${bizId}/conversations/${convId}/operator-messages`,
      { content: 'Late operator message' },
      winnerHeaders,
    );
    assert.equal(postEndOpMsg.status, 409);
    assert.equal(postEndOpMsg.json.error.code, 'CONVERSATION_NOT_IN_HANDOFF');

    // Race operator message against return-to-ai inside a fresh handoff
    const handoffExec2 = await executeToolProposals({
      businessId: bizId,
      locationId: null,
      conversationId: convId,
      userId: op1Id,
      allowedTools: ['request_human_handoff'],
      turnIdempotencyKey: 'turn-handoff-2',
      aiRequestId: 'ai-req-handoff-2',
      proposals: [
        {
          toolName: 'request_human_handoff',
          argumentsJson: JSON.stringify({ reason: 'Race test handoff' }),
        },
      ],
    });
    assert.equal(handoffExec2[0].status, 'executed');

    const [raceMsg, raceEnd] = await Promise.all([
      postJson(
        `${baseUrl}/businesses/${bizId}/conversations/${convId}/operator-messages`,
        { content: 'Racing operator message' },
        ownerHeaders,
      ),
      postJson(
        `${baseUrl}/businesses/${bizId}/conversations/${convId}/handoff/return-to-ai`,
        {},
        ownerHeaders,
      ),
    ]);
    assert.equal(raceEnd.status, 200);
    assert.equal(raceEnd.json.conversation.status, 'active');
    assert.ok(
      raceMsg.status === 201 || (raceMsg.status === 409 && raceMsg.json.error.code === 'CONVERSATION_NOT_IN_HANDOFF'),
      `unexpected raceMsg status ${raceMsg.status}: ${JSON.stringify(raceMsg.json)}`,
    );

    // Cross-tenant approval access blocked (403)
    const crossTenant = await fetch(`${baseUrl}/businesses/${foreignBizId}/approvals`, {
      headers: ownerHeaders,
    });
    assert.equal(crossTenant.status, 403);
  },
);
