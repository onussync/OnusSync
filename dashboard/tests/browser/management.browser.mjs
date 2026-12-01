// Step 11.02: session handling and business/location/assistant/knowledge management
// against mocked Node.js API responses. Requires PLAYWRIGHT_MODULE_PATH and
// CHROMIUM_EXECUTABLE_PATH; see helpers/dashboardFixture.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseUrl, fixture, memberships } from './helpers/dashboardFixture.mjs';

const T0 = '2026-11-27T00:00:00.000Z';
const user = { id: 'user-a', displayName: 'Avery Stone', email: 'avery@example.test' };
const sessionPayload = (expiresAt = '2099-01-01T00:00:00Z') => ({
  user, memberships, session: { expiresAt, csrfToken: 'browser-test-csrf' },
});
const apiError = (code, message) => ({ error: { code, message } });
const pathOf = (page) => new URL(page.url()).pathname;

// Counts client-side redirects to /login (React Router uses replaceState for them).
// Note: the dev server runs React StrictMode, which runs <Navigate>'s effect twice, so the
// raw count is not asserted; tests check that history does not grow and stays settled.
// StrictMode also double-runs mount effects, so mocks below switch on flags or time,
// never on "the first call".
async function countLoginRedirects(page) {
  await page.addInitScript(() => {
    window.__loginRedirects = 0;
    for (const name of ['pushState', 'replaceState']) {
      const original = history[name].bind(history);
      history[name] = (state, title, url) => {
        if (String(url ?? '').startsWith('/login')) window.__loginRedirects += 1;
        return original(state, title, url);
      };
    }
  });
}

// ---------- A. Authentication and session ----------

test('session verification failure stays on the page and Retry restores the session', async (t) => {
  let failing = true;
  let meCallsAfterRetry = 0;
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      if (path !== '/auth/me') return undefined;
      if (failing) return send(apiError('SERVICE_UNAVAILABLE', 'Session service is unavailable.'), 503);
      meCallsAfterRetry += 1;
      return send(sessionPayload());
    },
  });
  await page.goto(`${baseUrl}/locations`);
  await page.getByText('Unable to verify session', { exact: true }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(pathOf(page), '/locations', 'a verification failure must not redirect to sign-in');
  await page.getByText('Session service is unavailable.', { exact: true }).waitFor();

  failing = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Locations' }).waitFor();
  assert.equal(meCallsAfterRetry, 1, 'Retry verifies the session once');
  assert.equal(pathOf(page), '/locations');
});

test('session verification failure offers an explicit way to sign in', async (t) => {
  const { page } = await fixture(t, {
    api: ({ path, send }) => (path === '/auth/me' ? send(apiError('HTTP_ERROR', 'Gateway error.'), 502) : undefined),
  });
  await page.goto(`${baseUrl}/knowledge`);
  await page.getByRole('button', { name: 'Go to sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in to workspace', exact: true }).waitFor();
  assert.equal(pathOf(page), '/login');
});

test('mid-session 401s end the session once and sign-in returns to the same page', async (t) => {
  let expired = false;
  let logins = 0;
  const { page } = await fixture(t, {
    api: ({ path, method, send }) => {
      if (path === '/auth/login' && method === 'POST') {
        logins += 1;
        expired = false;
        return send(sessionPayload());
      }
      if (expired && !path.startsWith('/auth') && path !== '/branding' && !path.startsWith('/health')) {
        return send(apiError('AUTHENTICATION_REQUIRED', 'Authentication is required.'), 401);
      }
      if (path === '/businesses/business-a/documents') return send({ businessId: 'business-a', documents: [] });
      return undefined;
    },
  });
  await countLoginRedirects(page);
  await page.goto(`${baseUrl}/knowledge`);
  await page.getByText('No documents yet.', { exact: false }).waitFor();

  // Refresh fires two requests at once (documents + locations); both receive 401.
  const historyLength = await page.evaluate(() => history.length);
  expired = true;
  await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
  await page.getByText('Session ended', { exact: true }).waitFor();
  assert.equal(pathOf(page), '/login');
  assert.equal(await page.getByText('Your session has expired. Please sign in again.', { exact: true }).count(), 1);
  const redirects = await page.evaluate(() => window.__loginRedirects);
  assert.ok(redirects >= 1);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__loginRedirects), redirects, 'no further redirects once settled');
  assert.equal(await page.evaluate(() => history.length), historyLength, 'redirect replaces history; no loop entries');
  assert.equal(pathOf(page), '/login');

  await page.locator('#staff-email').fill('avery@example.test');
  await page.locator('#staff-password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign in to workspace', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Knowledge Base' }).waitFor();
  assert.equal(pathOf(page), '/knowledge');
  assert.equal(logins, 1);
});

