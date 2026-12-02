// Staff Dashboard: Mobile Apps page (Mobile 04) against mocked Node.js API responses.
// Requires PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH; see helpers/dashboardFixture.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseUrl, fixture } from './helpers/dashboardFixture.mjs';

const T0 = '2026-12-01T00:00:00.000Z';
const FRONT_DESK = '11111111-1111-4111-8111-111111111111';
const BRANCH_BOT = '22222222-2222-4222-8222-222222222222';
const NEW_ID = '3b6e1f2a-9c8d-4e7f-a1b2-c3d4e5f60718';
const EXISTING_ID = '44444444-4444-4444-8444-444444444444';
const PUBLIC_ID = 'ma_abcdefghijklmnopqrstuvwxyz012345';

function assistantsFor(businessId) {
  const version = (id, name) => ({
    id: `${id}-v`, assistantId: id, businessId, versionNumber: 1, status: 'published', publishedAt: T0, createdAt: T0, updatedAt: T0,
    displayName: name, description: null, systemInstructions: 'Help.', language: 'en', tone: 'friendly', welcomeMessage: 'Hi',
    fallbackMessage: 'Sorry', modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 }, allowedTools: [],
    allowedKnowledgeScopes: ['public'], knowledgeLocationScope: 'business_wide', knowledgeLocationIds: [],
  });
  const base = { businessId, locationId: null, scope: 'business', draftVersion: null };
  return [
    { ...base, id: FRONT_DESK, publishedVersion: version(FRONT_DESK, 'Front Desk') },
    { ...base, id: BRANCH_BOT, publishedVersion: version(BRANCH_BOT, 'Branch Bot') },
  ];
}

function mobileApp(businessId, overrides = {}) {
  return {
    id: EXISTING_ID, businessId, assistantId: FRONT_DESK, publicAppId: PUBLIC_ID, name: 'Shop App', platform: 'android',
    androidPackageName: 'com.northstar.shop', status: 'active', config: { allowAnonymousUsers: true, requireDeviceIntegrity: false },
    activeDeviceCount: 3, createdByUserId: 'user-a', createdAt: T0, updatedAt: T0, ...overrides,
  };
}

async function mobileFixture(t, { role = 'owner', initial = [] } = {}) {
  const store = new Map();
  const calls = [];
  const { page, context } = await fixture(t, {
    role,
    api: ({ route, path, method, send }) => {
      const match = path.match(/^\/businesses\/([^/]+)\/(mobile-apps|assistants)(?:\/([^/]+))?(\/status)?$/);
      if (!match) return undefined;
      const [, businessId, resource, itemId, statusPath] = match;
      if (resource === 'assistants') return itemId ? undefined : send({ businessId, assistants: assistantsFor(businessId) });
      if (!store.has(businessId)) store.set(businessId, initial.map((item) => ({ ...item, businessId })));
      const list = store.get(businessId);
      const request = route.request();
      const body = request.postData() ? request.postDataJSON() : undefined;
      calls.push({ method, businessId, itemId, statusPath: Boolean(statusPath), csrf: request.headers()['x-csrf-token'] ?? null, body });
      if (method === 'GET' && !itemId) return send({ businessId, mobileApps: list });
      if (method === 'POST' && !itemId) {
        if (list.some((item) => item.androidPackageName === body.androidPackageName)) {
          return send({ error: { code: 'MOBILE_APP_PACKAGE_EXISTS', message: 'An app with this Android package name is already registered for this business.' } }, 409);
        }
        const created = mobileApp(businessId, { id: NEW_ID, activeDeviceCount: 0, createdAt: '2026-12-02T00:00:00.000Z', ...body });
        list.unshift(created);
        return send({ businessId, mobileApp: created }, 201);
      }
      const index = list.findIndex((item) => item.id === itemId);
      if (index < 0) return send({ error: { code: 'MOBILE_APP_NOT_FOUND', message: 'Mobile app not found.' } }, 404);
      if (method === 'PUT' && statusPath) list[index] = { ...list[index], status: body.status };
      else if (method === 'PATCH') list[index] = { ...list[index], ...body, config: { ...list[index].config, ...(body.config ?? {}) } };
      else return undefined;
      return send({ businessId, mobileApp: list[index] });
    },
  });
  return { page, context, calls };
}

const writes = (calls) => calls.filter((call) => call.method !== 'GET');

