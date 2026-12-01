// Step 11.03: grounded staff playground, operator approval/handoff UI, and tenant analytics,
// against mocked Node.js API responses. Requires PLAYWRIGHT_MODULE_PATH and
// CHROMIUM_EXECUTABLE_PATH; see helpers/dashboardFixture.mjs.
// The dev server runs React StrictMode (mount effects run twice), so every mock below answers
// from mutable server state or flags, never from "the Nth call", and only POSTs are counted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseUrl, fixture, memberships } from './helpers/dashboardFixture.mjs';

const T0 = '2026-11-27T10:00:00.000Z';
const apiError = (code, message) => ({ error: { code, message } });
const version = { id: 'v', assistantId: 'a', businessId: 'business-a', versionNumber: 1, status: 'published', publishedAt: '2026-11-27', createdAt: '2026-11-27', updatedAt: '2026-11-27', displayName: 'Grounded Assistant', description: null, systemInstructions: 'Help', language: 'en', tone: 'professional', welcomeMessage: 'Hi', fallbackMessage: 'Contact us', modelSettings: { temperature: 0.2, maxOutputTokens: 128, maxContextMessages: 10 }, allowedTools: [], allowedKnowledgeScopes: ['public'], knowledgeLocationScope: 'business_wide', knowledgeLocationIds: [] };
const TRACE_ID = '3f1c2a7e-1111-4222-8333-444455556666';
const SECRET_SOURCE_TEXT = 'INTERNAL SOURCE BODY: staff discount code 9911';

const msg = (sequenceNumber, role, content, metadata = {}, businessId = 'business-a') => ({
  id: `msg-${sequenceNumber}`, businessId, conversationId: 'c', sequenceNumber, role, content, createdAt: T0, metadata,
});

function conversationRecord(state) {
  return {
    id: 'c', businessId: 'business-a', assistantId: 'a', assistantVersionId: 'v', channel: 'playground', locationId: null,
    status: state.status, assignedOperatorUserId: state.assignedOperatorUserId ?? null, handoffReason: state.handoffReason ?? null,
    messageCount: state.messages.length, createdAt: '2026-11-27', updatedAt: '2026-11-27',
  };
}

// Mocked playground backend. `state` is the server's truth; handlers mutate it like the API would.
function playgroundApi(state, posts) {
  return ({ route, path, method, send }) => {
    if (path === '/businesses/business-a/assistants') return send({ businessId: 'business-a', assistants: [{ id: 'a', businessId: 'business-a', scope: 'business', locationId: null, draftVersion: null, publishedVersion: version }] });
    if (path === '/businesses/business-a/assistants/a/versions') return send({ businessId: 'business-a', assistantId: 'a', versions: [version] });
    if (path === '/businesses/business-a/approvals') {
      if (state.approvalsFail) return send(apiError('INTERNAL_ERROR', 'Approvals unavailable.'), 500);
      return send({ approvals: state.pendingApprovals ?? [], total: (state.pendingApprovals ?? []).length });
    }
    if (path === '/businesses/business-a/conversations') return send({ businessId: 'business-a', conversations: [conversationRecord(state)], pagination: { limit: 20, offset: 0, total: 1, hasMore: false } });
    if (path === '/businesses/business-a/conversations/c' && method === 'GET') return send({ businessId: 'business-a', conversation: conversationRecord(state) });
    if (path === '/businesses/business-a/conversations/c/messages') return send({ businessId: 'business-a', conversationId: 'c', messages: state.messages, pagination: { limit: 100, offset: 0, total: state.messages.length, hasMore: false } });
    if (path.startsWith('/businesses/business-a/conversations/c/') && method === 'POST') {
      posts.push({ path, headers: route.request().headers(), body: route.request().postData() });
      if (state.onPost) {
        const handled = state.onPost(path, send);
        if (handled !== undefined) return handled;
      }
    }
    return undefined;
  };
}

