// Mobile 04: pure validation for staff mobile app configuration.
import assert from 'node:assert/strict';
import test from 'node:test';

// The repository module loads env at import time; no database connection is made here.
Object.assign(process.env, {
  PORT: '3000',
  NODE_ENV: 'test',
  CORS_ORIGIN: 'http://localhost:5173',
  AI_SERVICE_URL: 'http://127.0.0.1:8001',
  AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
  DATABASE_URL: 'postgresql://test:example-password@127.0.0.1:9/never_used',
});

const {
  isValidAndroidPackageName,
  normalizeStoredConfig,
  validateCreateMobileAppInput,
  validateMobileAppStatusInput,
  validateUpdateMobileAppInput,
} = await import('../dist/modules/mobile-apps/mobile-apps.validation.js');
const { generatePublicAppId } = await import('../dist/modules/mobile-apps/mobile-apps.repository.js');

const ASSISTANT = '7f9c1b9e-3f0a-4c55-9a59-0a3c1d2e4b5f';
const codeOf = (fn) => {
  try { fn(); } catch (error) { return error.code; }
  return 'NO_ERROR';
};

test('Android package names follow the application ID rules', () => {
  for (const ok of ['com.example', 'com.example.shop', 'in.co.Shop_App2', 'a.b', `com.${'a'.repeat(200)}`]) {
    assert.equal(isValidAndroidPackageName(ok), true, ok);
  }
  for (const bad of ['', 'com', 'com.', '.com', 'com..x', '1com.x', 'com.1x', 'com.ex-ample', 'com.ex ample',
    ' com.x', 'com.x ', 'com.é', '_com.x', 'com/x', `com.${'a'.repeat(252)}`, 7, null, undefined, ['com.x']]) {
    assert.equal(isValidAndroidPackageName(bad), false, JSON.stringify(bad));
  }
});

test('create input: trims name, fills default config, rejects unknown or tenant fields', () => {
  assert.deepEqual(validateCreateMobileAppInput({ name: ' Shop ', androidPackageName: 'com.x.shop', assistantId: ASSISTANT }), {
    name: 'Shop', androidPackageName: 'com.x.shop', assistantId: ASSISTANT,
    config: { allowAnonymousUsers: true, requireDeviceIntegrity: false },
  });
  const base = { name: 'Shop', androidPackageName: 'com.x.shop', assistantId: ASSISTANT };
  for (const body of [null, [], 'x', { ...base, businessId: ASSISTANT }, { ...base, publicAppId: 'ma_x' },
    { ...base, config: { extra: true } }, { ...base, config: { allowAnonymousUsers: 1 } }, { ...base, assistantId: 'x' },
    { ...base, name: '   ' }, { ...base, androidPackageName: 'shop' }]) {
    assert.equal(codeOf(() => validateCreateMobileAppInput(body)), 'VALIDATION_ERROR', JSON.stringify(body));
  }
});

test('update input: package name and status are not editable here; empty patch rejected', () => {
  assert.deepEqual(validateUpdateMobileAppInput({ config: { requireDeviceIntegrity: true } }), {
    config: { requireDeviceIntegrity: true },
  });
  for (const body of [{}, { androidPackageName: 'com.y.z' }, { status: 'disabled' }, { config: null }, { foo: 1 }]) {
    assert.equal(codeOf(() => validateUpdateMobileAppInput(body)), 'VALIDATION_ERROR', JSON.stringify(body));
  }
});

test('status input accepts only active or disabled', () => {
  assert.equal(validateMobileAppStatusInput({ status: 'active' }), 'active');
  assert.equal(validateMobileAppStatusInput({ status: 'disabled' }), 'disabled');
  for (const body of [{}, { status: 'paused' }, { status: 'active', extra: 1 }]) {
    assert.equal(codeOf(() => validateMobileAppStatusInput(body)), 'VALIDATION_ERROR');
  }
});

test('stored config is read defensively and public IDs match the 0038 constraint', () => {
  assert.deepEqual(normalizeStoredConfig({ allowAnonymousUsers: 'yes', injected: true }), {
    allowAnonymousUsers: true, requireDeviceIntegrity: false,
  });
  assert.deepEqual(normalizeStoredConfig(null), { allowAnonymousUsers: true, requireDeviceIntegrity: false });
  const ids = new Set(Array.from({ length: 50 }, generatePublicAppId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{16,64}$/);
});
