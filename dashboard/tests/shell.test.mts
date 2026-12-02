import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { defaultBranding, getBrandInitials, parsePublicBranding } from '../src/config/branding.ts';
import { DASHBOARD_NAV_ITEMS, getRouteTitle, getVisibleNavItems, ROUTES } from '../src/config/routes.ts';
import { ApiClientError } from '../src/services/api/client.ts';
import { getBranding } from '../src/services/api/system.ts';

const sharedBranding = JSON.parse(
  readFileSync(new URL('../../packages/branding/branding.json', import.meta.url), 'utf8'),
);

test('every route title comes from its nav label; login and unknown paths are explicit', () => {
  for (const item of DASHBOARD_NAV_ITEMS) {
    assert.equal(getRouteTitle(item.path), item.label);
  }
  assert.equal(getRouteTitle(ROUTES.conversations), 'Playground & Inbox');
  assert.equal(getRouteTitle(ROUTES.login), 'Sign in');
  assert.equal(getRouteTitle('/does-not-exist'), 'Overview');
  assert.equal(new Set(DASHBOARD_NAV_ITEMS.map((item) => item.path)).size, DASHBOARD_NAV_ITEMS.length);
});

test('integrations nav section groups Web Apps and Mobile Apps without duplicating entries', () => {
  const integrations = DASHBOARD_NAV_ITEMS.filter((item) => item.section === 'integrations');
  assert.deepEqual(
    integrations.map((item) => ({ path: item.path, label: item.label })),
    [
      { path: ROUTES.widget, label: 'Web Apps' },
      { path: ROUTES.mobileApps, label: 'Mobile Apps' },
    ],
  );
  assert.equal(DASHBOARD_NAV_ITEMS.some((item) => item.label === 'Chat Widget'), false);
  assert.equal(getRouteTitle(ROUTES.widget), 'Web Apps');
  assert.equal(getRouteTitle(ROUTES.mobileApps), 'Mobile Apps');

  const ownerPaths = getVisibleNavItems('owner').map((item) => item.path);
  const operatorPaths = getVisibleNavItems('operator').map((item) => item.path);
  assert.ok(ownerPaths.includes(ROUTES.widget));
  assert.ok(ownerPaths.includes(ROUTES.mobileApps));
  assert.ok(operatorPaths.includes(ROUTES.widget));
  assert.ok(operatorPaths.includes(ROUTES.mobileApps));
  assert.ok(ownerPaths.includes(ROUTES.staff));
  assert.ok(!operatorPaths.includes(ROUTES.staff));
});

test('bundled dashboard branding equals the shared packages/branding config', () => {
  assert.deepEqual({ ...defaultBranding }, sharedBranding);
  assert.ok(Object.isFrozen(defaultBranding));
  assert.equal(getBrandInitials(defaultBranding), sharedBranding.shortName.slice(0, 2).toUpperCase());
});

test('parsePublicBranding trims valid input and rejects missing, empty, non-string or oversized fields', () => {
  assert.deepEqual(
    { ...parsePublicBranding({ ...sharedBranding, productName: '  Acme  ', extra: 'ignored' }) },
    { ...sharedBranding, productName: 'Acme' },
  );
  for (const bad of [
    null,
    'OnusSync',
    [],
    {},
    { ...sharedBranding, tagline: undefined },
    { ...sharedBranding, shortName: '   ' },
    { ...sharedBranding, attributionText: 42 },
    { ...sharedBranding, productName: 'x'.repeat(201) },
  ]) {
    assert.equal(parsePublicBranding(bad), null, JSON.stringify(bad));
  }
});

test('getBranding rejects a malformed server body so the shell keeps bundled branding', async () => {
  const originalFetch = globalThis.fetch;
  const respond = (body: unknown) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  };
  try {
    respond({ productName: 'Server Name', shortName: 'SN', tagline: 'T', attributionText: 'A' });
    assert.equal((await getBranding()).productName, 'Server Name');

    respond({ productName: 'Server Name' });
    await assert.rejects(getBranding(), (error: unknown) =>
      error instanceof ApiClientError && error.code === 'INVALID_BRANDING_RESPONSE');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