test('proactive expiry re-verifies at expiresAt and signs out an ended session', async (t) => {
  // The session window starts at the first /auth/me, not at test start, so a slow page load
  // under a parallel suite run cannot see an already-expired session on its first check.
  let expiresAtMs = null;
  let checksAfterExpiry = 0;
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      if (path !== '/auth/me') return undefined;
      expiresAtMs ??= Date.now() + 4000;
      if (Date.now() < expiresAtMs) return send(sessionPayload(new Date(expiresAtMs).toISOString()));
      checksAfterExpiry += 1;
      return send(apiError('AUTHENTICATION_REQUIRED', 'Authentication is required.'), 401);
    },
  });
  await page.goto(`${baseUrl}/locations`);
  await page.getByRole('heading', { level: 1, name: 'Locations' }).waitFor();
  // No user action: the expiry timer re-verifies and ends the session.
  await page.getByText('Session ended', { exact: true }).waitFor({ timeout: 12000 });
  assert.equal(pathOf(page), '/login');
  await page.waitForTimeout(1500);
  assert.equal(checksAfterExpiry, 1, 'one re-verification, no polling loop');
});

// ---------- B. Business management ----------

const businessA = (overrides = {}) => ({
  id: 'business-a', name: 'Northstar Dental', description: null, contactEmail: null, contactPhone: null,
  websiteUrl: null, timezone: 'UTC', openingHours: null, retentionDays: null, createdAt: T0, updatedAt: T0, ...overrides,
});

test('business profile: validation blocks the request, success is confirmed, 403 is reported', async (t) => {
  const patches = [];
  let current = businessA();
  const { page } = await fixture(t, {
    api: ({ route, path, method, send }) => {
      if (path !== '/businesses/business-a') return undefined;
      if (method === 'GET') return send({ business: current, membership: { id: 'm-a', role: 'owner' } });
      const body = route.request().postDataJSON();
      patches.push({ body, csrf: route.request().headers()['x-csrf-token'] });
      if (patches.length === 1) {
        current = businessA({ ...body, updatedAt: '2026-11-30T10:00:00.000Z' });
        return send({ business: current, membership: { id: 'm-a', role: 'owner' } });
      }
      return send(apiError('INSUFFICIENT_PERMISSIONS', 'Only business owners can update this business.'), 403);
    },
  });
  await page.goto(`${baseUrl}/businesses`);
  const email = page.locator('#edit-business-email');
  await email.waitFor();

  await email.fill('not-an-email');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  assert.equal(await email.getAttribute('aria-invalid'), 'true');
  assert.equal(patches.length, 0, 'invalid input never reaches the API');

  await email.fill('hello@northstar.example');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByText('Business profile saved', { exact: true }).waitFor();
  assert.deepEqual(patches[0], { body: { contactEmail: 'hello@northstar.example' }, csrf: 'browser-test-csrf' });
  assert.equal(await page.locator('#edit-business-email').inputValue(), 'hello@northstar.example');

  await page.getByLabel('Description').fill('Family dental care.');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByText('Failed to update business profile', { exact: true }).waitFor();
  await page.getByText('Only business owners can update this business.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Business profile saved', { exact: true }).count(), 0, 'stale success is cleared');
});

test('business profile load failure retries in place; operators get a read-only form', async (t) => {
  let failing = true;
  let getsAfterRetry = 0;
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      if (path !== '/businesses/business-a') return undefined;
      if (failing) return send(apiError('SERVICE_UNAVAILABLE', 'Database is unavailable.'), 503);
      getsAfterRetry += 1;
      return send({ business: businessA(), membership: { id: 'm-a', role: 'owner' } });
    },
  });
  await page.goto(`${baseUrl}/businesses`);
  await page.getByText('Database is unavailable.', { exact: true }).waitFor();
  failing = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.locator('#edit-business-email').waitFor();
  await page.waitForTimeout(300);
  assert.equal(getsAfterRetry, 1, 'Retry fetches once (no duplicate request)');
  assert.equal(await page.getByText('Unable to load business profile', { exact: true }).count(), 0);

  const operator = await fixture(t, { role: 'operator' });
  await operator.page.goto(`${baseUrl}/businesses`);
  await operator.page.getByText('Read-only operator access', { exact: true }).waitFor();
  assert.equal(await operator.page.getByRole('button', { name: 'Save changes', exact: true }).count(), 0);
  assert.equal(await operator.page.locator('#edit-business-email').isDisabled(), true);
});

