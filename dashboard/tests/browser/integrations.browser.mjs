// Browser verification for unified Integrations navigation, Web Apps (Chat Widget + React Web SDK),
// Mobile Apps compatibility, Owner/Operator RBAC, and business switching tenant isolation.
// Requires PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH; see helpers/dashboardFixture.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseUrl, fixture } from './helpers/dashboardFixture.mjs';

const T0 = '2026-12-01T00:00:00.000Z';
const ASSISTANT_A = '11111111-1111-4111-8111-111111111111';
const ASSISTANT_B = '22222222-2222-4222-8222-222222222222';

function makeAssistant(id, businessId, name) {
  return {
    id,
    businessId,
    locationId: null,
    scope: 'business',
    draftVersion: null,
    publishedVersion: {
      id: `${id}-v`,
      assistantId: id,
      businessId,
      versionNumber: 1,
      status: 'published',
      publishedAt: T0,
      createdAt: T0,
      updatedAt: T0,
      displayName: name,
      description: null,
      systemInstructions: 'Help.',
      language: 'en',
      tone: 'friendly',
      welcomeMessage: 'Hi',
      fallbackMessage: 'Sorry',
      modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 },
      allowedTools: [],
      allowedKnowledgeScopes: ['public'],
      knowledgeLocationScope: 'business_wide',
      knowledgeLocationIds: [],
    },
  };
}

