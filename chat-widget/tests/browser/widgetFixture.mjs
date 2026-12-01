// Browser fixture for the chat widget. Loads the BUILT bundle (dist/onussync-widget.js, run
// `npm run build` first) into a synthetic host page at https://shop.example and answers the
// widget API at https://api.onussync.test with a small stateful mock. Both origins are served by
// Playwright request interception; nothing listens on the network.
//
// Uses externally available Playwright Core and Chromium (not project dependencies):
// PLAYWRIGHT_MODULE_PATH=/absolute/path/to/playwright-core/index.mjs
// CHROMIUM_EXECUTABLE_PATH=/absolute/path/to/chrome
import { readFileSync } from 'node:fs';
import { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';

export const HOST = 'https://shop.example';
export const API = 'https://api.onussync.test';
export const INSTALLATION_ID = '11111111-1111-4111-8111-111111111111';
export const TOKEN_PREFIX = 'tok';

const bundle = () => readFileSync(new URL('../../dist/onussync-widget.js', import.meta.url), 'utf8');

// Hostile host styles: everything the page could do to restyle or hide the widget's internals.
const hostPage = (scriptAttributes = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sunrise Hotel</title>
<style>
  * { color: rgb(255, 0, 0) !important; font-size: 40px !important; font-family: serif !important; letter-spacing: 9px !important; }
  button { background: rgb(0, 255, 0) !important; }
  .osw-launcher, .osw-panel { display: none !important; }
  body { text-transform: uppercase; }
</style></head>
<body>
  <h1>Sunrise Hotel</h1>
  <button class="osw-button" id="host-button">Host button</button>
  <p class="osw-text" id="host-text">Host paragraph</p>
  <script src="/onussync-widget.js" data-installation-id="${INSTALLATION_ID}" data-api-base-url="${API}"${scriptAttributes}></script>
</body></html>`;

let browser;

before(async () => {
  if (!process.env.PLAYWRIGHT_MODULE_PATH || !process.env.CHROMIUM_EXECUTABLE_PATH) {
    throw new Error('Set PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH to existing browser tooling.');
  }
  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH, headless: true });
});
after(async () => { await browser?.close(); });

/**
 * Mock of the visitor API. `respond(content, consent)` decides the assistant's answer and actions.
 * Tests can push operator/assistant messages, change the status, or queue failures.
 */
function createMockApi() {
  const state = {
    sessions: [],
    conversations: new Map(),
    requests: [],
    failures: [],
    expiredTokens: new Set(),
    turnDelayMs: 0,
  };
  let tokenCounter = 0;
  let conversationCounter = 0;

  const conversationFor = (id) => state.conversations.get(id);
  const nextSeq = (conversation) => conversation.messages.length + 1;
  const addMessage = (conversation, role, content, citations = []) => {
    const message = { id: `${conversation.id}-m${nextSeq(conversation)}`, sequenceNumber: nextSeq(conversation), role, content, citations, createdAt: new Date().toISOString() };
    conversation.messages.push(message);
    return message;
  };

  function respond(content, consent) {
    if (content.includes('xss')) {
      return {
        answer: '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script> **safe bold** [evil](javascript:window.__pwned=4) [docs](https://docs.example/help)',
        citations: [{ sourceId: 'doc-1', title: '<b onclick="window.__pwned=3">Bold title</b>' }],
        actions: [],
      };
    }
    if (content.includes('hours')) {
      return { answer: 'We are open 9:00–17:00.\nClosed on Sundays.', citations: [{ sourceId: 'doc-hours', title: 'Opening hours' }], actions: [] };
    }
    if (content.includes('call me')) {
      return consent?.scope?.includes('lead_capture')
        ? { answer: 'Thanks, we will call you.', citations: [], actions: [{ toolName: 'request_lead_capture', status: 'executed', resourceType: 'lead' }] }
        : { answer: 'I can ask someone to call you.', citations: [], actions: [{ toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED' }] };
    }
    if (content.includes('book')) {
      return consent?.scope?.includes('appointment_booking')
        ? { answer: 'I have requested 10:00 tomorrow.', citations: [], actions: [{ toolName: 'request_appointment_booking', status: 'executed', resourceType: 'booking_request', bookingStatus: 'pending_approval' }] }
        : { answer: 'I can request 10:00 tomorrow.', citations: [], actions: [{ toolName: 'request_appointment_booking', status: 'rejected', code: 'CONSENT_REQUIRED' }] };
    }
    return { answer: `Answer to: ${content}`, citations: [], actions: [] };
  }

  async function handle(route) {
    const request = route.request();
    const url = new URL(request.url());
    const headers = await request.allHeaders();
    const cors = {
      'access-control-allow-origin': headers.origin ?? '*',
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'Authorization, Content-Type, Idempotency-Key',
      'access-control-expose-headers': 'Retry-After',
      vary: 'Origin',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });

    const body = request.postData() ? JSON.parse(request.postData()) : null;
    const record = { method: request.method(), path: url.pathname, url: request.url(), headers, body };
    state.requests.push(record);
    const reply = (status, json) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(json) });
    const fail = (status, code) => reply(status, { error: { code, message: 'mock failure' } });

    const queued = state.failures.findIndex((failure) => url.pathname.endsWith(failure.pathSuffix) && failure.method === request.method());
    if (queued >= 0) {
      const [failure] = state.failures.splice(queued, 1);
      return fail(failure.status, failure.code);
    }

    const path = url.pathname.replace('/api/v1/widget', '');
    if (path === '/sessions' && request.method() === 'POST') {
      const token = `${TOKEN_PREFIX}${String(++tokenCounter).padStart(40, '0')}`;
      state.sessions.push({ token, installationId: body?.installationId, origin: headers.origin });
      return reply(201, {
        session: { token, tokenType: 'Bearer', expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() },
        installationId: body?.installationId,
        assistant: { displayName: 'Sunrise Front Desk', description: null, welcomeMessage: 'Hello! Ask me about the hotel.', language: 'en', tone: 'friendly' },
        limits: { maxConversations: 3, maxTurns: 30 },
      });
    }

    const token = (headers.authorization ?? '').replace(/^Bearer /, '');
    const session = state.sessions.find((candidate) => candidate.token === token);
    if (!session) return fail(401, 'VISITOR_SESSION_INVALID');
    if (state.expiredTokens.has(token)) return fail(401, 'VISITOR_SESSION_EXPIRED');

    if (path === '/conversations' && request.method() === 'POST') {
      const conversation = { id: `conv-${++conversationCounter}`, status: 'active', token, messages: [] };
      state.conversations.set(conversation.id, conversation);
      return reply(201, { conversation: { id: conversation.id, status: 'active', createdAt: new Date().toISOString(), lastMessageAt: null } });
    }

    const match = /^\/conversations\/([^/]+)(\/[a-z]+)?$/.exec(path);
    const conversation = match ? conversationFor(decodeURIComponent(match[1])) : null;
    if (!conversation || conversation.token !== token) return fail(404, 'CONVERSATION_NOT_FOUND');
    const action = match[2] ?? '';
    const summary = () => ({ conversation: { id: conversation.id, status: conversation.status, createdAt: new Date().toISOString(), lastMessageAt: null } });

    if (action === '' && request.method() === 'GET') return reply(200, summary());
    if (action === '/messages' && request.method() === 'GET') {
      const after = Number(url.searchParams.get('afterSequence') ?? 0);
      return reply(200, { conversationId: conversation.id, messages: conversation.messages.filter((m) => m.sequenceNumber > after), hasMore: false });
    }
    if (action === '/turns') {
      if (conversation.status !== 'active') return fail(409, 'CONVERSATION_NOT_ACTIVE');
      if (state.turnDelayMs) await new Promise((resolve) => setTimeout(resolve, state.turnDelayMs));
      const existing = conversation.messages.find((m) => m.idempotencyKey === headers['idempotency-key']);
      if (existing) {
        const index = conversation.messages.indexOf(existing);
        return reply(200, { conversationId: conversation.id, userMessage: existing, assistantMessage: conversation.messages[index + 1], answer: { grounded: true, status: 'completed' }, actions: [], idempotentReplay: true });
      }
      const result = respond(body.content, body.consent);
      const userMessage = addMessage(conversation, 'user', body.content);
      userMessage.idempotencyKey = headers['idempotency-key'];
      const assistantMessage = addMessage(conversation, 'assistant', result.answer, result.citations);
      return reply(201, { conversationId: conversation.id, userMessage, assistantMessage, answer: { grounded: result.citations.length > 0, status: 'completed' }, actions: result.actions, idempotentReplay: false });
    }
    if (action === '/messages' && request.method() === 'POST') {
      if (conversation.status !== 'pending_human' && conversation.status !== 'human_active') return fail(409, 'CONVERSATION_NOT_IN_HANDOFF');
      const message = addMessage(conversation, 'user', body.content);
      return reply(201, { conversationId: conversation.id, message, idempotentReplay: false });
    }
    if (action === '/handoff') {
      const created = conversation.status === 'active';
      if (conversation.status === 'closed') return fail(409, 'CONVERSATION_CLOSED');
      if (created) conversation.status = 'pending_human';
      return reply(created ? 201 : 200, { ...summary(), handoff: { status: 'pending', createdAt: new Date().toISOString() }, created });
    }
    return fail(404, 'NOT_FOUND');
  }

  return {
    state,
    handle,
    conversation: (index = 0) => [...state.conversations.values()][index],
    addMessage,
    requestsTo: (suffix, method = 'POST') => state.requests.filter((r) => r.method === method && r.path.endsWith(suffix)),
  };
}

/**
 * Open the host page with the widget. Returns the page, the mock API, captured console output,
 * and helpers. `options.clock` installs Playwright's fake clock (for polling intervals);
 * `options.scriptAttributes` adds raw attributes to the embed script tag (e.g. ' data-accent-color="#7c3aed"').
 */
export async function widgetPage(t, options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 800 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const consoleLines = [];
  page.on('console', (message) => consoleLines.push(message.text()));
  page.on('pageerror', (error) => consoleLines.push(`pageerror: ${error.message}`));

  if (options.clock) await page.clock.install();

  const api = options.api ?? createMockApi();
  await page.route(`${API}/**`, (route) => api.handle(route));
  await page.route(`${HOST}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/onussync-widget.js') return route.fulfill({ contentType: 'text/javascript', body: bundle() });
    return route.fulfill({ contentType: 'text/html', body: hostPage(options.scriptAttributes) });
  });

  await page.goto(`${HOST}/`);
  await page.locator('onussync-chat-widget').waitFor({ state: 'attached' });

  const widget = page.locator('onussync-chat-widget');
  return {
    page,
    api,
    context,
    consoleLines,
    widget,
    launcher: widget.locator('.osw-launcher'),
    input: widget.getByRole('textbox', { name: 'Message' }),
    log: widget.getByRole('log', { name: 'Conversation' }),
    /** Element focused inside the widget's shadow root (by accessible label or text). */
    activeInWidget: () => page.evaluate(() => {
      const element = document.querySelector('onussync-chat-widget')?.shadowRoot?.activeElement;
      return element ? element.getAttribute('aria-label') || element.id || element.textContent?.trim() : null;
    }),
    async open() {
      await widget.locator('.osw-launcher').click();
      await widget.getByRole('textbox', { name: 'Message' }).waitFor();
    },
    async send(text) {
      await widget.getByRole('textbox', { name: 'Message' }).fill(text);
      await widget.getByRole('textbox', { name: 'Message' }).press('Enter');
    },
  };
}

export { createMockApi };
