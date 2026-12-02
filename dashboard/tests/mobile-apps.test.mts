import assert from 'node:assert/strict';
import test from 'node:test';
import type { UserMembershipSummary } from '../src/features/auth/types.ts';
import { createMobileApp, listMobileApps, setMobileAppStatus, updateMobileApp } from '../src/features/mobile-apps/api.ts';
import type { MobileApp } from '../src/features/mobile-apps/types.ts';
import {
  checkAndroidPackageName,
  emptyMobileAppForm,
  formFromMobileApp,
  hasChanges,
  validateCreateMobileAppForm,
  validateEditMobileAppForm,
} from '../src/features/mobile-apps/validation.ts';
import { ApiClientError, setCsrfToken } from '../src/services/api/client.ts';

const ASSISTANT_ID = '8f1c2d3e-4a5b-4c6d-8e7f-901234567890';
const OTHER_ASSISTANT = '9a1c2d3e-4a5b-4c6d-8e7f-901234567891';
const APP_ID = '3b6e1f2a-9c8d-4e7f-a1b2-c3d4e5f60718';
const owner: UserMembershipSummary = { membershipId: 'm-1', businessId: 'biz-1', businessName: 'Northstar', role: 'owner' };
const operator: UserMembershipSummary = { ...owner, membershipId: 'm-2', role: 'operator' };
const assistants = new Set([ASSISTANT_ID, OTHER_ASSISTANT]);

const DEFAULT_UI_CONFIG = {
  mode: 'prebuilt' as const,
  theme: 'light' as const,
  primaryColor: '#1A56DB',
  secondaryColor: '#0F766E',
  logoUrl: null,
  headerTitle: 'Support Chat',
  welcomeMessage: '',
  language: 'en',
  showHandoff: true,
  suggestedQuestions: [],
  composer: { placeholder: 'Ask a question…', borderRadius: 12 },
};

function serialized(overrides: Record<string, unknown> = {}) {
  return {
    id: APP_ID, businessId: 'biz-1', assistantId: ASSISTANT_ID, publicAppId: 'ma_abcdefghijklmnopqrstuvwxyz012345',
    name: 'Shop App', platform: 'android', androidPackageName: 'com.northstar.shop', status: 'active',
    config: { allowAnonymousUsers: true, requireDeviceIntegrity: false, ui: DEFAULT_UI_CONFIG }, activeDeviceCount: 2,
    createdByUserId: 'user-1', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...overrides,
  };
}
const app = (overrides: Record<string, unknown> = {}) => serialized(overrides) as unknown as MobileApp;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('checkAndroidPackageName mirrors the backend application ID rules', () => {
  for (const ok of ['com.example', 'com.example.shop', ' in.co.Shop_App2 ']) assert.equal(checkAndroidPackageName(ok), null, ok);
  for (const bad of ['', 'shop', 'com.', 'com..x', '1com.x', 'com.1x', 'com.ex-ample', 'com.ex ample', `com.${'a'.repeat(260)}`]) {
    assert.equal(typeof checkAndroidPackageName(bad), 'string', bad);
  }
});

test('create form: trims values, requires a business assistant, and builds the exact payload', () => {
  const values = { ...emptyMobileAppForm(), name: '  Shop App ', androidPackageName: ' com.northstar.shop ', assistantId: ASSISTANT_ID };
  assert.deepEqual(validateCreateMobileAppForm(values, assistants), {
    errors: {},
    payload: {
      name: 'Shop App',
      androidPackageName: 'com.northstar.shop',
      assistantId: ASSISTANT_ID,
      config: { allowAnonymousUsers: true, requireDeviceIntegrity: false, ui: DEFAULT_UI_CONFIG },
    },
  });
  const bad = validateCreateMobileAppForm({ ...emptyMobileAppForm(), assistantId: 'foreign' }, assistants);
  assert.equal(bad.payload, null);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['androidPackageName', 'assistantId', 'name']);
});

