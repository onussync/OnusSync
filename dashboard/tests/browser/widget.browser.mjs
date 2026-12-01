// Staff Dashboard: create widget installation (owner) against mocked Node.js API responses.
// Requires PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH; see helpers/dashboardFixture.mjs.
// When the dev server was started with VITE_WIDGET_SCRIPT_URL / VITE_WIDGET_API_BASE_URL, pass
// the same values to this process to assert the exact configured embed URLs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseUrl, fixture } from './helpers/dashboardFixture.mjs';

const T0 = '2026-12-01T00:00:00.000Z';
const ELIGIBLE = '11111111-1111-4111-8111-111111111111';
const DRAFT_ONLY = '22222222-2222-4222-8222-222222222222';
const STAFF_ONLY = '33333333-3333-4333-8333-333333333333';
const NEW_ID = '3b6e1f2a-9c8d-4e7f-a1b2-c3d4e5f60718';
const EXISTING_ID = '44444444-4444-4444-8444-444444444444';

function version(assistantId, businessId, displayName, status, scopes) {
  return {
    id: `${assistantId}-v`, assistantId, businessId, versionNumber: 1, status, publishedAt: status === 'published' ? T0 : null,
    createdAt: T0, updatedAt: T0, displayName, description: null, systemInstructions: 'Help.', language: 'en', tone: 'friendly',
    welcomeMessage: 'Hi', fallbackMessage: 'Sorry', modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 },
    allowedTools: [], allowedKnowledgeScopes: scopes, knowledgeLocationScope: 'business_wide', knowledgeLocationIds: [],
  };
}

function assistantsFor(businessId) {
  const base = { businessId, locationId: null, scope: 'business' };
  return [
    { ...base, id: ELIGIBLE, draftVersion: null, publishedVersion: version(ELIGIBLE, businessId, 'Front Desk', 'published', ['public']) },
    { ...base, id: DRAFT_ONLY, draftVersion: version(DRAFT_ONLY, businessId, 'Draft Helper', 'draft', ['public']), publishedVersion: null },
    { ...base, id: STAFF_ONLY, draftVersion: null, publishedVersion: version(STAFF_ONLY, businessId, 'Internal Bot', 'published', ['staff_only']) },
  ];
}

function installation(businessId, overrides = {}) {
  return {
    id: EXISTING_ID, businessId, assistantId: ELIGIBLE, name: 'Existing Site', allowedOrigins: ['https://existing.example.com'],
    template: 'system', status: 'active', createdByUserId: 'user-a', createdAt: T0, updatedAt: T0, ...overrides,
  };
}

/**
 * Widget API mock. `onCreate({ route, body, send, respond })` may answer POST itself; by default it echoes a
 * 201 like the backend and appends to the stored list.
 */
async function widgetFixture(t, { role = 'owner', initial = [], onCreate } = {}) {
  const store = new Map();
  const calls = [];
  const { page, context } = await fixture(t, {
    role,
    api: ({ route, path, method, send }) => {
      const match = path.match(/^\/businesses\/([^/]+)\/(widget-installations|assistants)(?:\/([^/]+))?$/);
      if (!match) return undefined;
      const [, businessId, resource, itemId] = match;
      if (resource === 'assistants') return itemId ? undefined : send({ businessId, assistants: assistantsFor(businessId) });
      if (!store.has(businessId)) store.set(businessId, initial.map((item) => ({ ...item, businessId })));
      const list = store.get(businessId);
      const request = route.request();
      const body = request.postData() ? request.postDataJSON() : undefined;
      calls.push({ method, businessId, itemId, csrf: request.headers()['x-csrf-token'] ?? null, body });
      if (method === 'GET' && !itemId) return send({ businessId, installations: list });
      if (method === 'POST' && !itemId) {
        const respond = () => {
          const created = installation(businessId, { id: NEW_ID, ...body });
          list.unshift(created);
          return send({ businessId, installation: created }, 201);
        };
        return onCreate ? onCreate({ route, body, send, respond }) : respond();
      }
      if (method === 'PATCH' && itemId) {
        const index = list.findIndex((item) => item.id === itemId);
        list[index] = { ...list[index], ...body };
        return send({ businessId, installation: list[index] });
      }
      return undefined;
    },
  });
  return { page, context, calls };
}

const creates = (calls) => calls.filter((call) => call.method === 'POST');
const lists = (calls) => calls.filter((call) => call.method === 'GET');

