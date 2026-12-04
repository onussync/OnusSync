// Step 12.01: widget installation configuration and scoped visitor-session API.
// Exit checks: copied installation ID, forged/expired token, conversation ownership, origin,
// quota, and public-knowledge enforcement. Runs against an isolated schema with a mocked AI
// service; skipped unless TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';
import { useLegacyTenantDefaults } from './helpers/legacy-tenant-defaults.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

const SITE_A = 'https://shop-a.example';
const SITE_A2 = 'https://www.shop-a.example';
const SITE_B = 'https://shop-b.example';
const COPYCAT = 'https://copycat.example';
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

test('live widget installations and visitor sessions: origin, token, ownership, quota, and public knowledge', { skip: !databaseUrl, timeout: 90_000 }, async (t) => {
  // --- Mock AI service: records each respond call, including the signed delegation claims.
  const aiCalls = [];
  const aiServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      if (req.url === '/api/v1/internal/respond') {
        const payload = (req.headers.authorization ?? '').split(' ')[1]?.split('.')[1];
        const claims = payload ? JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) : null;
        aiCalls.push({ body, delegation: claims?.delegation });
        const message = body.conversation.userMessage;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          contractVersion: '1.0', requestId: body.requestId, mode: 'gemini', model: 'internal-model-name',
          promptVersion: 'respond-v1', grounded: message.includes('hours'), status: 'completed',
          answer: `Answer to: ${message}`,
          citations: message.includes('hours') ? [{ sourceId: 'doc-public-1', chunkId: 'chunk-internal-1', title: 'Opening hours' }] : [],
          // A misbehaving model proposing a tool: the visitor path must not execute it.
          toolProposals: message.includes('human')
            ? [{ toolName: 'request_human_handoff', argumentsJson: JSON.stringify({ reason: 'Visitor asked' }) }]
            : [],
          usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18, latencyMs: 5 },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ deleted: true, threadId: 'mock' }));
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => aiServer.close(() => resolve())));

  const schema = `onussync_test_widget_${randomUUID().replaceAll('-', '')}`;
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
    WIDGET_SESSIONS_PER_INSTALLATION_PER_HOUR: '12',
    WIDGET_SESSION_MAX_CONVERSATIONS: '2',
    WIDGET_SESSION_MAX_TURNS: '3',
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

  // --- Two tenants: ownerA + operator in A, ownerB in B.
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
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  }
  // Public widget call: an explicit Origin (as a browser would send) and an optional bearer token.
  const widget = (method, path, { origin, token, idem } = {}, body) => call(method, `/widget${path}`, {
    ...(origin ? { origin } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(idem ? { 'idempotency-key': idem } : {}),
  }, body);
  const errorCode = (res) => res.json?.error?.code;

  async function publishedAssistant(business, headers, overrides) {
    const created = await call('POST', `/businesses/${business}/assistants`, headers, {
      displayName: 'Front Desk', welcomeMessage: 'Hello! How can I help?', systemInstructions: 'SECRET-SYSTEM-PROMPT',
      fallbackMessage: 'Sorry', ...overrides,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const publish = await call('POST', `/businesses/${business}/assistants/${created.json.assistant.id}/versions/${created.json.version.id}/publish`, headers, {});
    assert.equal(publish.status, 200);
    return created.json.assistant.id;
  }

  // Assistant A1 allows staff-only knowledge and tools; the visitor policy must strip both.
  const assistantA1 = await publishedAssistant(bizA, asOwnerA, {
    allowedKnowledgeScopes: ['public', 'staff_only'],
    allowedTools: ['request_human_handoff', 'request_lead_capture'],
  });
  const assistantB1 = await publishedAssistant(bizB, asOwnerB, { allowedKnowledgeScopes: ['public'] });
  const locationA = (await postgresPool.query(
    "INSERT INTO business_locations (business_id, name, timezone) VALUES ($1, 'Back office', 'UTC') RETURNING id", [bizA],
  )).rows[0].id;
  const staffOnlyAssistant = await publishedAssistant(bizA, asOwnerA, { locationId: locationA, allowedKnowledgeScopes: ['staff_only'] });

  async function createInstallation(business, headers, assistantId, allowedOrigins, name = 'Main website') {
    const res = await call('POST', `/businesses/${business}/widget-installations`, headers, { assistantId, name, allowedOrigins });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.installation.id;
  }
  async function bootstrap(installationId, origin = SITE_A) {
    const res = await widget('POST', '/sessions', { origin }, { installationId });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.session.token;
  }
  const sessionIdOf = async (token) => (await postgresPool.query(
    'SELECT id FROM visitor_sessions WHERE token_hash = $1', [sha256(token)],
  )).rows[0].id;
  async function startConversation(token, origin = SITE_A) {
    const res = await widget('POST', '/conversations', { origin, token });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.conversation.id;
  }

  let installationA;

  await t.test('staff installation configuration is owner-managed and tenant-scoped', async () => {
    const created = await call('POST', `/businesses/${bizA}/widget-installations`, asOwnerA, {
      assistantId: assistantA1, name: ' Main website ', allowedOrigins: [`${SITE_A}/`, SITE_A, 'HTTPS://WWW.Shop-A.example'],
    });
    assert.equal(created.status, 201);
    installationA = created.json.installation.id;
    assert.equal(created.json.installation.name, 'Main website');
    assert.deepEqual(created.json.installation.allowedOrigins, [SITE_A, SITE_A2], 'origins normalized and de-duplicated');
    assert.equal(created.json.installation.status, 'active');

    assert.equal(errorCode(await call('POST', `/businesses/${bizA}/widget-installations`, asOpA, {
      assistantId: assistantA1, name: 'x', allowedOrigins: [SITE_A],
    })), 'INSUFFICIENT_PERMISSIONS', 'operators cannot create installations');
    const opList = await call('GET', `/businesses/${bizA}/widget-installations`, asOpA);
    assert.equal(opList.status, 200);
    assert.deepEqual(opList.json.installations.map((i) => i.id), [installationA]);
    assert.equal((await call('PATCH', `/businesses/${bizA}/widget-installations/${installationA}`, asOpA, { name: 'x' })).status, 403);

    // Tenant isolation: B cannot read A's installation or bind A's assistant.
    assert.equal(errorCode(await call('GET', `/businesses/${bizA}/widget-installations`, asOwnerB)), 'TENANT_ACCESS_DENIED');
    assert.equal(errorCode(await call('GET', `/businesses/${bizB}/widget-installations/${installationA}`, asOwnerB)), 'WIDGET_INSTALLATION_NOT_FOUND');
    assert.equal(errorCode(await call('PATCH', `/businesses/${bizB}/widget-installations/${installationA}`, asOwnerB, { status: 'disabled' })), 'WIDGET_INSTALLATION_NOT_FOUND');
    assert.equal(errorCode(await call('POST', `/businesses/${bizB}/widget-installations`, asOwnerB, {
      assistantId: assistantA1, name: 'Stolen', allowedOrigins: [SITE_B],
    })), 'ASSISTANT_NOT_FOUND');

    // Validation and CSRF.
    for (const allowedOrigins of [['https://shop-a.example/path'], ['*'], [], ['https://user:pw@shop-a.example']]) {
      assert.equal(errorCode(await call('POST', `/businesses/${bizA}/widget-installations`, asOwnerA, {
        assistantId: assistantA1, name: 'x', allowedOrigins,
      })), 'VALIDATION_ERROR', JSON.stringify(allowedOrigins));
    }
    assert.equal(errorCode(await call('POST', `/businesses/${bizA}/widget-installations`, { cookie: asOwnerA.cookie }, {
      assistantId: assistantA1, name: 'x', allowedOrigins: [SITE_A],
    })), 'CSRF_TOKEN_INVALID');
    assert.equal((await call('GET', `/businesses/${bizA}/widget-installations`, {})).status, 401);
  });

  await t.test('bootstrap: copied installation ID, missing origin, unknown ID, and visitor-safe profile', async () => {
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: COPYCAT }, { installationId: installationA })), 'WIDGET_ORIGIN_DENIED', 'copied ID on another site');
    assert.equal(errorCode(await widget('POST', '/sessions', {}, { installationId: installationA })), 'WIDGET_ORIGIN_DENIED', 'no Origin header');
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: 'null' }, { installationId: installationA })), 'WIDGET_ORIGIN_DENIED', 'opaque origin');
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: SITE_A }, { installationId: randomUUID() })), 'WIDGET_INSTALLATION_NOT_FOUND');
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: SITE_A }, { installationId: 'nope' })), 'VALIDATION_ERROR');
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: SITE_A }, { installationId: installationA, businessId: bizB })), 'VALIDATION_ERROR');

    const res = await widget('POST', '/sessions', { origin: SITE_A2 }, { installationId: installationA });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), SITE_A2);
    assert.equal(res.headers.get('access-control-allow-credentials'), null, 'credentials never allowed');
    // businessHours and template were added to the public bootstrap after Step 12.01; the
    // secret checks below still cover the whole body.
    assert.deepEqual(Object.keys(res.json).sort(), ['assistant', 'businessHours', 'installationId', 'limits', 'session', 'template']);
    assert.equal(res.json.template, 'system');
    assert.deepEqual(Object.keys(res.json.assistant).sort(), ['description', 'displayName', 'language', 'tone', 'welcomeMessage']);
    assert.equal(res.json.assistant.welcomeMessage, 'Hello! How can I help?');
    assert.deepEqual(res.json.limits, { maxConversations: 2, maxTurns: 3 });
    const raw = JSON.stringify(res.json);
    for (const secret of ['SECRET-SYSTEM-PROMPT', bizA, assistantA1, 'staff_only']) {
      assert.equal(raw.includes(secret), false, `bootstrap must not expose ${secret}`);
    }
    // Only the hash is stored.
    const { token } = res.json.session;
    const stored = await postgresPool.query('SELECT token_hash, origin, business_id FROM visitor_sessions WHERE token_hash = $1', [sha256(token)]);
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].origin, SITE_A2);
    assert.equal(stored.rows[0].business_id, bizA);
    assert.equal((await postgresPool.query('SELECT 1 FROM visitor_sessions WHERE token_hash = $1', [token])).rows.length, 0);
  });

  await t.test('CORS: widget preflight works from any origin without credentials; dashboard CORS unchanged', async () => {
    const preflight = await fetch(`${api}/widget/sessions`, {
      method: 'OPTIONS', headers: { origin: COPYCAT, 'access-control-request-method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), COPYCAT);
    assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
    assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
    assert.equal(errorCode(await call('GET', '/health', { origin: COPYCAT })), 'CORS_ORIGIN_DENIED');
    assert.equal(errorCode(await widget('GET', '/unknown', { origin: SITE_A })), 'NOT_FOUND');
  });

  await t.test('forged, malformed, expired, revoked, and cross-origin tokens are rejected', async () => {
    const token = await bootstrap(installationA);
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A })), 'VISITOR_SESSION_REQUIRED');
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A, token: 'short' })), 'VISITOR_SESSION_REQUIRED');
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A, token: randomBytes(32).toString('base64url') })), 'VISITOR_SESSION_INVALID', 'forged token');
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: COPYCAT, token })), 'WIDGET_ORIGIN_DENIED', 'stolen token on another site');
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A2, token })), 'WIDGET_ORIGIN_DENIED', 'token is bound to its issuing origin');
    assert.equal(errorCode(await widget('POST', '/conversations', { token })), 'WIDGET_ORIGIN_DENIED', 'no Origin header');

    const expired = await bootstrap(installationA);
    await postgresPool.query(
      "UPDATE visitor_sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE token_hash = $1",
      [sha256(expired)],
    );
    const expiredRes = await widget('POST', '/conversations', { origin: SITE_A, token: expired });
    assert.equal(expiredRes.status, 401);
    assert.equal(errorCode(expiredRes), 'VISITOR_SESSION_EXPIRED');

    const revoked = await bootstrap(installationA);
    await postgresPool.query('UPDATE visitor_sessions SET revoked_at = now() WHERE token_hash = $1', [sha256(revoked)]);
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A, token: revoked })), 'VISITOR_SESSION_INVALID');

    assert.equal((await widget('POST', '/conversations', { origin: SITE_A, token })).status, 201, 'the valid token still works');
  });

  let tokenS1;
  let conversationC1;

  await t.test('conversation ownership: only the creating session can read or use a conversation', async () => {
    tokenS1 = await bootstrap(installationA);
    const tokenS2 = await bootstrap(installationA);
    conversationC1 = await startConversation(tokenS1);
    const row = (await postgresPool.query(
      'SELECT business_id, channel, status, created_by_user_id, visitor_session_id, assistant_id FROM conversations WHERE id = $1', [conversationC1],
    )).rows[0];
    assert.deepEqual(row, {
      business_id: bizA, channel: 'visitor', status: 'active', created_by_user_id: null,
      visitor_session_id: await sessionIdOf(tokenS1), assistant_id: assistantA1,
    });

    const own = await widget('GET', `/conversations/${conversationC1}`, { origin: SITE_A, token: tokenS1 });
    assert.equal(own.status, 200);
    assert.deepEqual(Object.keys(own.json.conversation).sort(), ['createdAt', 'id', 'lastMessageAt', 'status']);

    // Another visitor of the same site, guessing or copying the conversation ID.
    for (const [method, path] of [['GET', ''], ['GET', '/messages'], ['POST', '/turns']]) {
      const res = await widget(method, `/conversations/${conversationC1}${path}`, { origin: SITE_A, token: tokenS2 }, method === 'POST' ? { content: 'hi' } : undefined);
      assert.equal(res.status, 404, `${method} ${path} by another session`);
      assert.equal(errorCode(res), 'CONVERSATION_NOT_FOUND');
    }

    // A staff playground conversation and another tenant's visitor conversation are invisible.
    const playground = await call('POST', `/businesses/${bizA}/conversations`, asOpA, { assistantId: assistantA1 });
    assert.equal(playground.status, 201);
    assert.equal((await widget('GET', `/conversations/${playground.json.conversation.id}/messages`, { origin: SITE_A, token: tokenS1 })).status, 404);
    const installationB = await createInstallation(bizB, asOwnerB, assistantB1, [SITE_B]);
    const tokenB = await bootstrap(installationB, SITE_B);
    const conversationB = await startConversation(tokenB, SITE_B);
    assert.equal((await widget('GET', `/conversations/${conversationB}`, { origin: SITE_A, token: tokenS1 })).status, 404);
    assert.equal((await widget('GET', `/conversations/${conversationC1}`, { origin: SITE_B, token: tokenB })).status, 404);
    assert.equal((await widget('GET', `/conversations/${randomUUID()}`, { origin: SITE_A, token: tokenS1 })).status, 404);
    assert.equal(errorCode(await widget('GET', '/conversations/not-a-uuid', { origin: SITE_A, token: tokenS1 })), 'VALIDATION_ERROR');

    // Staff of A see the visitor conversation in their tenant inbox; staff of B do not.
    const staffList = await call('GET', `/businesses/${bizA}/conversations?channel=visitor`, asOpA);
    assert.ok(staffList.json.conversations.some((c) => c.id === conversationC1));
    assert.equal((await call('GET', `/businesses/${bizB}/conversations/${conversationC1}`, asOwnerB)).status, 404);
  });

  await t.test('visitor turns use public knowledge only, never execute tools, and return a visitor-safe body', async () => {
    const sessionS1 = await sessionIdOf(tokenS1);
    aiCalls.length = 0;
    const turn = await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1, idem: 'turn-1' }, { content: 'What are your opening hours?' });
    assert.equal(turn.status, 201, JSON.stringify(turn.json));
    assert.deepEqual(Object.keys(turn.json).sort(), ['actions', 'answer', 'assistantMessage', 'conversationId', 'idempotentReplay', 'userMessage']);
    assert.deepEqual(turn.json.actions, []);
    assert.deepEqual(turn.json.answer, { grounded: true, status: 'completed' });
    assert.deepEqual(turn.json.assistantMessage.citations, [{ sourceId: 'doc-public-1', title: 'Opening hours' }]);
    const raw = JSON.stringify(turn.json);
    for (const hidden of ['internal-model-name', 'chunk-internal-1', 'inputTokens', 'requestId', 'authorUserId', 'metadata', 'toolExecutions']) {
      assert.equal(raw.includes(hidden), false, `turn response must not expose ${hidden}`);
    }

    // What Node.js sent to the AI service, both in the body and in the signed delegation.
    assert.equal(aiCalls.length, 1);
    const [{ body, delegation }] = aiCalls;
    assert.equal(body.scope.channel, 'visitor');
    assert.equal(body.scope.actorType, 'visitor');
    assert.equal(body.scope.actorId, sessionS1);
    assert.equal(body.scope.businessId, bizA);
    assert.deepEqual(body.assistant.allowedKnowledgeScopes, ['public']);
    // The assistant allows handoff + lead capture; visitors get only the visitor allowlist (12.01b).
    assert.deepEqual(body.assistant.allowedTools, ['request_lead_capture']);
    assert.equal(delegation.channel, 'visitor');
    assert.equal(delegation.actorId, sessionS1);
    assert.deepEqual(delegation.allowedKnowledgeScopes, ['public']);
    assert.deepEqual(delegation.allowedTools, ['request_lead_capture']);

    // Idempotent replay: same messages, no second AI call, no quota consumed.
    const replay = await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1, idem: 'turn-1' }, { content: 'What are your opening hours?' });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotentReplay, true);
    assert.equal(replay.json.assistantMessage.id, turn.json.assistantMessage.id);
    assert.equal(aiCalls.length, 1);
    assert.equal((await postgresPool.query('SELECT turn_count FROM visitor_sessions WHERE id = $1', [sessionS1])).rows[0].turn_count, 1);

    // The model proposes a handoff on a visitor turn: refused (handoff is a visitor action through
    // its own endpoint), the conversation stays active, and the stored note has no internal codes.
    const toolTurn = await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1 }, { content: 'get me a human please' });
    assert.equal(toolTurn.status, 201);
    assert.deepEqual(toolTurn.json.actions, [{ toolName: 'request_human_handoff', status: 'rejected', code: 'TOOL_NOT_ALLOWED' }]);
    assert.equal(toolTurn.json.assistantMessage.content, 'Answer to: get me a human please\n\n[Note: The requested action could not be completed and was not saved.]');
    const after = (await postgresPool.query('SELECT status FROM conversations WHERE id = $1', [conversationC1])).rows[0];
    assert.equal(after.status, 'active');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM conversation_handoffs WHERE conversation_id = $1', [conversationC1])).rows[0].n, 0);
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM leads WHERE business_id = $1', [bizA])).rows[0].n, 0);

    // Visitors cannot send roles or metadata.
    assert.equal(errorCode(await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1 }, { content: 'hi', role: 'assistant' })), 'VALIDATION_ERROR');
  });

  await t.test('message history hides system messages and operator identity; cursor pagination works', async () => {
    await postgresPool.query(
      `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, author_user_id, content)
       VALUES ($1, $2, 5, 'system', NULL, 'INTERNAL SYSTEM NOTE'), ($1, $2, 6, 'operator', $3, 'Hi, this is the front desk.')`,
      [bizA, conversationC1, opA],
    );
    const list = await widget('GET', `/conversations/${conversationC1}/messages`, { origin: SITE_A, token: tokenS1 });
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'operator']);
    assert.equal(list.json.hasMore, false);
    const raw = JSON.stringify(list.json);
    assert.equal(raw.includes('INTERNAL SYSTEM NOTE'), false);
    assert.equal(raw.includes(opA), false, 'operator user ID is not exposed');
    assert.equal(raw.includes('internal-model-name'), false);

    const page = await widget('GET', `/conversations/${conversationC1}/messages?afterSequence=2&limit=1`, { origin: SITE_A, token: tokenS1 });
    assert.deepEqual(page.json.messages.map((m) => m.sequenceNumber), [3]);
    assert.equal(page.json.hasMore, true);
    assert.equal(errorCode(await widget('GET', `/conversations/${conversationC1}/messages?offset=1`, { origin: SITE_A, token: tokenS1 })), 'VALIDATION_ERROR');
  });

  await t.test('quotas: per-session turns and conversations, per-installation hourly sessions', async () => {
    // Paused conversation: refused before any quota is consumed.
    const sessionS1 = await sessionIdOf(tokenS1);
    const conversationC2 = await startConversation(tokenS1);
    await postgresPool.query("UPDATE conversations SET status = 'pending_human' WHERE id = $1", [conversationC2]);
    assert.equal(errorCode(await widget('POST', `/conversations/${conversationC2}/turns`, { origin: SITE_A, token: tokenS1 }, { content: 'hello' })), 'CONVERSATION_NOT_ACTIVE');
    assert.equal((await postgresPool.query('SELECT turn_count FROM visitor_sessions WHERE id = $1', [sessionS1])).rows[0].turn_count, 2);

    // Third conversation exceeds WIDGET_SESSION_MAX_CONVERSATIONS=2.
    const third = await widget('POST', '/conversations', { origin: SITE_A, token: tokenS1 });
    assert.equal(third.status, 429);
    assert.equal(errorCode(third), 'VISITOR_CONVERSATION_QUOTA_EXCEEDED');

    // Third turn allowed, fourth exceeds WIDGET_SESSION_MAX_TURNS=3; a replay still works.
    assert.equal((await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1 }, { content: 'one more' })).status, 201);
    const aiCallsBefore = aiCalls.length;
    const over = await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1 }, { content: 'too many' });
    assert.equal(over.status, 429);
    assert.equal(errorCode(over), 'VISITOR_TURN_QUOTA_EXCEEDED');
    assert.equal(aiCalls.length, aiCallsBefore, 'no AI call once the quota is used up');
    assert.equal((await widget('POST', `/conversations/${conversationC1}/turns`, { origin: SITE_A, token: tokenS1, idem: 'turn-1' }, { content: 'What are your opening hours?' })).status, 200);

    // Hourly session quota (12) on a fresh installation; the 13th bootstrap is refused.
    const quotaInstallation = await createInstallation(bizA, asOwnerA, assistantA1, [SITE_A], 'Quota site');
    for (let i = 0; i < 12; i += 1) {
      await bootstrap(quotaInstallation);
    }
    const overQuota = await widget('POST', '/sessions', { origin: SITE_A }, { installationId: quotaInstallation });
    assert.equal(overQuota.status, 429);
    assert.equal(errorCode(overQuota), 'WIDGET_SESSION_QUOTA_EXCEEDED');
    assert.equal(overQuota.headers.get('retry-after'), '60');
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM visitor_sessions WHERE installation_id = $1', [quotaInstallation])).rows[0].n, 12);
  });

  await t.test('public knowledge: staff-only assistants cannot serve visitors at any layer', async () => {
    const staffOnlyInstallation = await createInstallation(bizA, asOwnerA, staffOnlyAssistant, [SITE_A], 'Back office');
    const refused = await widget('POST', '/sessions', { origin: SITE_A }, { installationId: staffOnlyInstallation });
    assert.equal(refused.status, 409);
    assert.equal(errorCode(refused), 'WIDGET_ASSISTANT_UNAVAILABLE');

    // Defense in depth: even a visitor conversation bound to a staff-only version (inserted
    // directly, bypassing the API checks) is refused before the AI service is called.
    const token = await bootstrap(installationA);
    const version = (await postgresPool.query(
      "SELECT id FROM assistant_versions WHERE assistant_id = $1 AND status = 'published'", [staffOnlyAssistant],
    )).rows[0].id;
    const forced = (await postgresPool.query(
      `INSERT INTO conversations (business_id, location_id, assistant_id, assistant_version_id, channel, status, visitor_session_id, retain_until)
       VALUES ($1, $2, $3, $4, 'visitor', 'active', $5, now() + interval '1 day') RETURNING id`,
      [bizA, locationA, staffOnlyAssistant, version, await sessionIdOf(token)],
    )).rows[0].id;
    const callsBefore = aiCalls.length;
    const turn = await widget('POST', `/conversations/${forced}/turns`, { origin: SITE_A, token }, { content: 'hello' });
    assert.equal(turn.status, 409);
    assert.equal(errorCode(turn), 'PUBLIC_KNOWLEDGE_UNAVAILABLE');
    assert.equal(aiCalls.length, callsBefore);

    // The database refuses a session reference on a non-visitor conversation.
    await assert.rejects(
      postgresPool.query("UPDATE conversations SET channel = 'playground' WHERE id = $1", [forced]),
      /conversations_visitor_session_channel_valid/,
    );
  });

  await t.test('origin removal and disabling an installation cut off existing sessions', async () => {
    const token = await bootstrap(installationA, SITE_A);
    const tokenOther = await bootstrap(installationA, SITE_A2);
    assert.equal((await call('PATCH', `/businesses/${bizA}/widget-installations/${installationA}`, asOwnerA, { allowedOrigins: [SITE_A2] })).status, 200);
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A, token })), 'WIDGET_ORIGIN_DENIED');
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: SITE_A }, { installationId: installationA })), 'WIDGET_ORIGIN_DENIED');

    const disabled = await call('PATCH', `/businesses/${bizA}/widget-installations/${installationA}`, asOwnerA, { status: 'disabled' });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.json.installation.status, 'disabled');
    assert.equal(errorCode(await widget('GET', `/conversations/${conversationC1}`, { origin: SITE_A2, token: tokenOther })), 'VISITOR_SESSION_INVALID');
    assert.equal(errorCode(await widget('POST', '/sessions', { origin: SITE_A2 }, { installationId: installationA })), 'WIDGET_INSTALLATION_NOT_FOUND');

    // Re-enabling does not resurrect tokens revoked by the disable.
    assert.equal((await call('PATCH', `/businesses/${bizA}/widget-installations/${installationA}`, asOwnerA, { status: 'active' })).status, 200);
    assert.equal(errorCode(await widget('POST', '/conversations', { origin: SITE_A2, token: tokenOther })), 'VISITOR_SESSION_INVALID');
    assert.equal((await bootstrap(installationA, SITE_A2)).length, 43, 'new sessions work again');
  });

  await t.test('deleting a tenant cascades through installations, sessions, and visitor conversations', async () => {
    const before = (await postgresPool.query(
      `SELECT (SELECT count(*)::int FROM widget_installations WHERE business_id = $1) AS installations,
              (SELECT count(*)::int FROM visitor_sessions WHERE business_id = $1) AS sessions,
              (SELECT count(*)::int FROM conversations WHERE business_id = $1 AND channel = 'visitor') AS conversations`,
      [bizB],
    )).rows[0];
    assert.deepEqual(before, { installations: 1, sessions: 1, conversations: 1 });
    await postgresPool.query('DELETE FROM businesses WHERE id = $1', [bizB]);
    const after = (await postgresPool.query(
      `SELECT (SELECT count(*)::int FROM widget_installations WHERE business_id = $1) AS installations,
              (SELECT count(*)::int FROM visitor_sessions WHERE business_id = $1) AS sessions,
              (SELECT count(*)::int FROM conversations WHERE business_id = $1) AS conversations`,
      [bizB],
    )).rows[0];
    assert.deepEqual(after, { installations: 0, sessions: 0, conversations: 0 });
    assert.ok((await postgresPool.query('SELECT 1 FROM widget_installations WHERE id = $1', [installationA])).rows.length, 'other tenant untouched');
  });
});