async function openPlayground(t, state, options = {}) {
  const posts = [];
  const result = await fixture(t, { ...options, api: playgroundApi(state, posts) });
  await result.page.goto(`${baseUrl}/conversations?workspace=business-a&conversation=c`);
  await result.page.locator('.conversation-ai-state').waitFor();
  return { ...result, posts };
}

const aiState = (page) => page.locator('.conversation-ai-state').getAttribute('data-ai-state');
const statusOptions = (page) => page.locator('#conversation-status option').evaluateAll((options) => options.map((o) => o.value));

// ---------- A. Grounded staff playground ----------

test('grounded answers list their sources and trace reference; source text and unsafe values never render', async (t) => {
  const state = {
    status: 'active',
    messages: [
      msg(1, 'user', 'What is the cancellation policy?'),
      msg(2, 'assistant', 'Cancel at least 24 hours ahead.', {
        mode: 'gemini', model: 'test-model', aiStatus: 'completed', grounded: true, requestId: TRACE_ID, inputTokens: 40, outputTokens: 12, totalTokens: 52, latencyMs: 640,
        citationsJson: JSON.stringify([
          { sourceId: 'doc-1', chunkId: 'chunk-aaaa1111', title: 'Cancellation policy', text: SECRET_SOURCE_TEXT, businessId: 'business-b' },
          { sourceId: 'doc-2', chunkId: 'chunk-bbbb2222', title: 'Opening hours' },
        ]),
      }),
      msg(3, 'user', 'Do you sell gift cards?'),
      msg(4, 'assistant', 'I do not have approved information about that.', { mode: 'gemini', aiStatus: 'abstained', grounded: false, requestId: 'req-abstain-01' }),
      msg(5, 'assistant', 'Answer whose citation data is corrupted.', { aiStatus: 'completed', grounded: true, citationsJson: '{broken', requestId: 'contains spaces and a@b.test' }),
    ],
  };
  const { page } = await openPlayground(t, state);
  const grounded = page.locator('[data-response-state="grounded"]').first();
  await grounded.getByText('Grounded', { exact: true }).waitFor();
  const sources = grounded.getByRole('list', { name: 'Sources' });
  assert.deepEqual(await sources.locator('li .message-sources__name').allTextContents(), ['Cancellation policy', 'Opening hours']);
  await grounded.getByText('Response details', { exact: true }).click();
  assert.equal(await grounded.locator('.message-details code').textContent(), TRACE_ID);

  const abstained = page.locator('[data-response-state="abstained"]');
  await abstained.getByText('Abstained', { exact: true }).waitFor();
  assert.match(await abstained.textContent(), /declined to answer/);
  assert.equal(await abstained.getByRole('list', { name: 'Sources' }).count(), 0);

  const corrupted = page.locator('[data-response-state="grounded"]').nth(1);
  await corrupted.getByText('Sources unavailable for this response.', { exact: true }).waitFor();
  await corrupted.getByText('Response details', { exact: true }).click();
  assert.match(await corrupted.locator('.message-details').textContent(), /Trace referenceUnavailable/);

  const body = await page.locator('body').innerText();
  assert.ok(!body.includes(SECRET_SOURCE_TEXT), 'retrieved source text is never rendered');
  assert.ok(!body.includes('business-b'), 'foreign tenant identifiers from citation payloads are not rendered');
  assert.ok(!body.includes('a@b.test'), 'a non-identifier trace value is not rendered');
  assert.equal(await page.locator('a[href*="doc-1"]').count(), 0, 'no links to source documents');
});

test('a message list containing another tenant\'s message is rejected without rendering it', async (t) => {
  const state = { status: 'active', messages: [msg(1, 'user', 'Foreign tenant question', {}, 'business-b')] };
  const posts = [];
  const { page } = await fixture(t, { api: playgroundApi(state, posts) });
  await page.goto(`${baseUrl}/conversations?workspace=business-a&conversation=c`);
  await page.getByRole('alert').filter({ hasText: 'The conversation response could not be verified.' }).waitFor();
  assert.equal(await page.getByText('Foreign tenant question', { exact: true }).count(), 0);
  assert.equal(await page.locator('.conversation-ai-state').count(), 0, 'no AI state is shown without a verified conversation');
});