function integrationFixture(t, { role = 'owner' } = {}) {
  const installationsByBusiness = {
    'business-a': [
      {
        id: '44444444-4444-4444-8444-444444444444',
        businessId: 'business-a',
        assistantId: ASSISTANT_A,
        name: 'Northstar Website',
        allowedOrigins: ['https://northstar.example.com'],
        template: 'system',
        status: 'active',
        createdByUserId: 'user-a',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    'business-b': [
      {
        id: '55555555-5555-4555-8555-555555555555',
        businessId: 'business-b',
        assistantId: ASSISTANT_B,
        name: 'Beacon Website',
        allowedOrigins: ['https://beacon.example.com'],
        template: 'professional-dark',
        status: 'active',
        createdByUserId: 'user-a',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    'business-c': [
      {
        id: '66666666-6666-4666-8666-666666666666',
        businessId: 'business-c',
        assistantId: ASSISTANT_A,
        name: 'Operator Website',
        allowedOrigins: ['https://operator.example.com'],
        template: 'system',
        status: 'active',
        createdByUserId: 'user-a',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
  };

  const mobileAppsByBusiness = {
    'business-a': [
      {
        id: '77777777-7777-4777-8777-777777777777',
        businessId: 'business-a',
        assistantId: ASSISTANT_A,
        publicAppId: 'ma_northstar0000000000000000000001',
        name: 'PaisiQ Android',
        platform: 'android',
        androidPackageName: 'com.paisiq.app',
        status: 'active',
        config: { allowAnonymousUsers: true, requireDeviceIntegrity: false },
        activeDeviceCount: 4,
        createdByUserId: 'user-a',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    'business-b': [
      {
        id: '88888888-8888-4888-8888-888888888888',
        businessId: 'business-b',
        assistantId: ASSISTANT_B,
        publicAppId: 'ma_beacon00000000000000000000000002',
        name: 'Beacon Android',
        platform: 'android',
        androidPackageName: 'com.beacon.studio',
        status: 'active',
        config: { allowAnonymousUsers: true, requireDeviceIntegrity: true },
        activeDeviceCount: 2,
        createdByUserId: 'user-a',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
    'business-c': [
      {
        id: '99999999-9999-4999-8999-999999999999',
        businessId: 'business-c',
        assistantId: ASSISTANT_A,
        publicAppId: 'ma_operator000000000000000000000003',
        name: 'Operator Android',
        platform: 'android',
        androidPackageName: 'com.operator.app',
        status: 'active',
        config: { allowAnonymousUsers: true, requireDeviceIntegrity: false },
        activeDeviceCount: 1,
        createdByUserId: 'user-a',
        createdAt: T0,
        updatedAt: T0,
      },
    ],
  };

  return fixture(t, {
    role,
    api: ({ path, send }) => {
      const match = path.match(/^\/businesses\/([^/]+)\/(widget-installations|mobile-apps|assistants)$/);
      if (!match) return undefined;
      const [, businessId, resource] = match;
      if (resource === 'assistants') {
        const id = businessId === 'business-b' ? ASSISTANT_B : ASSISTANT_A;
        return send({ businessId, assistants: [makeAssistant(id, businessId, 'Front Desk')] });
      }
      if (resource === 'widget-installations') {
        return send({ businessId, installations: installationsByBusiness[businessId] ?? [] });
      }
      if (resource === 'mobile-apps') {
        return send({ businessId, mobileApps: mobileAppsByBusiness[businessId] ?? [] });
      }
      return undefined;
    },
  });
}

test('owner navigates INTEGRATIONS -> Web Apps & Mobile Apps, sees React Web SDK Coming Soon, and switches business cleanly', async (t) => {
  const { page } = await integrationFixture(t, { role: 'owner' });
  await page.goto(`${baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Overview' }).waitFor();

  const nav = page.getByRole('navigation', { name: 'Dashboard navigation' });
  await nav.getByText('Integrations', { exact: true }).waitFor();
  assert.equal(await nav.getByRole('link', { name: 'Chat Widget' }).count(), 0);

  await nav.getByRole('link', { name: 'Web Apps', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Web Apps', exact: true }).first().waitFor();

  // Existing Chat Widget section
  await page.getByRole('heading', { level: 2, name: 'Chat Widget' }).waitFor();
  await page.getByTestId('widget-installation-id').waitFor();
  assert.equal(await page.getByTestId('widget-installation-id').textContent(), '44444444-4444-4444-8444-444444444444');
  await page.getByText('https://northstar.example.com').waitFor();
  await page.getByRole('button', { name: 'Create installation' }).waitFor();

  // React Web SDK Coming Soon card
  await page.getByRole('heading', { level: 2, name: 'React Web SDK' }).waitFor();
  await page.getByText('React / Next.js', { exact: true }).waitFor();
  await page.getByText('Browser session', { exact: true }).waitFor();
  await page.getByText('wa_...', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('Coming Soon', { exact: true }).count(), 2);

  // Switch business to Beacon Studio -> tenant isolation on Web Apps
  await page.locator('#workspace-switcher-select').selectOption('business-b');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="widget-installation-id"]')?.textContent === '55555555-5555-4555-8555-555555555555',
  );
  await page.getByText('https://beacon.example.com').waitFor();
  assert.equal(await page.getByText('https://northstar.example.com').count(), 0);

  // Navigate to Mobile Apps under INTEGRATIONS -> tenant isolation preserved
  await nav.getByRole('link', { name: 'Mobile Apps', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Mobile Apps', exact: true }).first().waitFor();
  await page.locator('.mobile-app-details').getByText('com.beacon.studio').waitFor();
  await page.getByRole('button', { name: 'Register app' }).waitFor();

  // Switch back to Northstar Dental -> PaisiQ Android visible
  await page.locator('#workspace-switcher-select').selectOption('business-a');
  await page.locator('.mobile-app-details').getByText('com.paisiq.app').waitFor();
  assert.equal(await page.getByText('com.beacon.studio').count(), 0);
});

test('operator sees Web Apps and Mobile Apps read-only without owner actions or Staff & Access link', async (t) => {
  const { page } = await integrationFixture(t, { role: 'operator' });
  await page.goto(`${baseUrl}/widget`);
  await page.getByRole('heading', { level: 1, name: 'Web Apps', exact: true }).first().waitFor();

  const nav = page.getByRole('navigation', { name: 'Dashboard navigation' });
  assert.equal(await nav.getByRole('link', { name: 'Staff & Access' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Create installation' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Save template' }).count(), 0);
  await page.getByText('Business owner permission is required to register and manage React Web SDK integrations when available.').waitFor();

  await nav.getByRole('link', { name: 'Mobile Apps', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Mobile Apps', exact: true }).first().waitFor();
  await page.locator('.mobile-app-details').getByText('com.operator.app').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Register app' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Edit' }).count(), 0);
});

