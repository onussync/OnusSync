// Step 12.01b: visitor backend capabilities — consented lead capture and booking requests (staff
// approval still required), visitor handoff requests, and idempotent visitor messages during a
// handoff. Runs against an isolated schema with a mocked AI service; skipped unless
// TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

const SITE_A = 'https://shop-a.example';
const SITE_B = 'https://shop-b.example';
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const LEAD_CONSENT = { granted: true, consentText: 'Yes, you may contact me.', scope: ['lead_capture'] };
const BOOKING_CONSENT = { granted: true, consentText: 'Yes, book it for me.', scope: ['appointment_booking'] };

test('live visitor actions: consent, approval, handoff, handoff messages, idempotency, quota, and tool policy', { skip: !databaseUrl, timeout: 90_000 }, async (t) => {
  // --- Mock AI service. The model "proposes" tools based on keywords in the visitor message.
  const respondCalls = [];
  const resumeCalls = [];
  const decode = (req) => {
    const payload = (req.headers.authorization ?? '').split(' ')[1]?.split('.')[1];
    return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).delegation : null;
  };
  const aiServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      const base = {
        contractVersion: '1.0', requestId: body?.requestId, mode: 'gemini', model: 'internal-model-name',
        promptVersion: 'respond-v1', grounded: false, status: 'completed', citations: [],
        usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10, latencyMs: 3 },
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/v1/internal/respond/resume') {
        resumeCalls.push({ body, delegation: decode(req) });
        res.end(JSON.stringify({ ...base, answer: 'Your booking is confirmed.', toolProposals: [] }));
        return;
      }
      if (req.url === '/api/v1/internal/respond') {
        respondCalls.push({ body, delegation: decode(req) });
        const message = body.conversation.userMessage;
        const toolProposals = [];
        let pendingInterrupt = null;
        if (message.includes('lead')) {
          toolProposals.push({ toolName: 'request_lead_capture', argumentsJson: JSON.stringify({ contact_name: 'Ana Visitor', contact_email: 'ana@example.com', consent_granted: true }) });
        }
        // `claimbook <slot>`: the model proposes a booking AND wrongly claims it is confirmed.
        const claimMatch = /claimbook ([0-9a-f-]{36})/.exec(message);
        if (claimMatch) {
          toolProposals.push({ toolName: 'request_appointment_booking', argumentsJson: JSON.stringify({ slot_id: claimMatch[1], customer_name: 'Ana Visitor', customer_email: 'ana@example.com', consent_granted: true }) });
          res.end(JSON.stringify({ ...base, answer: 'Great news! Your booking is submitted and confirmed.', citations: [{ sourceId: 'doc-x', chunkId: 'chunk-x', title: 'Booking policy' }], toolProposals }));
          return;
        }
        // `plainbook <slot>`: a booking proposal without a LangGraph interrupt (direct/langchain modes).
        const plainMatch = /plainbook ([0-9a-f-]{36})/.exec(message);
        if (plainMatch) {
          toolProposals.push({ toolName: 'request_appointment_booking', argumentsJson: JSON.stringify({ slot_id: plainMatch[1], customer_name: 'Ana Visitor', customer_email: 'ana@example.com', consent_granted: true }) });
        }
        const bookMatch = /(?<!plain)book ([0-9a-f-]{36})/.exec(message);
        if (bookMatch) {
          toolProposals.push({ toolName: 'request_appointment_booking', argumentsJson: JSON.stringify({ slot_id: bookMatch[1], customer_name: 'Ana Visitor', customer_email: 'ana@example.com', consent_granted: true }) });
          pendingInterrupt = {
            interruptId: `int-${body.requestId}`, threadId: `tenant:${body.scope.businessId}:conv:${body.scope.conversationId}`,
            workflowRunId: `wf-${body.requestId}`, actionVersion: 1, kind: 'booking_approval', proposalCount: 1,
          };
        }
        if (message.includes('handoff')) {
          toolProposals.push({ toolName: 'request_human_handoff', argumentsJson: JSON.stringify({ reason: 'Model decided' }) });
        }
        res.end(JSON.stringify({ ...base, answer: `Answer to: ${message}`, toolProposals, ...(pendingInterrupt ? { pendingInterrupt } : {}) }));
        return;
      }
      res.end(JSON.stringify({ deleted: true, threadId: 'mock' }));
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_widget_actions_${randomUUID().replaceAll('-', '')}`;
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
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    REDIS_ENABLED: 'false',
    WIDGET_SESSION_TTL_SECONDS: '600',
    WIDGET_SESSIONS_PER_INSTALLATION_PER_HOUR: '50',
    WIDGET_SESSION_MAX_CONVERSATIONS: '3',
    WIDGET_SESSION_MAX_TURNS: '6',
  });

  const { postgresPool, closeDatabasePool } = await import('../dist/integrations/database/postgres.js');
  t.after(() => closeDatabasePool());
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  await runMigrations();
  await useLegacyTenantDefaults();
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const api = `http://127.0.0.1:${server.address().port}/api/v1`;

  const [ownerA, opA, ownerB] = [randomUUID(), randomUUID(), randomUUID()];
  const [bizA, bizB] = [randomUUID(), randomUUID()];
  const passwordHash = await hashPassword('StrongPassword123!');
  for (const [id, email] of [[ownerA, 'owner-a@test.local'], [opA, 'op-a@test.local'], [ownerB, 'owner-b@test.local']]) {
    await postgresPool.query('INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)', [id, email]);
    await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, passwordHash]);
  }
  await postgresPool.query("INSERT INTO businesses (id, name) VALUES ($1, 'Alpha'), ($2, 'Beta')", [bizA, bizB]);
  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $3, 'owner'), ($1, $4, 'operator'), ($2, $5, 'owner')`,
    [bizA, bizB, ownerA, opA, ownerB],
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
  const asOpA = await login('op-a@test.local');
  const asOwnerB = await login('owner-b@test.local');

  async function call(method, path, headers, body) {
    const res = await fetch(`${api}${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
  const errorCode = (res) => res.json?.error?.code;

  async function publishedAssistant(business, headers, overrides) {
    const created = await call('POST', `/businesses/${business}/assistants`, headers, {
      displayName: 'Front Desk', welcomeMessage: 'Hello!', systemInstructions: 'Help', fallbackMessage: 'Sorry', ...overrides,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal((await call('POST', `/businesses/${business}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, headers, {})).status, 200);
    return created.json.assistant.id;
  }
  async function futureSlot(business, headers, startsAt) {
    const resource = await call('POST', `/businesses/${business}/appointments/resources`, headers, { name: `Room ${randomUUID().slice(0, 8)}`, serviceType: 'Consultation' });
    assert.equal(resource.status, 201, JSON.stringify(resource.json));
    const endsAt = new Date(new Date(startsAt).getTime() + 30 * 60_000).toISOString();
    const slot = await call('POST', `/businesses/${business}/appointments/slots`, headers, { resourceId: resource.json.resource.id, startsAt, endsAt, capacity: 1 });
    assert.equal(slot.status, 201, JSON.stringify(slot.json));
    return slot.json.slot.id;
  }

  // A allows every tool (handoff included) and staff-only knowledge; B allows no tools.
  const assistantA = await publishedAssistant(bizA, asOwnerA, {
    allowedKnowledgeScopes: ['public', 'staff_only'],
    allowedTools: ['lookup_availability', 'request_lead_capture', 'request_appointment_booking', 'request_human_handoff'],
  });
  const assistantB = await publishedAssistant(bizB, asOwnerB, { allowedKnowledgeScopes: ['public'] });
  const slotA = await futureSlot(bizA, asOwnerA, '2027-03-01T10:00:00.000Z');
  const slotB = await futureSlot(bizB, asOwnerB, '2027-03-02T10:00:00.000Z');

  const installation = async (business, headers, assistantId, origin) => {
    const res = await call('POST', `/businesses/${business}/widget-installations`, headers, { assistantId, name: 'Site', allowedOrigins: [origin] });
    assert.equal(res.status, 201);
    return res.json.installation.id;
  };
  const installationA = await installation(bizA, asOwnerA, assistantA, SITE_A);
  const installationB = await installation(bizB, asOwnerB, assistantB, SITE_B);

  // A visitor = token + conversation on one site.
  async function newVisitor(installationId = installationA, origin = SITE_A) {
    const session = await call('POST', '/widget/sessions', { origin }, { installationId });
    assert.equal(session.status, 201, JSON.stringify(session.json));
    const token = session.json.session.token;
    const headers = (extra = {}) => ({ origin, authorization: `Bearer ${token}`, ...extra });
    const conversation = await call('POST', '/widget/conversations', headers());
    assert.equal(conversation.status, 201);
    const sessionId = (await postgresPool.query('SELECT id FROM visitor_sessions WHERE token_hash = $1', [sha256(token)])).rows[0].id;
    const conversationId = conversation.json.conversation.id;
    return {
      token, sessionId, conversationId, headers,
      turn: (body, idem) => call('POST', `/widget/conversations/${conversationId}/turns`, headers(idem ? { 'idempotency-key': idem } : {}), body),
      message: (content, idem, id = conversationId) => call('POST', `/widget/conversations/${id}/messages`, headers(idem ? { 'idempotency-key': idem } : {}), { content }),
      handoff: (body, id = conversationId) => call('POST', `/widget/conversations/${id}/handoff`, headers(), body),
      history: () => call('GET', `/widget/conversations/${conversationId}/messages`, headers()),
      turnCount: async () => (await postgresPool.query('SELECT turn_count FROM visitor_sessions WHERE id = $1', [sessionId])).rows[0].turn_count,
    };
  }
  const leadsFor = async (conversationId) => (await postgresPool.query(
    'SELECT business_id, created_by_user_id, conversation_id, source, consent_text, idempotency_key FROM leads WHERE conversation_id = $1', [conversationId],
  )).rows;

  await t.test('lead capture runs only with the visitor\'s own consent, with no staff identity, idempotently', async () => {
    const v = await newVisitor();

    const noConsent = await v.turn({ content: 'save my lead please' });
    assert.equal(noConsent.status, 201);
    assert.deepEqual(noConsent.json.actions, [{ toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED' }]);
    const wrongScope = await v.turn({ content: 'save my lead please', consent: { ...BOOKING_CONSENT } });
    assert.deepEqual(wrongScope.json.actions.map((a) => a.code), ['CONSENT_REQUIRED'], 'booking consent does not cover lead capture');
    const noText = await v.turn({ content: 'save my lead please', consent: { granted: true, scope: ['lead_capture'] } });
    assert.deepEqual(noText.json.actions.map((a) => a.code), ['CONSENT_REQUIRED'], 'consent text is required');
    assert.deepEqual(await leadsFor(v.conversationId), []);

    const callsBefore = respondCalls.length;
    const captured = await v.turn({ content: 'save my lead please', consent: LEAD_CONSENT }, 'lead-1');
    assert.equal(captured.status, 201);
    assert.deepEqual(captured.json.actions, [{ toolName: 'request_lead_capture', status: 'executed', resourceType: 'lead' }]);
    assert.equal(JSON.stringify(captured.json).includes('resourceId'), false);
    const [lead] = await leadsFor(v.conversationId);
    assert.equal(lead.business_id, bizA);
    assert.equal(lead.created_by_user_id, null, 'no staff user is attributed');
    assert.equal(lead.source, 'tool_proposal');
    assert.equal(lead.consent_text, LEAD_CONSENT.consentText);
    assert.match(lead.idempotency_key, /^v:[0-9a-f]{64}:t0:lead$/);
    // The AI was told the visitor's tool allowlist (no handoff) and public knowledge only.
    const { body, delegation } = respondCalls.at(-1);
    assert.deepEqual(body.assistant.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking']);
    assert.deepEqual(delegation.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking']);
    assert.deepEqual(delegation.allowedKnowledgeScopes, ['public']);
    assert.equal(delegation.actorType, 'visitor');
    assert.equal(delegation.actorId, v.sessionId);

    // Retried request: same result, no new AI call, no second lead, no extra quota.
    const quotaBefore = await v.turnCount();
    const replay = await v.turn({ content: 'save my lead please', consent: LEAD_CONSENT }, 'lead-1');
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotentReplay, true);
    assert.deepEqual(replay.json.actions, captured.json.actions);
    assert.equal(respondCalls.length, callsBefore + 1);
    assert.equal((await leadsFor(v.conversationId)).length, 1);
    assert.equal(await v.turnCount(), quotaBefore);

    // Another visitor re-using the same Idempotency-Key gets its own lead, not a collision.
    const other = await newVisitor();
    const otherCapture = await other.turn({ content: 'save my lead please', consent: LEAD_CONSENT }, 'lead-1');
    assert.equal(otherCapture.status, 201);
    assert.deepEqual(otherCapture.json.actions.map((a) => a.status), ['executed']);
    assert.equal((await leadsFor(other.conversationId)).length, 1);
    assert.notEqual((await leadsFor(other.conversationId))[0].idempotency_key, lead.idempotency_key);
  });

  await t.test('booking requests need consent, stay tenant-scoped, and still need staff approval; resume runs as the visitor', async () => {
    const v = await newVisitor();
    const bookings = async () => (await postgresPool.query('SELECT * FROM booking_requests WHERE conversation_id = $1', [v.conversationId])).rows;

    const foreign = await v.turn({ content: `book ${slotB}`, consent: BOOKING_CONSENT });
    assert.deepEqual(foreign.json.actions, [{ toolName: 'request_appointment_booking', status: 'rejected', code: 'SLOT_NOT_FOUND' }], 'another tenant\'s slot');
    const noConsent = await v.turn({ content: `book ${slotA}` });
    assert.deepEqual(noConsent.json.actions.map((a) => a.code), ['CONSENT_REQUIRED']);
    assert.deepEqual(await bookings(), []);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM booking_requests WHERE business_id = $1', [bizB])).rows[0].n, 0);

    const requested = await v.turn({ content: `book ${slotA}`, consent: BOOKING_CONSENT }, 'book-1');
    assert.equal(requested.status, 201);
    assert.deepEqual(requested.json.actions, [{ toolName: 'request_appointment_booking', status: 'executed', resourceType: 'booking_request', bookingStatus: 'pending_approval' }]);
    const [booking] = await bookings();
    assert.equal(booking.status, 'pending_approval');
    assert.equal(booking.created_by_user_id, null);
    const approval = (await postgresPool.query('SELECT * FROM approval_requests WHERE target_resource_id = $1', [booking.id])).rows[0];
    assert.equal(approval.status, 'pending');
    assert.equal(approval.requested_by_user_id, null);
    assert.ok(approval.thread_id);

    // Visitors have no approval capability: no widget route, no staff route without a staff session.
    assert.equal(errorCode(await call('POST', `/widget/approvals/${approval.id}/approve`, v.headers(), {})), 'NOT_FOUND');
    // From the visitor's site the dashboard CORS allowlist refuses first; without an Origin the
    // bearer token is simply not a staff session.
    assert.equal(errorCode(await call('POST', `/businesses/${bizA}/approvals/${approval.id}/approve`, v.headers(), {})), 'CORS_ORIGIN_DENIED');
    assert.equal(errorCode(await call('POST', `/businesses/${bizA}/approvals/${approval.id}/approve`, { authorization: `Bearer ${v.token}` }, {})), 'AUTHENTICATION_REQUIRED');
    assert.equal((await bookings())[0].status, 'pending_approval');

    // Staff approve. The workflow resume must run in the visitor's context, not as staff.
    const approved = await call('POST', `/businesses/${bizA}/approvals/${approval.id}/approve`, { ...asOpA, 'idempotency-key': 'approve-visitor-1' }, {});
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(approved.json.resumeSucceeded, true);
    assert.equal((await bookings())[0].status, 'confirmed');
    const resume = resumeCalls.at(-1);
    assert.equal(resume.body.scope.channel, 'visitor');
    assert.equal(resume.body.scope.actorType, 'visitor');
    assert.equal(resume.body.scope.actorId, v.sessionId);
    assert.deepEqual(resume.body.assistant.allowedKnowledgeScopes, ['public']);
    assert.deepEqual(resume.body.assistant.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking']);
    assert.equal(resume.delegation.actorType, 'visitor');
    assert.deepEqual(resume.delegation.allowedKnowledgeScopes, ['public']);
    const audit = (await postgresPool.query("SELECT actor_user_id FROM approval_audit_events WHERE approval_id = $1 AND event_type = 'approved'", [approval.id])).rows[0];
    assert.equal(audit.actor_user_id, opA, 'the staff decider is audited');
    const history = await v.history();
    assert.equal(history.json.messages.at(-1).role, 'assistant');
    assert.equal(history.json.messages.at(-1).content, 'Your booking is confirmed.');
  });

  await t.test('booking decision without a LangGraph workflow: one visitor-safe outcome message, no IDs or staff reason', async () => {
    const latestMessage = async (v) => (await v.history()).json.messages.at(-1);
    const approvalFor = async (conversationId) => (await postgresPool.query(
      'SELECT a.* FROM approval_requests a JOIN booking_requests b ON b.id = a.target_resource_id WHERE b.conversation_id = $1', [conversationId],
    )).rows[0];

    // Approve.
    const slotApprove = await futureSlot(bizA, asOwnerA, '2027-04-01T10:00:00.000Z');
    const v = await newVisitor();
    const requested = await v.turn({ content: `plainbook ${slotApprove}`, consent: BOOKING_CONSENT });
    assert.deepEqual(requested.json.actions.map((a) => a.bookingStatus), ['pending_approval']);
    const approval = await approvalFor(v.conversationId);
    assert.equal(approval.thread_id, null, 'no workflow binding');
    assert.equal(approval.resume_status, 'not_needed');

    const resumeBefore = resumeCalls.length;
    const approved = await call('POST', `/businesses/${bizA}/approvals/${approval.id}/approve`, { ...asOpA, 'idempotency-key': 'plain-approve-1' }, {});
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(approved.json.resumeSucceeded, true);
    assert.equal(approved.json.approval.resumeStatus, 'completed');
    assert.equal(resumeCalls.length, resumeBefore, 'no AI resume call without a workflow');
    const outcome = await latestMessage(v);
    assert.equal(outcome.role, 'assistant');
    assert.equal(outcome.content, 'Your appointment request has been approved and confirmed.');
    const visibleHistory = JSON.stringify((await v.history()).json);
    for (const hidden of [approval.id, approval.target_resource_id]) {
      assert.equal(visibleHistory.includes(hidden), false, 'no internal IDs in the visitor transcript');
    }

    // Replayed approval and an explicit staff retry add no second message.
    assert.equal((await call('POST', `/businesses/${bizA}/approvals/${approval.id}/approve`, { ...asOpA, 'idempotency-key': 'plain-approve-1' }, {})).status, 200);
    const retried = await call('POST', `/businesses/${bizA}/approvals/${approval.id}/resume`, asOpA, {});
    assert.equal(retried.status, 200, JSON.stringify(retried.json));
    const outcomes = (await v.history()).json.messages.filter((m) => m.content === outcome.content);
    assert.equal(outcomes.length, 1);
    const audit = (await postgresPool.query("SELECT actor_user_id FROM approval_audit_events WHERE approval_id = $1 AND event_type = 'resume_succeeded'", [approval.id])).rows;
    assert.deepEqual(audit, [{ actor_user_id: opA }]);

    // Reject with an internal reason: the visitor sees a neutral message without the reason.
    const slotReject = await futureSlot(bizA, asOwnerA, '2027-04-02T10:00:00.000Z');
    const r = await newVisitor();
    await r.turn({ content: `plainbook ${slotReject}`, consent: BOOKING_CONSENT });
    const rejectApproval = await approvalFor(r.conversationId);
    const rejected = await call('POST', `/businesses/${bizA}/approvals/${rejectApproval.id}/reject`, asOpA, { reason: 'INTERNAL: slot held for a VIP guest' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
    const rejection = await latestMessage(r);
    assert.equal(rejection.content, 'Your appointment request was not approved. Please choose another time or contact us.');
    assert.equal(JSON.stringify((await r.history()).json).includes('VIP'), false, 'staff reason is not shown');
  });

  await t.test('consent context reaches the AI only when verified; the visitor reads the backend result, not the model claim', async () => {
    const slot = await futureSlot(bizA, asOwnerA, '2027-05-03T10:00:00.000Z');
    const v = await newVisitor();
    const bookingsFor = async () => (await postgresPool.query('SELECT id, status FROM booking_requests WHERE conversation_id = $1', [v.conversationId])).rows;

    // No consent: AI told nothing; booking refused; reply asks to review consent (not "submitted").
    const noConsent = await v.turn({ content: `claimbook ${slot}` });
    assert.equal(respondCalls.at(-1).body.consent, undefined);
    assert.equal(noConsent.json.assistantMessage.content, 'Before I pass this request on, please review the consent statement below and choose whether you agree. Nothing has been saved yet.');
    assert.deepEqual(noConsent.json.assistantMessage.citations, [], 'an action reply cites no documents');
    assert.equal(noConsent.json.answer.grounded, false);
    assert.deepEqual(await bookingsFor(), []);

    // Invalid consent (no consent text): still no consent for the AI or the executor.
    const invalid = await v.turn({ content: `claimbook ${slot}`, consent: { granted: true, scope: ['appointment_booking'] } });
    assert.equal(respondCalls.at(-1).body.consent, undefined);
    assert.deepEqual(invalid.json.actions.map((a) => a.code), ['CONSENT_REQUIRED']);
    assert.deepEqual(await bookingsFor(), []);

    // Verified consent: the AI gets structured consent context; the booking is created pending.
    const callsBefore = respondCalls.length;
    const granted = await v.turn({ content: `claimbook ${slot}`, consent: BOOKING_CONSENT }, 'claim-1');
    assert.deepEqual(respondCalls.at(-1).body.consent, { grantedScopes: ['appointment_booking'] });
    const reply = granted.json.assistantMessage.content;
    assert.match(reply, /^I have passed your booking request for .+ on to the team\. It is not confirmed yet/);
    assert.equal(/submitted|is confirmed|Great news/.test(reply), false, 'the false model claim never reaches the visitor');
    const [booking] = await bookingsFor();
    assert.equal(booking.status, 'pending_approval');
    assert.equal(reply.includes(booking.id), false);

    // Retried request: same reply, no second booking, no second AI call.
    const replay = await v.turn({ content: `claimbook ${slot}`, consent: BOOKING_CONSENT }, 'claim-1');
    assert.equal(replay.status, 200);
    assert.equal(replay.json.assistantMessage.content, reply);
    assert.equal((await bookingsFor()).length, 1);
    assert.equal(respondCalls.length, callsBefore + 1);

    // The consent context grants nothing by itself: with consent but a tool the assistant does
    // not allow, the executor still refuses (assistant B has no tools).
    const b = await newVisitor(installationB, SITE_B);
    const forced = await b.turn({ content: `claimbook ${slotB}`, consent: BOOKING_CONSENT });
    assert.deepEqual(forced.json.actions.map((a) => a.code), ['TOOL_NOT_ALLOWED']);
    assert.equal(forced.json.assistantMessage.content, 'I could not pass that request on, and nothing was saved. Please check the details or choose another time, or ask to talk to a person.');

    // Staff decision reaches the visitor as the authoritative outcome message.
    const approval = (await postgresPool.query('SELECT id FROM approval_requests WHERE target_resource_id = $1', [booking.id])).rows[0];
    const rejected = await call('POST', `/businesses/${bizA}/approvals/${approval.id}/reject`, asOpA, { reason: 'internal note' });
    assert.equal(rejected.status, 200);
    const last = (await v.history()).json.messages.at(-1);
    assert.equal(last.content, 'Your appointment request was not approved. Please choose another time or contact us.');
    assert.equal((await bookingsFor())[0].status, 'denied');
  });

  await t.test('unauthorized tools are never executed for visitors', async () => {
    // Assistant B allows no tools: even with consent, a proposed lead is refused.
    const b = await newVisitor(installationB, SITE_B);
    const refused = await b.turn({ content: 'save my lead please', consent: LEAD_CONSENT });
    assert.deepEqual(refused.json.actions, [{ toolName: 'request_lead_capture', status: 'rejected', code: 'TOOL_NOT_ALLOWED' }]);
    assert.deepEqual(respondCalls.at(-1).body.assistant.allowedTools, []);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM leads WHERE business_id = $1', [bizB])).rows[0].n, 0);

    // Assistant A allows handoff, but a model-proposed handoff on a visitor turn is refused.
    const a = await newVisitor();
    const handoffByModel = await a.turn({ content: 'handoff now' });
    assert.deepEqual(handoffByModel.json.actions, [{ toolName: 'request_human_handoff', status: 'rejected', code: 'TOOL_NOT_ALLOWED' }]);
    assert.equal((await postgresPool.query('SELECT status FROM conversations WHERE id = $1', [a.conversationId])).rows[0].status, 'active');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_handoffs WHERE conversation_id = $1', [a.conversationId])).rows[0].n, 0);
  });

  await t.test('visitor handoff request: ownership, idempotency, AI pause, and closed conversations', async () => {
    const v = await newVisitor();
    const intruder = await newVisitor();

    assert.equal(errorCode(await intruder.handoff({}, v.conversationId)), 'CONVERSATION_NOT_FOUND');
    assert.equal(errorCode(await v.handoff({ reason: '' })), 'VALIDATION_ERROR');
    assert.equal(errorCode(await v.handoff({ reason: 'x', urgent: true })), 'VALIDATION_ERROR');

    const requested = await v.handoff({ reason: 'I need to speak to a person' });
    assert.equal(requested.status, 201);
    assert.equal(requested.json.conversation.status, 'pending_human');
    assert.equal(requested.json.handoff.status, 'pending');
    const rows = (await postgresPool.query('SELECT requested_by_actor_type, requested_by_user_id, reason, status FROM conversation_handoffs WHERE conversation_id = $1', [v.conversationId])).rows;
    assert.deepEqual(rows, [{ requested_by_actor_type: 'visitor', requested_by_user_id: null, reason: 'I need to speak to a person', status: 'pending' }]);

    const again = await v.handoff({});
    assert.equal(again.status, 200);
    assert.equal(again.json.created, false);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_handoffs WHERE conversation_id = $1', [v.conversationId])).rows[0].n, 1);

    const callsBefore = respondCalls.length;
    assert.equal(errorCode(await v.turn({ content: 'are you there?' })), 'CONVERSATION_NOT_ACTIVE', 'AI paused');
    assert.equal(respondCalls.length, callsBefore);

    // Staff see it in the operator queue as a visitor-requested handoff.
    const staffView = await call('GET', `/businesses/${bizA}/conversations/${v.conversationId}`, asOpA);
    assert.equal(staffView.json.conversation.status, 'pending_human');

    // A closed conversation cannot be handed off.
    const closed = await newVisitor();
    assert.equal((await call('PATCH', `/businesses/${bizA}/conversations/${closed.conversationId}`, asOpA, { status: 'closed' })).status, 200);
    const refused = await closed.handoff({});
    assert.equal(refused.status, 409);
    assert.equal(errorCode(refused), 'CONVERSATION_CLOSED');
  });

  await t.test('visitor messages during a handoff: no AI call, idempotent, owner-only, and only while a human handles it', async () => {
    const v = await newVisitor();
    const intruder = await newVisitor();

    assert.equal(errorCode(await v.message('hello?', 'm-0')), 'CONVERSATION_NOT_IN_HANDOFF', 'AI mode uses /turns');
    assert.equal(await v.turnCount(), 0, 'refused message used no quota');
    assert.equal((await v.handoff({})).status, 201);

    assert.equal(errorCode(await v.message('hello?')), 'IDEMPOTENCY_KEY_REQUIRED');
    const callsBefore = respondCalls.length;
    const first = await v.message('Is anyone there?', 'm-1');
    assert.equal(first.status, 201);
    assert.deepEqual(Object.keys(first.json).sort(), ['conversationId', 'idempotentReplay', 'message']);
    assert.equal(first.json.message.role, 'user');
    assert.equal(respondCalls.length, callsBefore, 'no AI call');
    const replay = await v.message('Is anyone there?', 'm-1');
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotentReplay, true);
    assert.equal(replay.json.message.id, first.json.message.id);
    assert.equal(await v.turnCount(), 1, 'replay used no quota');
    assert.equal(errorCode(await v.message('Different text', 'm-1')), 'IDEMPOTENCY_KEY_CONFLICT');
    assert.equal(errorCode(await intruder.message('Injected', 'm-x', v.conversationId)), 'CONVERSATION_NOT_FOUND');
    const stored = (await postgresPool.query("SELECT author_user_id FROM conversation_messages WHERE conversation_id = $1 AND idempotency_key = 'm-1'", [v.conversationId])).rows[0];
    assert.equal(stored.author_user_id, null);

    // Operator accepts and replies; the visitor sees the reply and can keep writing.
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${v.conversationId}/handoff/accept`, asOpA, {})).status, 200);
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${v.conversationId}/operator-messages`, asOpA, { content: 'Hi, Priya here.' })).status, 201);
    assert.equal((await v.message('Thanks Priya', 'm-2')).status, 201);
    const history = await v.history();
    assert.deepEqual(history.json.messages.map((m) => [m.role, m.content]), [
      ['user', 'Is anyone there?'], ['operator', 'Hi, Priya here.'], ['user', 'Thanks Priya'],
    ]);
    const staffHistory = await call('GET', `/businesses/${bizA}/conversations/${v.conversationId}/messages`, asOpA);
    assert.deepEqual(staffHistory.json.messages.map((m) => m.content), ['Is anyone there?', 'Hi, Priya here.', 'Thanks Priya']);

    // Back to AI: plain messages are refused again and AI turns work.
    assert.equal((await call('POST', `/businesses/${bizA}/conversations/${v.conversationId}/handoff/return-to-ai`, asOpA, {})).status, 200);
    assert.equal(errorCode(await v.message('still there?', 'm-3')), 'CONVERSATION_NOT_IN_HANDOFF');
    assert.equal((await v.turn({ content: 'what are your hours?' })).status, 201);
  });

  await t.test('handoff messages share the per-session message quota', async () => {
    const v = await newVisitor();
    assert.equal((await v.handoff({})).status, 201);
    for (let i = 1; i <= 6; i += 1) {
      assert.equal((await v.message(`message ${i}`, `q-${i}`)).status, 201, `message ${i}`);
    }
    const over = await v.message('message 7', 'q-7');
    assert.equal(over.status, 429);
    assert.equal(errorCode(over), 'VISITOR_TURN_QUOTA_EXCEEDED');
    assert.equal((await v.message('message 1', 'q-1')).status, 200, 'a replay still works after the quota is used up');
    assert.equal((await postgresPool.query("SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1 AND role = 'user'", [v.conversationId])).rows[0].n, 6);
  });
});