test('AI-unavailable and failed turns are labelled differently and keep the unsent message', async (t) => {
  const state = { status: 'active', messages: [], failure: 'unavailable' };
  state.onPost = (path, send) => {
    if (!path.endsWith('/turns')) return undefined;
    return state.failure === 'unavailable'
      ? send(apiError('AI_SERVICE_UNAVAILABLE', 'AI service is unavailable.'), 503)
      : send(apiError('AI_SERVICE_INVALID_RESPONSE', 'AI service returned an invalid response.'), 502);
  };
  const { page, posts } = await openPlayground(t, state);
  await page.getByLabel('Message to assistant').fill('Keep this question');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'Conversation request failed' });
  await alert.getByText('AI response unavailable.', { exact: true }).waitFor();
  assert.match(await alert.textContent(), /Nothing was saved/);
  assert.equal(await page.getByLabel('Message to assistant').inputValue(), 'Keep this question');

  state.failure = 'invalid';
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await alert.getByText('AI response failed.', { exact: true }).waitFor();
  const turns = posts.filter((p) => p.path.endsWith('/turns'));
  assert.equal(turns.length, 2);
  assert.equal(turns[0].headers['idempotency-key'], turns[1].headers['idempotency-key'], 'retry reuses the logical request key');
  assert.equal(await page.locator('.conversation-bubble').count(), 0, 'nothing is shown as persisted');
});

// ---------- C. Human handoff and AI pause ----------