// ---------- C. Location management ----------

const location = {
  id: 'loc-1', businessId: 'business-a', name: 'Downtown Clinic', address: null, contactEmail: null,
  contactPhone: null, timezone: 'UTC', openingHours: null, archivedAt: null, createdAt: T0, updatedAt: T0,
};

test('locations: failed load shows only the error, then validation, 403 and success on create', async (t) => {
  let listFails = true;
  const posts = [];
  let created = false;
  const { page } = await fixture(t, {
    api: ({ route, path, method, send }) => {
      if (path !== '/businesses/business-a/locations') return undefined;
      if (method === 'GET') {
        if (listFails) return send(apiError('SERVICE_UNAVAILABLE', 'Locations are temporarily unavailable.'), 503);
        return send({ businessId: 'business-a', locations: created ? [location] : [] });
      }
      posts.push(route.request().postDataJSON());
      if (posts.length === 1) return send(apiError('INSUFFICIENT_PERMISSIONS', 'Only owners can create locations.'), 403);
      created = true;
      return send({ businessId: 'business-a', location }, 201);
    },
  });
  await page.goto(`${baseUrl}/locations`);
  await page.getByText('Locations are temporarily unavailable.', { exact: true }).waitFor();
  assert.equal(await page.getByText('No active locations found for this business.', { exact: true }).count(), 0,
    'a failed load must not claim there are no locations');

  listFails = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByText('No active locations found for this business.', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Add location', exact: true }).click();
  await page.getByRole('button', { name: 'Create location', exact: true }).click();
  assert.equal(await page.locator('#create-location-name').getAttribute('aria-invalid'), 'true');
  assert.equal(posts.length, 0, 'invalid location never reaches the API');

  await page.locator('#create-location-name').fill('Downtown Clinic');
  await page.getByRole('button', { name: 'Create location', exact: true }).click();
  await page.getByText('Failed to create location', { exact: true }).waitFor();
  await page.getByText('Only owners can create locations.', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Create location', exact: true }).click();
  await page.getByText('Location created', { exact: true }).waitFor();
  await page.getByText('Downtown Clinic', { exact: true }).first().waitFor();
  assert.equal(posts[1].name, 'Downtown Clinic');
});

// ---------- D. Assistant management ----------

const draft = {
  id: 'v', assistantId: 'a', businessId: 'business-a', versionNumber: 1, status: 'draft', publishedAt: null,
  createdAt: T0, updatedAt: T0, displayName: 'Front Desk', description: null, systemInstructions: 'Help customers.',
  language: 'en', tone: 'professional', welcomeMessage: 'Hello', fallbackMessage: 'Contact us',
  modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 }, allowedTools: [],
  allowedKnowledgeScopes: ['public'], knowledgeLocationScope: 'business_wide', knowledgeLocationIds: [],
};

test('assistants: draft save failure and success are both reported', async (t) => {
  let saved = draft;
  let patches = 0;
  const { page } = await fixture(t, {
    api: ({ route, path, method, send }) => {
      if (!path.startsWith('/businesses/business-a/assistants')) return undefined;
      if (path.endsWith('/tools')) return send({ tools: [] });
      if (path.endsWith('/versions') && method === 'GET') return send({ businessId: 'business-a', assistantId: 'a', versions: [saved] });
      if (path.endsWith('/versions/v') && method === 'PATCH') {
        patches += 1;
        if (patches === 1) return send(apiError('INSUFFICIENT_PERMISSIONS', 'Your role cannot change this assistant.'), 403);
        saved = { ...draft, ...route.request().postDataJSON(), updatedAt: '2026-11-30T10:00:00.000Z' };
        return send({ businessId: 'business-a', version: saved });
      }
      return send({ businessId: 'business-a', assistants: [{ id: 'a', businessId: 'business-a', scope: 'business', locationId: null, draftVersion: saved, publishedVersion: null }] });
    },
  });
  await page.goto(`${baseUrl}/assistants`);
  await page.getByRole('button', { name: /Front Desk/ }).click();
  await page.getByLabel('Assistant name').fill('Front Desk Assistant');
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await page.getByText('Your role cannot change this assistant.', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await page.getByText('Draft saved successfully.', { exact: true }).waitFor();
  assert.equal(patches, 2);
  await page.getByRole('heading', { name: 'Front Desk Assistant' }).waitFor();
});

// ---------- E. Knowledge management ----------

const version = (status, overrides = {}) => ({
  id: 'ver-1', documentId: 'doc-1', businessId: 'business-a', versionNumber: 1, status, sourceFilename: 'faq.md',
  mimeType: 'text/markdown', sourceType: 'markdown', encoding: 'utf-8', byteSize: 24, charCount: 24,
  contentSha256: 'a'.repeat(64), chunkVersion: null, chunkCount: status === 'ready' ? 2 : 0, normalizedCharCount: null,
  normalizedSha256: null, failureReason: null, indexedAt: null, createdByUserId: 'user-a', createdAt: T0, updatedAt: T0,
  ...overrides,
});
const documentRecord = (status, overrides = {}) => ({
  id: 'doc-1', businessId: 'business-a', locationId: null, title: 'Clinic FAQ', visibility: 'public', status,
  currentVersionNumber: 1, activeVersionId: status === 'ready' ? 'ver-1' : null, createdByUserId: 'user-a',
  deletedAt: null, deletedByUserId: null, createdAt: T0, updatedAt: `2026-11-30T10:00:0${['uploaded', 'processing', 'ready', 'failed'].indexOf(status)}.000Z`,
  ...overrides,
});

function knowledgeApi(state) {
  return ({ path, method, send }) => {
    const base = '/businesses/business-a/documents';
    if (!path.startsWith(base)) return undefined;
    const status = state.status();
    const doc = documentRecord(status, state.docOverrides);
    const ver = version(status, state.versionOverrides);
    if (path === base && method === 'POST') {
      state.uploads += 1;
      if (state.uploadError) return send(...state.uploadError);
      state.uploaded = true;
      return send({ businessId: 'business-a', document: documentRecord('uploaded'), version: { ...version('uploaded'), contentText: '# FAQ' } }, 201);
    }
    if (path === base) {
      state.listCalls += 1;
      if (state.listError) return send(...state.listError);
      return send({ businessId: state.listBusinessId ?? 'business-a', documents: state.uploaded ? [{ ...doc, latestVersion: ver }] : [] });
    }
    if (path === `${base}/doc-1`) return send({ businessId: 'business-a', document: doc, versions: [ver] });
    if (path === `${base}/doc-1/status`) return send({ businessId: 'business-a', document: doc, latestVersion: ver, latestJob: null });
    if (path === `${base}/doc-1/jobs`) return send({ businessId: 'business-a', jobs: [] });
    return undefined;
  };
}

test('knowledge: upload shows queued status and polling follows ingestion to ready, then stops', async (t) => {
  const sequence = ['uploaded', 'processing', 'ready'];
  const state = { uploads: 0, listCalls: 0, uploaded: false, pollsAfterUpload: 0,
    status: () => sequence[Math.min(state.pollsAfterUpload, sequence.length - 1)] };
  const api = knowledgeApi(state);
  const { page } = await fixture(t, {
    api: (args) => {
      if (args.path === '/businesses/business-a/documents' && args.method === 'GET' && state.uploaded) {
        const response = api(args);
        state.pollsAfterUpload += 1;
        return response;
      }
      return api(args);
    },
  });
  await page.goto(`${baseUrl}/knowledge`);
  await page.getByText('No documents yet. Upload a TXT or Markdown file', { exact: false }).waitFor();

  await page.locator('#knowledge-file-input').setInputFiles({ name: 'faq.md', mimeType: 'text/markdown', buffer: Buffer.from('# FAQ\nOpen 9-5.') });
  await page.getByRole('button', { name: 'Upload document', exact: true }).click();
  await page.getByText('Queued for ingestion.', { exact: false }).waitFor();
  const docList = page.getByRole('navigation', { name: 'Knowledge documents' });
  await docList.getByText('Uploaded (queued)', { exact: true }).waitFor();
  await page.getByText('status updates automatically', { exact: false }).waitFor();

  // No manual refresh: the list polls until the document is indexed.
  await docList.getByText('Indexed & ready', { exact: true }).waitFor({ timeout: 15000 });
  await page.locator('.knowledge-detail-stack').getByText('Indexed & ready', { exact: true }).first().waitFor({ timeout: 5000 });
  const callsWhenReady = state.listCalls;
  await page.waitForTimeout(6000);
  assert.equal(state.listCalls, callsWhenReady, 'polling stops once nothing is pending');
  assert.equal(state.uploads, 1);
});

test('knowledge: validation, upload failure, processing failure, load failure and foreign-tenant data', async (t) => {
  const state = { uploads: 0, listCalls: 0, uploaded: true, status: () => 'failed',
    versionOverrides: { failureReason: 'Embedding provider quota exceeded.' },
    uploadError: [apiError('DOCUMENT_TOO_LARGE', 'Document exceeds the 256 KiB limit.'), 413] };
  const { page } = await fixture(t, { api: knowledgeApi(state) });
  await page.goto(`${baseUrl}/knowledge`);

  // Processing failure is visible in the list and in the detail panel with its reason.
  const docList = page.getByRole('navigation', { name: 'Knowledge documents' });
  await docList.getByText('Failed', { exact: true }).waitFor();
  await docList.getByRole('button', { name: /Clinic FAQ/ }).click();
  await page.getByText('Failure: Embedding provider quota exceeded.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Retry ingestion', exact: true }).waitFor();
  const listCalls = state.listCalls;
  await page.waitForTimeout(5500);
  assert.equal(state.listCalls, listCalls, 'failed documents are terminal: no polling');

  // Client validation never sends the file; server rejection is labelled as a failed upload.
  await page.locator('#knowledge-file-input').setInputFiles({ name: 'manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
  await page.getByRole('button', { name: 'Upload document', exact: true }).click();
  await page.getByText('Upload validation error', { exact: true }).waitFor();
  assert.equal(state.uploads, 0);
  await page.locator('#knowledge-file-input').setInputFiles({ name: 'faq.md', mimeType: 'text/markdown', buffer: Buffer.from('# FAQ') });
  await page.getByRole('button', { name: 'Upload document', exact: true }).click();
  await page.getByText('Upload failed', { exact: true }).waitFor();
  await page.getByText('Document exceeds the 256 KiB limit.', { exact: true }).waitFor();
  assert.equal(state.uploads, 1);

  // A response for another tenant is rejected and nothing from it is rendered.
  const foreign = { uploads: 0, listCalls: 0, uploaded: true, status: () => 'ready', listBusinessId: 'business-b' };
  const other = await fixture(t, { api: knowledgeApi(foreign) });
  await other.page.goto(`${baseUrl}/knowledge`);
  await other.page.getByText('The knowledge base response could not be verified.', { exact: false }).waitFor();
  assert.equal(await other.page.getByText('Clinic FAQ', { exact: true }).count(), 0);
  assert.equal(await other.page.getByText('No documents', { exact: false }).count(), 0, 'no false empty state after a failed load');

  // Plain load failure offers Retry.
  const failing = { uploads: 0, listCalls: 0, uploaded: false, status: () => 'ready',
    listError: [apiError('SERVICE_UNAVAILABLE', 'Knowledge service unavailable.'), 503] };
  const third = await fixture(t, { api: knowledgeApi(failing) });
  await third.page.goto(`${baseUrl}/knowledge`);
  await third.page.getByText('Knowledge service unavailable.', { exact: false }).waitFor();
  failing.listError = null;
  await third.page.getByRole('button', { name: 'Retry', exact: true }).click();
  await third.page.getByText('No documents yet.', { exact: false }).waitFor();
});

test('knowledge: operators see documents but no upload controls', async (t) => {
  const { page } = await fixture(t, {
    role: 'operator',
    api: ({ path, send }) => (path === '/businesses/business-c/documents'
      ? send({ businessId: 'business-c', documents: [] })
      : undefined),
  });
  await page.goto(`${baseUrl}/knowledge`);
  await page.getByText('Operator read-only view', { exact: true }).waitFor();
  await page.getByText('No documents yet. Owners can upload', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Upload document', exact: true }).count(), 0);
});
