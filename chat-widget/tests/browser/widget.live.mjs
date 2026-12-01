// Explicit live smoke test: built widget bundle + compiled Express API (backend/dist) + isolated
// PostgreSQL schema + mocked AI service + real Chromium. Verifies that the widget and the real
// /api/v1/widget contract agree. Never touches existing businesses or accounts.
// Requires TEST_DATABASE_URL, PLAYWRIGHT_MODULE_PATH, CHROMIUM_EXECUTABLE_PATH, a built widget
// (`npm run build`), and a built backend (`cd ../backend && npm run build`).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const HOST = 'http://shop.example';
// Opt-in progress output for diagnosing a hang: WIDGET_LIVE_DEBUG=1.
const step = (label) => { if (process.env.WIDGET_LIVE_DEBUG) process.stderr.write(`[widget.live] ${label}\n`); };

test('live widget: bootstrap, grounded answer, consented lead, handoff with operator reply, and session renewal', { timeout: 90_000 }, async (t) => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must explicitly enable the live test');
  assert.ok(process.env.PLAYWRIGHT_MODULE_PATH && process.env.CHROMIUM_EXECUTABLE_PATH, 'Existing Playwright Core and Chromium are required');

  // --- Mocked AI service (the only fake part).
  const aiServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const message = body.conversation?.userMessage ?? '';
      const hours = message.includes('hours');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        contractVersion: '1.0', requestId: body.requestId, mode: 'gemini', model: 'mock-model', promptVersion: 'respond-v1',
        grounded: hours, status: 'completed',
        answer: hours ? 'We are open from 9:00 to 17:00.' : `Answer to: ${message}`,
        citations: hours ? [{ sourceId: 'doc-hours', chunkId: 'chunk-1', title: 'Opening hours' }] : [],
        toolProposals: message.includes('call me')
          ? [{ toolName: 'request_lead_capture', argumentsJson: JSON.stringify({ contact_name: 'Ana Visitor', contact_email: 'ana@example.com', consent_granted: true }) }]
          : [],
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, latencyMs: 1 },
      }));
    });
  }).listen(0, '127.0.0.1');
  await once(aiServer, 'listening');
  t.after(() => new Promise((resolve) => { aiServer.closeAllConnections(); aiServer.close(() => resolve()); }));

  step('backend');
  // --- Compiled backend on an isolated schema.
  const requireBackend = createRequire(new URL('../../../backend/package.json', import.meta.url));
  const { Pool } = requireBackend('pg');
  const observer = new Pool({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 2000 });
  const schema = `onussync_widget_live_${randomUUID().replaceAll('-', '')}`;
  let closeDatabasePool;
  t.after(async () => {
    try {
      await closeDatabasePool?.();
      await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally { await observer.end(); }
  });
  await observer.query(`CREATE SCHEMA "${schema}"`);
  const scopedUrl = new URL(process.env.TEST_DATABASE_URL);
  scopedUrl.searchParams.set('options', `-c search_path=${schema},pg_catalog`);
  Object.assign(process.env, {
    NODE_ENV: 'test', PORT: '3000', CORS_ORIGIN: 'http://localhost:5173', REDIS_ENABLED: 'false',
    DATABASE_URL: scopedUrl.href,
    AI_SERVICE_URL: `http://127.0.0.1:${aiServer.address().port}`, AI_SERVICE_TIMEOUT_MS: '5000',
    AI_INTERNAL_AUTH_SECRET: randomUUID() + randomUUID(),
  });
  const backend = (path) => new URL(`../../../backend/dist/${path}`, import.meta.url);
  const database = await import(backend('integrations/database/postgres.js'));
  closeDatabasePool = database.closeDatabasePool;
  const { postgresPool } = database;
  await (await import(backend('integrations/database/migrations.js'))).runMigrations();
  const { hashPassword } = await import(backend('utils/password.js'));
  const { app } = await import(backend('app.js'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  // Force-close keep-alive connections held by the browser so a failure cannot hang cleanup.
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  step('seed');
  // --- Tenant, staff owner, published assistant (lead tool allowed), and installation.
  const businessId = (await postgresPool.query("INSERT INTO businesses (name) VALUES ('Widget Live Hotel') RETURNING id")).rows[0].id;
  const password = `${randomUUID()}-Live`;
  const ownerId = (await postgresPool.query("INSERT INTO users (email, display_name) VALUES ('widget-live-owner@example.test', 'Priya') RETURNING id")).rows[0].id;
  await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [ownerId, await hashPassword(password)]);
  await postgresPool.query("INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner')", [businessId, ownerId]);
  const login = await fetch(`${apiUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'widget-live-owner@example.test', password }) });
  assert.equal(login.status, 200);
  const cookies = login.headers.getSetCookie();
  const staff = {
    cookie: cookies.map((c) => c.split(';')[0]).join('; '),
    'x-csrf-token': decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]),
  };
  const staffCall = async (method, path, body) => {
    const res = await fetch(`${apiUrl}/api/v1/businesses/${businessId}${path}`, { method, headers: { 'content-type': 'application/json', ...staff }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json() };
  };
  const assistant = await staffCall('POST', '/assistants', {
    displayName: 'Sunrise Front Desk', welcomeMessage: 'Welcome to Sunrise Hotel!', systemInstructions: 'Help guests', fallbackMessage: 'Sorry',
    allowedKnowledgeScopes: ['public'], allowedTools: ['request_lead_capture'],
  });
  assert.equal(assistant.status, 201);
  assert.equal((await staffCall('POST', `/assistants/${assistant.json.assistant.id}/versions/${assistant.json.version.id}/publish`, {})).status, 200);
  const installation = await staffCall('POST', '/widget-installations', { assistantId: assistant.json.assistant.id, name: 'Main site', allowedOrigins: [HOST] });
  assert.equal(installation.status, 201);
  const installationId = installation.json.installation.id;

  step('browser');
  // --- Real browser, synthetic host page (served by interception), real API over the network.
  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
  // Test-only: the synthetic public host page calls the API on 127.0.0.1, which Chromium's
  // Private/Local Network Access rules block. A deployed API is public, so this does not apply.
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    headless: true,
    args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests'],
  });
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(10_000);
  const consoleLines = [];
  page.on('console', (message) => consoleLines.push(message.text()));
  page.on('response', (response) => {
    // Status and path only: response bodies contain the visitor token.
    if (response.url().startsWith(apiUrl)) step(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on('pageerror', (error) => step(`pageerror: ${error.message}`));
  page.on('console', (message) => step(`console: ${message.text().slice(0, 200)}`));
  page.on('request', (request) => step(`request ${request.method()} ${request.url().slice(0, 90)}`));
  page.on('requestfailed', (request) => step(`request failed: ${request.method()} ${new URL(request.url()).pathname} ${request.failure()?.errorText}`));
  const bundle = readFileSync(new URL('../../dist/onussync-widget.js', import.meta.url), 'utf8');
  await page.route(`${HOST}/**`, (route) => new URL(route.request().url()).pathname === '/onussync-widget.js'
    ? route.fulfill({ contentType: 'text/javascript', body: bundle })
    : route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><body><h1>Sunrise Hotel</h1><script src="/onussync-widget.js" data-installation-id="${installationId}" data-api-base-url="${apiUrl}"></script></body></html>` }));
  await page.goto(`${HOST}/`);
  step('host page loaded');

  const widget = page.locator('onussync-chat-widget');
  const log = widget.getByRole('log', { name: 'Conversation' });
  const input = widget.getByRole('textbox', { name: 'Message' });
  const send = async (text) => { await input.fill(text); await input.press('Enter'); };

  await widget.getByRole('button', { name: 'Chat with us' }).click();
  await log.getByText('Welcome to Sunrise Hotel!').waitFor();
  // This host page declares no charset and is served over plain HTTP (no crypto.randomUUID):
  // the ASCII-only bundle still renders non-ASCII text correctly, and sending works.
  assert.equal(await widget.getByRole('button', { name: 'Close chat' }).textContent(), '\u00d7');

  step('hours');
  await send('What are your hours?');
  await log.getByText('We are open from 9:00 to 17:00.').waitFor();
  await log.getByRole('list', { name: 'Sources' }).getByText('Opening hours').waitFor();

  step('lead');
  // Consented lead capture.
  await send('please call me');
  const consent = widget.getByRole('group', { name: 'Share your contact details?' });
  const shownText = await consent.getByTestId('consent-text').textContent();
  await consent.getByRole('button', { name: 'I agree' }).click();
  await log.getByText('Your contact details were shared with the business.').waitFor();
  const leads = (await postgresPool.query('SELECT consent_text, created_by_user_id FROM leads WHERE business_id = $1', [businessId])).rows;
  assert.deepEqual(leads, [{ consent_text: shownText, created_by_user_id: null }]);

  step('handoff');
  // Handoff and an operator reply through the real staff API, picked up by polling.
  await widget.getByRole('button', { name: 'Talk to a person' }).click();
  await widget.getByRole('status').getByText(/Waiting for a team member/).waitFor();
  await send('Can I get a late checkout?');
  await log.getByText('Can I get a late checkout?').waitFor();
  const [conversation] = (await postgresPool.query("SELECT id, status FROM conversations WHERE business_id = $1 AND channel = 'visitor'", [businessId])).rows;
  assert.equal(conversation.status, 'pending_human');
  assert.equal((await staffCall('POST', `/conversations/${conversation.id}/handoff/accept`, {})).status, 200);
  assert.equal((await staffCall('POST', `/conversations/${conversation.id}/operator-messages`, { content: 'Yes, until 1 pm. Priya' })).status, 201);
  await log.locator('[data-role="operator"]').getByText('Yes, until 1 pm. Priya').waitFor({ timeout: 15_000 });
  await widget.getByRole('status').getByText('You are chatting with a team member.').waitFor();
  const staffHistory = await staffCall('GET', `/conversations/${conversation.id}/messages`);
  assert.ok(staffHistory.json.messages.some((m) => m.role === 'user' && m.content === 'Can I get a late checkout?'));

  step('expiry');
  // Session expiry on the server: the widget renews once and continues in a new conversation.
  await postgresPool.query("UPDATE visitor_sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE business_id = $1", [businessId]);
  await send('Is the pool open?');
  await log.getByText('Answer to: Is the pool open?').waitFor({ timeout: 15_000 });
  await widget.getByText(/previous chat session expired/).waitFor();
  assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM visitor_sessions WHERE business_id = $1', [businessId])).rows[0].n, 2);

  const tokens = (await postgresPool.query('SELECT token_hash FROM visitor_sessions WHERE business_id = $1', [businessId])).rows.map((r) => r.token_hash);
  assert.equal(tokens.every((hash) => /^[0-9a-f]{64}$/.test(hash)), true);
  assert.equal(consoleLines.some((line) => /tok|Bearer/i.test(line)), false, 'nothing token-like in the console');
});