test('handoff pauses AI, accept and return-to-AI follow the backend, and the selector cannot skip handoff', async (t) => {
  const state = { status: 'pending_human', handoffReason: 'Customer asked for a person', messages: [msg(1, 'user', 'I want a human')] };
  state.onPost = (path, send) => {
    if (path.endsWith('/handoff/accept')) {
      Object.assign(state, { status: 'human_active', assignedOperatorUserId: 'user-a' });
      return send({ businessId: 'business-a', conversation: conversationRecord(state), handoff: { id: 'h1', status: 'accepted' } });
    }
    if (path.endsWith('/handoff/return-to-ai')) {
      Object.assign(state, { status: 'active', assignedOperatorUserId: null, handoffReason: null });
      return send({ businessId: 'business-a', conversation: conversationRecord(state) });
    }
    return undefined;
  };
  const { page, posts } = await openPlayground(t, state);
  assert.equal(await aiState(page), 'paused_handoff');
  await page.getByText('AI paused · human handoff', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Message to assistant').isDisabled(), true);
  assert.deepEqual(await statusOptions(page), ['pending_human', 'closed'], '"active" is reachable only through Return to AI');

  await page.getByRole('button', { name: 'Accept Handoff', exact: true }).click();
  await page.getByText('Human operator active', { exact: true }).waitFor();
  assert.equal(await aiState(page), 'paused_handoff');
  assert.match(await page.locator('.conversation-controls').textContent(), /Assigned operator: You/);

  await page.getByRole('button', { name: 'Return to AI', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Return to AI', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.conversation-ai-state')?.getAttribute('data-ai-state') === 'active');
  assert.equal(await page.getByLabel('Message to assistant').isDisabled(), false);
  assert.deepEqual(posts.map((p) => p.path.split('/').slice(-2).join('/')), ['handoff/accept', 'handoff/return-to-ai']);
});

test('a handoff conflict reloads backend state; an operator cannot return another operator\'s conversation', async (t) => {
  const state = { status: 'pending_human', handoffReason: 'Billing question', messages: [] };
  state.onPost = (path, send) => {
    if (!path.endsWith('/handoff/accept')) return undefined;
    // Someone else accepted first: the server state moved on before this request arrived.
    Object.assign(state, { status: 'human_active', assignedOperatorUserId: 'user-b' });
    return send(apiError('HANDOFF_ALREADY_ACCEPTED', 'Conversation handoff has already been accepted by an operator.'), 409);
  };
  const { page } = await openPlayground(t, state, { businesses: [{ ...memberships[0], role: 'operator' }] });
  await page.getByRole('button', { name: 'Accept Handoff', exact: true }).click();
  await page.getByText(/Another operator already accepted this handoff/).waitFor();
  await page.getByText('Human operator active', { exact: true }).waitFor();
  assert.match(await page.locator('.conversation-controls').textContent(), /Assigned operator: user-b/);
  assert.equal(await page.getByRole('button', { name: 'Return to AI', exact: true }).isDisabled(), true);
  assert.equal(await page.getByLabel('Operator message').isDisabled(), true);
  assert.equal(await page.locator('#conversation-status').isDisabled(), true, 'only the assigned operator or an owner can close it');
  assert.equal(await aiState(page), 'paused_handoff', 'AI is never shown as active while a human owns the conversation');
});

test('a pending approval pauses AI turns; an unverifiable approval list is reported, not hidden', async (t) => {
  const pending = { id: 'app-1', businessId: 'business-a', locationId: null, conversationId: 'c', actionType: 'confirm_booking', targetResourceType: 'booking_request', targetResourceId: 'book-1', actionVersion: 1, argumentHash: 'a'.repeat(64), status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z', requestedByUserId: null, decidedByUserId: null, decidedAt: null, decisionReason: null, threadId: 't', workflowRunId: 'r', interruptId: 'i', resumeStatus: 'pending', resumedMessageId: null, createdAt: T0, updatedAt: T0 };
  const state = { status: 'active', messages: [], pendingApprovals: [pending] };
  const { page } = await openPlayground(t, state);
  assert.equal(await aiState(page), 'paused_approval');
  await page.getByRole('link', { name: 'Review & decide approval' }).waitFor();
  assert.equal(await page.getByLabel('Message to assistant').isDisabled(), true);

  state.pendingApprovals = [];
  state.approvalsFail = true;
  // Refresh remounts the selected thread, which reloads its pending approvals.
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByText('Approval status could not be verified', { exact: true }).waitFor();
});

// ---------- B. Operator approval workflow ----------

const booking = (status) => ({ id: 'book-1', businessId: 'business-a', locationId: null, resourceId: 'res-1', slotId: 'slot-1', leadId: null, conversationId: 'c', customerName: 'Riya Synthetic', customerEmail: 'riya@example.test', customerPhone: null, notes: null, consentGranted: true, status, createdAt: T0, updatedAt: T0 });
const approvalRecord = (id, status, extra = {}) => ({ id, businessId: 'business-a', locationId: null, conversationId: 'c', actionType: 'confirm_booking', targetResourceType: 'booking_request', targetResourceId: 'book-1', actionVersion: 1, argumentHash: 'a'.repeat(64), status, expiresAt: '2099-01-01T00:00:00.000Z', requestedByUserId: null, decidedByUserId: null, decidedAt: null, decisionReason: null, threadId: 't', workflowRunId: 'r', interruptId: 'i', resumeStatus: status === 'pending' ? 'pending' : 'completed', resumedMessageId: null, createdAt: T0, updatedAt: T0, ...extra });

function approvalsApi(server, posts) {
  return ({ route, path, method, send }) => {
    if (path === '/businesses/business-a/approvals') {
      if (server.listError) return send(...server.listError);
      return send({ approvals: server.approvals, total: server.approvals.length });
    }
    const detail = path.match(/^\/businesses\/business-a\/approvals\/([^/]+)$/);
    if (detail) {
      const approval = server.approvals.find((a) => a.id === detail[1]);
      return approval ? send({ approval, auditEvents: [] }) : send(apiError('APPROVAL_NOT_FOUND', 'Approval request not found.'), 404);
    }
    const action = path.match(/^\/businesses\/business-a\/approvals\/([^/]+)\/(approve|reject)$/);
    if (action && method === 'POST') {
      posts.push({ action: action[2], headers: route.request().headers(), body: route.request().postData() });
      return server.decide(action[1], action[2], send);
    }
    if (path === '/businesses/business-a/appointments/bookings') return send({ businessId: 'business-a', bookingRequests: [booking(server.bookingStatus ?? 'pending_approval')] });
    if (path === '/businesses/business-a/appointments/slots') return send({ businessId: 'business-a', slots: [{ id: 'slot-1', businessId: 'business-a', locationId: null, resourceId: 'res-1', startsAt: '2030-01-02T10:00:00.000Z', endsAt: '2030-01-02T10:30:00.000Z', capacity: 2, confirmedCount: 0, status: 'available', createdAt: T0, updatedAt: T0 }] });
    if (path === '/businesses/business-a/appointments/resources') return send({ businessId: 'business-a', resources: [{ id: 'res-1', businessId: 'business-a', locationId: null, name: 'Chair 1', serviceType: 'consult', status: 'active', createdAt: T0, updatedAt: T0 }] });
    return undefined;
  };
}

test('approval states are labelled; approving is single-flight with an idempotency key and shows the confirmed result', async (t) => {
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const server = {
    approvals: [
      approvalRecord('app-1', 'pending'),
      approvalRecord('app-2', 'approved'),
      approvalRecord('app-3', 'rejected'),
      approvalRecord('app-4', 'expired'),
      approvalRecord('app-5', 'pending', { expiresAt: '2020-01-01T00:00:00.000Z' }),
      approvalRecord('app-6', 'cancelled'),
    ],
    async decide(id, action, send) {
      await release.promise;
      server.approvals = server.approvals.map((a) => (a.id === id ? { ...a, status: 'approved', resumeStatus: 'completed' } : a));
      server.bookingStatus = 'confirmed';
      return send({ approval: server.approvals.find((a) => a.id === id), bookingId: 'book-1', bookingStatus: 'confirmed', replayed: false, resumeSucceeded: true });
    },
  };
  const posts = [];
  const { page } = await fixture(t, { api: approvalsApi(server, posts) });
  await page.goto(`${baseUrl}/approvals?approval=app-1`);
  const badges = page.locator('.approval-list-item [data-approval-status]');
  await badges.first().waitFor();
  assert.deepEqual(await badges.allTextContents(), ['Pending decision', 'Approved · booking confirmed', 'Rejected · booking denied', 'Expired', 'Expired', 'Cancelled']);

  await page.getByRole('button', { name: 'Approve & Confirm Booking', exact: true }).click();
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Confirm approval', exact: true });
  await confirm.dblclick();
  await page.waitForTimeout(200);
  assert.equal(posts.length, 1, 'only one approve request is sent while the first is in flight');
  assert.ok(posts[0].headers['idempotency-key'], 'approve carries an idempotency key');
  release.resolve();

  await page.getByText('Booking book-1 confirmed and AI workflow resumed.', { exact: true }).waitFor();
  await page.locator('.approval-detail-grid [data-approval-status="approved"]').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve & Confirm Booking', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Reject Booking', exact: true }).isDisabled(), true);
  assert.equal(posts.length, 1);

  await page.locator('.approval-list-item').nth(4).click();
  await page.locator('.approval-detail-grid [data-approval-status="expired"]').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve & Confirm Booking', exact: true }).isDisabled(), true, 'a past-expiry request cannot be approved');
});