test('owner registers an app with validation, duplicate handling, and copyable public ID', async (t) => {
  const { page, calls } = await mobileFixture(t, { initial: [mobileApp('x')] });
  await page.goto(`${baseUrl}/mobile-apps`);
  await page.getByRole('heading', { name: 'Mobile Apps', level: 1 }).waitFor();
  await page.getByRole('link', { name: 'Mobile Apps' }).first().waitFor();

  await page.getByRole('button', { name: 'Register app' }).click();
  await page.getByRole('heading', { name: 'Register an Android app' }).waitFor();
  await page.getByRole('option', { name: 'Front Desk' }).waitFor({ state: 'attached' });

  // Client-side validation: nothing is sent for an invalid package name.
  await page.locator('#mobile-app-create-name').fill('Clinic App');
  await page.locator('#mobile-app-create-package').fill('com.northstar-clinic');
  await page.locator('#mobile-app-create-assistant').selectOption(FRONT_DESK);
  await page.getByRole('button', { name: 'Register app' }).last().click();
  await page.getByText('Each part must start with a letter and use only letters, digits, or underscores.').waitFor();
  assert.equal(writes(calls).length, 0);

  // Duplicate package: the backend 409 message is shown.
  await page.locator('#mobile-app-create-package').fill('com.northstar.shop');
  await page.getByRole('button', { name: 'Register app' }).last().click();
  await page.getByRole('alert').filter({ hasText: 'already registered for this business' }).waitFor();

  await page.locator('#mobile-app-create-package').fill('com.northstar.clinic');
  await page.locator('#mobile-app-create-requireDeviceIntegrity').check();
  await page.getByRole('button', { name: 'Register app' }).last().click();
  await page.getByText('“Clinic App” is registered.', { exact: false }).waitFor();

  const create = writes(calls).at(-1);
  assert.deepEqual(create, {
    method: 'POST', businessId: 'business-a', itemId: undefined, statusPath: false, csrf: 'browser-test-csrf',
    body: { name: 'Clinic App', androidPackageName: 'com.northstar.clinic', assistantId: FRONT_DESK, config: { allowAnonymousUsers: true, requireDeviceIntegrity: true } },
  });
  assert.equal(await page.getByTestId('mobile-public-app-id').textContent(), PUBLIC_ID);
  await page.locator('.mobile-app-details').getByText('Required', { exact: true }).waitFor();
  assert.equal(await page.locator('.mobile-app-list__item').count(), 2);
});

test('owner edits configuration (package name locked) and disables/enables with confirmation', async (t) => {
  const { page, calls } = await mobileFixture(t, { initial: [mobileApp('x')] });
  await page.goto(`${baseUrl}/mobile-apps`);
  await page.locator('.mobile-app-details').getByText('3', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Edit' }).click();
  assert.equal(await page.locator('#mobile-app-edit-package').isDisabled(), true);
  await page.locator('#mobile-app-edit-assistant').selectOption(BRANCH_BOT);
  await page.locator('#mobile-app-edit-allowAnonymousUsers').uncheck();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Configuration saved.').waitFor();
  assert.deepEqual(writes(calls).at(-1).body, { assistantId: BRANCH_BOT, config: { allowAnonymousUsers: false } });
  await page.locator('.mobile-app-details').getByText('Branch Bot', { exact: true }).waitFor();
  await page.locator('.mobile-app-details').getByText('Not allowed', { exact: true }).waitFor();

  // Disable requires confirmation; cancelling sends nothing.
  await page.getByRole('button', { name: 'Disable', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('every active session on its devices is signed out', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  const before = writes(calls).length;
  await page.getByRole('button', { name: 'Disable', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disable app' }).click();
  await page.getByText('is disabled and its active sessions were signed out', { exact: false }).waitFor();
  assert.equal(writes(calls).length, before + 1);
  assert.deepEqual(writes(calls).at(-1), {
    method: 'PUT', businessId: 'business-a', itemId: EXISTING_ID, statusPath: true, csrf: 'browser-test-csrf', body: { status: 'disabled' },
  });
  await page.locator('.mobile-app-details').getByText('Disabled', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Enable', exact: true }).click();
  await page.getByText('“Shop App” is enabled.').waitFor();
  assert.deepEqual(writes(calls).at(-1).body, { status: 'active' });
});

test('operator sees apps read-only, with no register, edit, or status controls', async (t) => {
  const { page, calls } = await mobileFixture(t, { role: 'operator', initial: [mobileApp('x')] });
  await page.goto(`${baseUrl}/mobile-apps`);
  await page.getByTestId('mobile-public-app-id').waitFor();
  await page.getByText('Only business owners can register or change them.', { exact: false }).waitFor();
  for (const name of ['Register app', 'Edit', 'Disable', 'Enable']) {
    assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, `${name} hidden`);
  }
  assert.equal(writes(calls).length, 0);
});

test('phone width: no horizontal overflow in light and dark themes', async (t) => {
  const { page } = await mobileFixture(t, { initial: [mobileApp('x')] });
  await page.setViewportSize({ width: 390, height: 900 });
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${baseUrl}/mobile-apps`);
    await page.getByTestId('mobile-public-app-id').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `${scheme}: horizontal overflow ${overflow}px`);
  }
});