test('edit form sends only changed fields and never the package name', () => {
  const saved = app();
  const initialForm = formFromMobileApp(saved);
  assert.equal(hasChanges(validateEditMobileAppForm(saved, initialForm, assistants).payload), false);
  const values = {
    ...initialForm,
    name: 'Shop',
    androidPackageName: 'com.evil.change',
    config: { ...initialForm.config, allowAnonymousUsers: false, requireDeviceIntegrity: false },
  };
  assert.deepEqual(validateEditMobileAppForm(saved, values, assistants).payload, { name: 'Shop', config: { allowAnonymousUsers: false } });
  assert.equal(validateEditMobileAppForm(saved, { ...values, name: ' ' }, assistants).payload, null);
});

test('API: list/create/update/status verify the business and send CSRF on writes', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; csrf: string | null; body: unknown }[] = [];
  try {
    setCsrfToken('csrf-mobile-token');
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: String(input), method, csrf: new Headers(init?.headers).get('X-CSRF-Token'), body });
      if (method === 'GET') return json({ businessId: 'biz-1', mobileApps: [serialized()] });
      if (method === 'POST') return json({ businessId: 'biz-1', mobileApp: serialized() }, 201);
      if (method === 'PUT') return json({ businessId: 'biz-1', mobileApp: serialized({ status: body.status }) });
      return json({ businessId: 'biz-1', mobileApp: serialized({ name: body.name }) });
    }) as typeof fetch;

    const list = await listMobileApps('biz-1');
    assert.equal(list[0]!.publicAppId, 'ma_abcdefghijklmnopqrstuvwxyz012345');
    await createMobileApp(owner, { name: 'Shop App', androidPackageName: 'com.northstar.shop', assistantId: ASSISTANT_ID, config: { allowAnonymousUsers: true, requireDeviceIntegrity: false } });
    assert.equal((await updateMobileApp(owner, APP_ID, { name: 'Renamed' })).name, 'Renamed');
    assert.equal((await setMobileAppStatus(owner, APP_ID, 'disabled')).status, 'disabled');

    assert.match(calls[0]!.url, /\/businesses\/biz-1\/mobile-apps$/);
    assert.equal(calls[1]!.method, 'POST');
    assert.equal(calls[1]!.csrf, 'csrf-mobile-token');
    assert.equal('businessId' in (calls[1]!.body as object), false, 'business ID is never sent in the body');
    assert.match(calls[3]!.url, new RegExp(`/mobile-apps/${APP_ID}/status$`));
    assert.deepEqual(calls[3]!.body, { status: 'disabled' });
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('API rejects foreign-business responses and blocks operator writes before any request', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = (async () => {
      requests += 1;
      return json({ businessId: 'biz-1', mobileApps: [serialized({ businessId: 'foreign-biz' })] });
    }) as typeof fetch;
    await assert.rejects(listMobileApps('biz-1'), (error: unknown) => error instanceof ApiClientError && error.code === 'INVALID_MOBILE_APP_RESPONSE');

    globalThis.fetch = (async () => { requests += 1; return json({ businessId: 'biz-1', mobileApp: serialized({ status: 'active' }) }); }) as typeof fetch;
    await assert.rejects(setMobileAppStatus(owner, APP_ID, 'disabled'), (error: unknown) => error instanceof ApiClientError && error.code === 'INVALID_MOBILE_APP_RESPONSE');

    const before = requests;
    await assert.rejects(createMobileApp(operator, { name: 'x', androidPackageName: 'com.x.y', assistantId: ASSISTANT_ID, config: { allowAnonymousUsers: true, requireDeviceIntegrity: false } }),
      (error: unknown) => error instanceof ApiClientError && error.code === 'INSUFFICIENT_PERMISSIONS');
    await assert.rejects(setMobileAppStatus(operator, APP_ID, 'disabled'), (error: unknown) => error instanceof ApiClientError && error.status === 403);
    assert.equal(requests, before);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