test('rejecting an approval that was decided elsewhere shows the conflict and the persisted state', async (t) => {
  const server = {
    approvals: [approvalRecord('app-1', 'pending')],
    decide(id, _action, send) {
      server.approvals = [approvalRecord(id, 'approved')];
      return send(apiError('APPROVAL_ALREADY_DECIDED', 'Approval request is already "approved".'), 409);
    },
  };
  const posts = [];
  const { page } = await fixture(t, { api: approvalsApi(server, posts) });
  await page.goto(`${baseUrl}/approvals?approval=app-1`);
  await page.getByRole('button', { name: 'Reject Booking', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm rejection', exact: true }).click();
  await page.getByText(/already decided/).first().waitFor();
  await page.locator('.approval-detail-grid [data-approval-status="approved"]').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0, 'the decision dialog closes once the request is no longer pending');
  assert.equal(posts.length, 1);
});

test('approval queue load failures show Retry instead of an empty queue; 403 explains permissions', async (t) => {
  const server = { approvals: [approvalRecord('app-1', 'pending')], listError: [apiError('INTERNAL_ERROR', 'Approvals are temporarily unavailable.'), 500], decide() {} };
  const { page } = await fixture(t, { api: approvalsApi(server, []) });
  await page.goto(`${baseUrl}/approvals`);
  const failure = page.getByRole('alert').filter({ hasText: 'Unable to load approvals' });
  await failure.getByText(/temporarily unavailable/).waitFor();
  assert.equal(await page.getByText('No approval requests match the current filters.').count(), 0);

  server.listError = [apiError('TENANT_ACCESS_DENIED', 'You do not have access to this business.'), 403];
  await failure.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByText(/do not have permission to perform this approval action/).waitFor();

  server.listError = null;
  await page.getByRole('alert').filter({ hasText: 'Unable to load approvals' }).getByRole('button', { name: 'Retry', exact: true }).click();
  await page.locator('.approval-list-item').first().waitFor();
  assert.equal(await page.getByRole('alert').filter({ hasText: 'Unable to load approvals' }).count(), 0);
});

// ---------- D. Tenant analytics ----------

function analytics(businessId, overrides = {}) {
  return {
    metricsVersion: 'analytics-v1', businessId, generatedAt: '2026-11-30T10:00:00.000Z',
    range: { from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z', timezone: 'UTC' },
    filters: { includePlayground: false, channels: ['visitor'] },
    conversations: { started: businessId === 'business-b' ? 77 : 3, byChannel: { visitor: 3 }, byStatus: { active: 1, pending_human: 1, human_active: 0, closed: 1 }, handoffsRequested: 1 },
    messages: { user: 5, assistant: 5, operator: 1 },
    ai: {
      responses: 5, byStatus: { completed: 3, abstained: 1 }, grounded: 2, cacheHits: { exact: 1, semantic: 0 }, byMode: { gemini: 3, mock: 1, unrecorded: 1 },
      tokens: { input: 300, output: 60, total: 360, responsesWithUsage: 4 },
      latencyMs: { sampleSize: 2, avg: 700, p50: 700, p95: 970, max: 1000 },
      estimatedCostUsd: { available: false, value: null, reason: 'No verified model pricing source is configured; token totals are reported instead.' },
    },
    leads: { total: 2, byOrigin: { visitor: 1, staff: 1 }, byStatus: { new: 1, contacted: 1, qualified: 0, archived: 0 } },
    bookings: { total: 2, byOrigin: { visitor: 1, staff: 1 }, byStatus: { pending_approval: 1, confirmed: 1, denied: 0, cancelled: 0, expired: 0 } },
    failures: { toolActions: 2, webhookDeliveries: 1, documentIngestion: 1, aiRequests: { available: false, value: null, reason: 'Failed AI requests are not persisted; only completed and abstained responses are recorded.' } },
    ...overrides,
  };
}

const emptyAnalytics = (businessId) => analytics(businessId, {
  conversations: { started: 0, byChannel: {}, byStatus: { active: 0, pending_human: 0, human_active: 0, closed: 0 }, handoffsRequested: 0 },
  messages: { user: 0, assistant: 0, operator: 0 },
  ai: { ...analytics(businessId).ai, responses: 0, byStatus: { completed: 0, abstained: 0 }, grounded: 0, cacheHits: { exact: 0, semantic: 0 }, byMode: { gemini: 0, mock: 0, unrecorded: 0 }, tokens: { input: 0, output: 0, total: 0, responsesWithUsage: 0 }, latencyMs: { sampleSize: 0, avg: null, p50: null, p95: null, max: null } },
  leads: { total: 0, byOrigin: {}, byStatus: { new: 0, contacted: 0, qualified: 0, archived: 0 } },
  bookings: { total: 0, byOrigin: {}, byStatus: { pending_approval: 0, confirmed: 0, denied: 0, cancelled: 0, expired: 0 } },
  failures: { ...analytics(businessId).failures, toolActions: 0, webhookDeliveries: 0, documentIngestion: 0 },
});

function analyticsFixture(t, respond) {
  const requests = [];
  return fixture(t, {
    api: ({ route, path, send }) => {
      const match = path.match(/^\/businesses\/([^/]+)\/analytics\/summary$/);
      if (!match) return undefined;
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      requests.push({ businessId: match[1], params });
      return respond({ businessId: match[1], params, send });
    },
  }).then((result) => ({ ...result, requests }));
}

const tile = (page, section, name) => page.getByRole('region', { name: section }).locator('.analytics-tile').filter({ has: page.getByText(name, { exact: true }) });

test('analytics shows reported metrics and keeps cost and failed AI requests unavailable', async (t) => {
  const { page, requests } = await analyticsFixture(t, ({ businessId, send }) => send({ analytics: analytics(businessId) }));
  await page.goto(`${baseUrl}/`);
  await page.getByRole('region', { name: 'Conversations' }).waitFor();
  assert.equal(await tile(page, 'Conversations', 'Started').locator('dd').first().textContent(), '3');
  assert.equal(await tile(page, 'AI responses', 'Grounded').locator('dd').first().textContent(), '2');
  assert.equal(await tile(page, 'Tokens and latency', 'Total tokens').locator('dd').first().textContent(), '360');
  assert.equal(await tile(page, 'Tokens and latency', 'p95 latency').locator('dd').first().textContent(), '970 ms');
  assert.equal(await tile(page, 'Bookings', 'Pending approval').locator('dd').first().textContent(), '1');
  const cost = tile(page, 'Tokens and latency', 'Estimated AI cost');
  assert.equal(await cost.locator('dd').first().textContent(), 'Unavailable');
  assert.match(await cost.textContent(), /No verified model pricing source/);
  const failedAi = tile(page, 'Failures', 'Failed AI requests');
  assert.equal(await failedAi.locator('dd').first().textContent(), 'Unavailable');
  assert.ok(!(await page.locator('.analytics-panel').textContent()).includes('$'), 'no cost figure is invented');
  await page.getByText(/2026-10-01 to 2026-10-31 \(UTC, inclusive\)/).waitFor();
  assert.ok(requests.every((r) => r.businessId === 'business-a' && r.params.includePlayground === 'false'));
});

test('analytics validates the date range before sending and reports server range errors', async (t) => {
  const { page, requests } = await analyticsFixture(t, ({ businessId, params, send }) => (
    params.from === '2025-01-01'
      ? send(apiError('INVALID_DATE_RANGE', 'The date range must not exceed 366 days.'), 400)
      : send({ analytics: analytics(businessId) })
  ));
  await page.goto(`${baseUrl}/`);
  await page.getByRole('region', { name: 'Conversations' }).waitFor();
  const before = requests.length;
  await page.locator('#analytics-from').fill('2026-11-20');
  await page.locator('#analytics-to').fill('2026-11-10');
  await page.getByRole('button', { name: 'Apply range', exact: true }).click();
  await page.getByText('The start date must be on or before the end date.', { exact: true }).waitFor();
  await page.waitForTimeout(250);
  assert.equal(requests.length, before, 'an invalid range is not sent');
  assert.equal(await page.getByRole('region', { name: 'Conversations' }).count(), 1, 'the last valid summary stays visible');

  await page.locator('#analytics-from').fill('2025-01-01');
  await page.locator('#analytics-to').fill('2025-12-31');
  await page.getByRole('button', { name: 'Apply range', exact: true }).click();
  const failure = page.getByRole('alert').filter({ hasText: 'Unable to load analytics' });
  await failure.getByText(/must not exceed 366 days/).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Conversations' }).count(), 0, 'numbers from the previous range are not shown under the new one');
  assert.ok(requests.some((r) => r.params.from === '2025-01-01' && r.params.to === '2025-12-31'));
});

test('analytics empty dataset, playground toggle, authorization, and foreign-tenant responses', async (t) => {
  const server = { mode: 'empty' };
  const { page, requests } = await analyticsFixture(t, ({ businessId, params, send }) => {
    if (server.mode === 'forbidden') return send(apiError('TENANT_ACCESS_DENIED', 'You do not have access to this business.'), 403);
    if (server.mode === 'foreign') return send({ analytics: analytics('business-b') });
    return send({ analytics: params.includePlayground === 'true' ? analytics(businessId, { filters: { includePlayground: true, channels: ['visitor', 'playground'] } }) : emptyAnalytics(businessId) });
  });
  await page.goto(`${baseUrl}/`);
  await page.getByText('No activity in this range', { exact: true }).waitFor();
  assert.match(await page.locator('.analytics-panel').textContent(), /include staff playground conversations to see test activity/);
  assert.equal(await tile(page, 'Tokens and latency', 'Average latency').locator('dd').first().textContent(), 'Unavailable');

  await page.getByLabel('Include staff playground conversations').check();
  await page.getByRole('button', { name: 'Apply range', exact: true }).click();
  await page.getByText(/Channels: visitor, playground/).waitFor();
  assert.ok(requests.some((r) => r.params.includePlayground === 'true'));
  assert.equal(await page.getByText('No activity in this range', { exact: true }).count(), 0);

  server.mode = 'forbidden';
  await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
  await page.getByRole('alert').filter({ hasText: 'You do not have permission to view analytics for this workspace.' }).waitFor();

  server.mode = 'foreign';
  await page.getByRole('alert').filter({ hasText: 'Unable to load analytics' }).getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'could not be verified for this workspace' }).waitFor();
  assert.equal(await page.getByText('77', { exact: true }).count(), 0, 'another tenant\'s numbers are never rendered');
});