async function openCreateForm(page) {
  await page.goto(`${baseUrl}/widget`);
  await page.getByRole('button', { name: 'Create installation' }).click();
  await page.getByRole('heading', { name: 'Create installation' }).waitFor();
}

async function fillValidForm(page) {
  await page.locator('#widget-create-name').fill('Main Website');
  await page.locator('#widget-create-assistant').selectOption(ELIGIBLE);
  await page.getByRole('textbox', { name: 'Website origin 1', exact: true }).fill('https://shop.example.com');
}

test('owner creates an installation and sees its ID, details, embed script, and refreshed list', async (t) => {
  const { page, context, calls } = await widgetFixture(t);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
  await page.goto(`${baseUrl}/widget`);
  await page.getByText('No widget installations exist for this business yet.').waitFor();
  const listsBefore = lists(calls).length;

  await page.getByRole('button', { name: 'Create installation' }).click();

  // Assistant dropdown: tenant assistants, only the eligible one selectable.
  const options = page.locator('#widget-create-assistant option');
  await page.getByRole('option', { name: 'Front Desk' }).waitFor({ state: 'attached' });
  assert.deepEqual(await options.evaluateAll((items) => items.map((item) => [item.textContent, item.disabled])), [
    ['Select an assistant', false],
    ['Front Desk', false],
    ['Draft Helper (not published)', true],
    ['Internal Bot (public knowledge not allowed)', true],
  ]);

  await page.locator('#widget-create-name').fill('Main Website');
  await page.locator('#widget-create-assistant').selectOption(ELIGIBLE);
  await page.getByRole('textbox', { name: 'Website origin 1', exact: true }).fill('https://Shop.Example.com/');
  await page.getByRole('button', { name: 'Add origin' }).click();
  await page.getByRole('textbox', { name: 'Website origin 2', exact: true }).fill('http://localhost:5173');
  await page.getByRole('button', { name: 'Create installation' }).click();

  const success = page.getByRole('status').filter({ hasText: 'Installation created' });
  await success.waitFor();
  assert.match(await success.textContent(), new RegExp(`Installation ID: ${NEW_ID}`));

  assert.equal(creates(calls).length, 1);
  assert.deepEqual(creates(calls)[0], {
    method: 'POST', businessId: 'business-a', itemId: undefined, csrf: 'browser-test-csrf',
    body: { assistantId: ELIGIBLE, name: 'Main Website', allowedOrigins: ['https://shop.example.com', 'http://localhost:5173'] },
  });

  // List refreshed from the server after creation; the new installation is selected.
  for (let i = 0; i < 40 && lists(calls).length <= listsBefore; i += 1) await page.waitForTimeout(50);
  assert.ok(lists(calls).length > listsBefore, 'installation list was re-fetched');
  assert.equal(await page.locator('#widget-installation').inputValue(), NEW_ID);
  assert.equal(await page.getByTestId('widget-installation-id').textContent(), NEW_ID);
  await page.getByText('Active', { exact: true }).waitFor();
  await page.locator('.widget-details').getByText('Front Desk', { exact: true }).waitFor();
  await page.locator('.widget-details__origins').getByText('https://shop.example.com', { exact: true }).waitFor();
  await page.locator('.widget-details__origins').getByText('http://localhost:5173', { exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Create installation' }).count(), 0, 'form closed after success');

  const snippet = await page.getByTestId('widget-embed-snippet').textContent();
  assert.match(snippet, new RegExp(`data-installation-id="${NEW_ID}"`));
  const scriptUrl = process.env.VITE_WIDGET_SCRIPT_URL;
  const apiBase = process.env.VITE_WIDGET_API_BASE_URL;
  if (scriptUrl && apiBase) {
    assert.equal(snippet, `<script\n  src="${scriptUrl}"\n  data-installation-id="${NEW_ID}"\n  data-api-base-url="${apiBase}">\n</script>`);
    assert.equal(await page.getByText('Embed URLs are not configured').count(), 0);
  } else {
    await page.getByText('Embed URLs are not configured').waitFor();
  }

  await page.getByRole('button', { name: 'Copy installation ID' }).click();
  await page.getByText('Copy installation ID: copied.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), NEW_ID);
});

test('empty and invalid fields are rejected in the browser without calling the API', async (t) => {
  const { page, calls } = await widgetFixture(t);
  await openCreateForm(page);

  await page.getByRole('button', { name: 'Create installation' }).click();
  await page.getByText('Enter an installation name.').waitFor();
  await page.getByText('Select an assistant.').waitFor();
  await page.getByText('Enter a website origin.').waitFor();

  await fillValidForm(page);
  const origin = page.getByRole('textbox', { name: 'Website origin 1', exact: true });
  for (const [value, message] of [
    ['https://shop.example.com/contact', 'without a path, query, or fragment'],
    ['https://*.example.com', 'Wildcards are not allowed'],
    ['shop.example.com', 'Enter a full origin'],
  ]) {
    await origin.fill(value);
    await page.getByRole('button', { name: 'Create installation' }).click();
    await page.getByRole('alert').filter({ hasText: message }).waitFor();
  }

  // 1–10 origins: add is disabled at 10, remove is disabled at 1.
  await origin.fill('https://shop.example.com');
  assert.equal(await page.getByRole('button', { name: 'Remove website origin 1' }).isDisabled(), true);
  for (let i = 2; i <= 10; i += 1) await page.getByRole('button', { name: 'Add origin' }).click();
  assert.equal(await page.getByRole('button', { name: 'Add origin' }).isDisabled(), true);
  await page.getByRole('button', { name: 'Remove website origin 10' }).click();
  assert.equal(await page.getByRole('button', { name: 'Add origin' }).isDisabled(), false);

  assert.equal(creates(calls).length, 0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.getByRole('heading', { name: 'Create installation' }).count(), 0);
  assert.equal(creates(calls).length, 0);
});

test('submission shows a loading state and a double click creates only one installation', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { page, calls } = await widgetFixture(t, { onCreate: ({ respond }) => gate.then(respond) });
  await openCreateForm(page);
  await fillValidForm(page);

  await page.getByRole('button', { name: 'Create installation' }).dblclick();
  const creating = page.getByRole('button', { name: 'Creating…' });
  await creating.waitFor();
  assert.equal(await creating.isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Cancel' }).isDisabled(), true);
  await page.waitForTimeout(150);
  assert.equal(creates(calls).length, 1);

  release();
  await page.getByRole('status').filter({ hasText: 'Installation created' }).waitFor();
  assert.equal(creates(calls).length, 1);
});

test('API validation, assistant, and permission errors are shown and the form stays editable', async (t) => {
  let mode = 'validation';
  const { page, calls } = await widgetFixture(t, {
    onCreate: ({ send, respond }) => {
      if (mode === 'validation') return send({ error: { code: 'VALIDATION_ERROR', message: 'allowedOrigins must be an array of 1 to 10 origins.' } }, 400);
      if (mode === 'assistant') return send({ error: { code: 'ASSISTANT_NOT_FOUND', message: 'Assistant not found.' } }, 404);
      if (mode === 'forbidden') return send({ error: { code: 'INSUFFICIENT_PERMISSIONS', message: 'You do not have permission to perform this action.' } }, 403);
      return respond();
    },
  });
  await openCreateForm(page);
  await fillValidForm(page);
  const submit = page.getByRole('button', { name: 'Create installation' });

  await submit.click();
  await page.getByRole('alert').filter({ hasText: 'The installation was not created: allowedOrigins must be an array of 1 to 10 origins.' }).waitFor();

  mode = 'assistant';
  await submit.click();
  await page.getByRole('alert').filter({ hasText: 'This assistant no longer exists.' }).waitFor();

  mode = 'forbidden';
  await page.locator('#widget-create-assistant').selectOption(ELIGIBLE);
  await submit.click();
  await page.getByRole('alert').filter({ hasText: 'Only business owners can create widget installations.' }).waitFor();

  mode = 'ok';
  await submit.click();
  await page.getByRole('status').filter({ hasText: 'Installation created' }).waitFor();
  assert.equal(creates(calls).length, 4);
});

test('403 errors show the owner message only for INSUFFICIENT_PERMISSIONS; other errors keep their handling', async (t) => {
  const OWNER_MESSAGE = 'Only business owners can create widget installations.';
  const FALLBACK = 'Unable to create the widget installation. Please try again.';
  let mode = 'insufficient';
  const { page, calls } = await widgetFixture(t, {
    onCreate: ({ route, send, respond }) => {
      if (mode === 'insufficient') return send({ error: { code: 'INSUFFICIENT_PERMISSIONS', message: 'You do not have permission to perform this action.' } }, 403);
      if (mode === 'suspended') return send({ error: { code: 'TENANT_SUSPENDED', message: 'This business account is currently suspended.' } }, 403);
      if (mode === 'access') return send({ error: { code: 'TENANT_ACCESS_DENIED', message: 'You do not have access to this business.' } }, 403);
      if (mode === 'no-body') return route.fulfill({ status: 403, contentType: 'text/plain', body: 'Forbidden' });
      if (mode === 'empty-message') return send({ error: { code: 'TENANT_SUSPENDED', message: '   ' } }, 403);
      if (mode === 'server') return send({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred.' } }, 500);
      if (mode === 'network') return route.abort('connectionrefused');
      return respond();
    },
  });
  await openCreateForm(page);
  await fillValidForm(page);
  const submit = page.getByRole('button', { name: 'Create installation' });
  const submitError = page.locator('.widget-create .ui-alert--danger .ui-alert__body');

  async function expectSubmitError(nextMode, message) {
    mode = nextMode;
    await submit.click();
    await submitError.filter({ hasText: message }).waitFor();
    assert.equal((await submitError.textContent())?.trim(), message, nextMode);
  }

  await expectSubmitError('insufficient', OWNER_MESSAGE);
  await expectSubmitError('suspended', 'This business account is currently suspended.');
  await expectSubmitError('access', 'You do not have access to this business.');
  await expectSubmitError('no-body', FALLBACK);
  await expectSubmitError('empty-message', FALLBACK);
  // Non-403 handling is unchanged: the client/backend message is shown as before.
  await expectSubmitError('server', 'An unexpected error occurred.');
  await expectSubmitError('network', 'Unable to reach the backend API service.');

  assert.equal(creates(calls).length, 7);
  // The form stays usable after every error.
  mode = 'ok';
  await submit.click();
  await page.getByRole('status').filter({ hasText: 'Installation created' }).waitFor();
});

test('operators see installations read-only without a Create installation button', async (t) => {
  const { page, calls } = await widgetFixture(t, { role: 'operator', initial: [installation('business-c')] });
  await page.goto(`${baseUrl}/widget`);
  await page.getByRole('heading', { name: 'Website installation' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Create installation' }).count(), 0);
  assert.equal(await page.getByTestId('widget-installation-id').textContent(), EXISTING_ID);
  await page.getByText('Business owner permission thevai; current template view-only.').waitFor();
  assert.equal(await page.getByRole('radio', { name: /Minimal/ }).isDisabled(), true);
  assert.equal(calls.filter((call) => call.method !== 'GET').length, 0);
});

test('existing template selection and save still work for an owner', async (t) => {
  const { page, calls } = await widgetFixture(t, { initial: [installation('business-a')] });
  await page.goto(`${baseUrl}/widget`);
  await page.getByRole('heading', { name: 'Website installation' }).waitFor();
  const save = page.getByRole('button', { name: 'Save template' });
  assert.equal(await save.isDisabled(), true);
  await page.getByText('Minimal', { exact: true }).click();
  await save.click();
  await page.getByText('Template saved. New visitor sessions use this template.').waitFor();
  const patches = calls.filter((call) => call.method === 'PATCH');
  assert.deepEqual(patches, [{ method: 'PATCH', businessId: 'business-a', itemId: EXISTING_ID, csrf: 'browser-test-csrf', body: { template: 'minimal' } }]);
  assert.equal(await save.isDisabled(), true);
});

test('embed script: brand color and quick replies are added to the copied script', async (t) => {
  const { page } = await widgetFixture(t, { initial: [installation('business-a')] });
  await page.goto(`${baseUrl}/widget`);
  const snippet = page.getByTestId('widget-embed-snippet');
  await snippet.waitFor();
  assert.doesNotMatch(await snippet.textContent(), /data-accent-color|data-quick-replies/);
  await page.locator('#widget-accent-color').fill('#7c3aed');
  await page.locator('#widget-quick-replies').fill('Track my order\nReturn policy');
  const text = await snippet.textContent();
  assert.match(text, /data-accent-color="#7c3aed"/);
  assert.match(text, /data-quick-replies="Track my order\|Return policy">\n<\/script>$/);
  await page.getByRole('button', { name: 'Reset' }).click();
  assert.doesNotMatch(await snippet.textContent(), /data-accent-color/);
});