test('a late analytics response from the previous workspace is discarded after switching', async (t) => {
  const releaseA = Promise.withResolvers();
  t.after(() => releaseA.resolve());
  const { page } = await analyticsFixture(t, async ({ businessId, send }) => {
    if (businessId === 'business-a') await releaseA.promise;
    return send({ analytics: analytics(businessId) });
  });
  await page.goto(`${baseUrl}/`);
  await page.getByRole('status', { name: 'Loading analytics' }).waitFor();
  await page.locator('#workspace-switcher-select').selectOption('business-b');
  await page.getByRole('region', { name: 'Conversations' }).waitFor();
  releaseA.resolve();
  await page.waitForTimeout(300);
  assert.equal(await tile(page, 'Conversations', 'Started').locator('dd').first().textContent(), '77');
});

test('overview analytics and approvals fit desktop, tablet, and mobile in both themes', async (t) => {
  const server = { approvals: [approvalRecord('app-1', 'pending')], decide() {} };
  const approvals = approvalsApi(server, []);
  const { page } = await fixture(t, {
    api: (ctx) => (ctx.path.endsWith('/analytics/summary') ? ctx.send({ analytics: analytics(ctx.path.split('/')[2]) }) : approvals(ctx)),
  });
  for (const path of ['/', '/approvals?approval=app-1']) {
    await page.goto(`${baseUrl}${path}`);
    await page.locator(path === '/' ? '.analytics-tile' : '.approval-list-item').first().waitFor();
    for (const width of [1440, 768, 390]) for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole('button', { name: `Use ${theme} theme`, exact: true }).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} fits at ${width}px ${theme}`);
    }
    await page.screenshot({ path: `/tmp/onussync-1103-${path === '/' ? 'overview' : 'approvals'}-390-dark.png`, fullPage: true, animations: 'disabled' });
  }
});
