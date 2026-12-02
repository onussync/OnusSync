import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeStoredConfig,
  resolveMobileUiConfig,
  validateUpdateMobileAppInput,
} from '../dist/modules/mobile-apps/mobile-apps.validation.js';
import { validateUpdateSettingsBody } from '../dist/modules/platform-admin/settings.validation.js';
import { handleGetMobileConfig } from '../dist/modules/mobile-config/mobile-config.routes.js';

test('validateUpdateMobileAppInput accepts valid UI config and rejects invalid values', () => {
  const valid = validateUpdateMobileAppInput({
    config: {
      ui: {
        mode: 'customizable',
        theme: 'dark',
        primaryColor: '#7c3aed',
        secondaryColor: '#0f766e',
        logoUrl: 'https://example.com/logo.png',
        headerTitle: 'Acme Help',
        welcomeMessage: 'How can we help?',
        language: 'ta',
        showHandoff: false,
        suggestedQuestions: ['Track order', 'Refund policy'],
        composer: { placeholder: 'Type here…', borderRadius: 16 },
      },
    },
  });

  assert.equal(valid.config?.ui?.primaryColor, '#7C3AED');
  assert.equal(valid.config?.ui?.language, 'ta');
  assert.equal(valid.config?.ui?.composer?.borderRadius, 16);

  assert.throws(
    () => validateUpdateMobileAppInput({ config: { ui: { primaryColor: 'red' } } }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateUpdateMobileAppInput({ config: { ui: { mode: 'invalid' } } }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateUpdateMobileAppInput({ config: { ui: { logoUrl: 'javascript:alert(1)' } } }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateUpdateMobileAppInput({ config: { ui: { composer: { borderRadius: 99 } } } }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateUpdateMobileAppInput({ config: { ui: { suggestedQuestions: ['1', '2', '3', '4', '5', '6', '7'] } } }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

test('resolveMobileUiConfig merges platform defaults and tenant-specific overrides', () => {
  const resolved = resolveMobileUiConfig(
    { mode: 'prebuilt', theme: 'dark', primaryColor: '#111111', language: 'ta' },
    { headerTitle: 'Tenant Support', showHandoff: false },
  );

  assert.equal(resolved.mode, 'prebuilt');
  assert.equal(resolved.theme, 'dark');
  assert.equal(resolved.primaryColor, '#111111');
  assert.equal(resolved.language, 'ta');
  assert.equal(resolved.headerTitle, 'Tenant Support');
  assert.equal(resolved.showHandoff, false);
});

test('normalizeStoredConfig strips unknown keys and invalid UI fields', () => {
  const normalized = normalizeStoredConfig({
    allowAnonymousUsers: false,
    unknownSecret: 'leak',
    ui: {
      theme: 'dark',
      primaryColor: 'not-a-color',
      logoUrl: 'ftp://bad.example.com/a.png',
      headerTitle: 'Safe Title',
    },
  });

  assert.equal(normalized.allowAnonymousUsers, false);
  assert.equal('unknownSecret' in normalized, false);
  assert.equal(normalized.ui?.theme, 'dark');
  assert.equal(normalized.ui?.primaryColor, undefined);
  assert.equal(normalized.ui?.logoUrl, undefined);
  assert.equal(normalized.ui?.headerTitle, 'Safe Title');
});

test('platform settings validation accepts mobile UI defaults and rejects invalid values', () => {
  const valid = validateUpdateSettingsBody('widget', {
    reason: 'Set default mobile UI theme',
    settings: {
      mobileUiDefaultMode: 'customizable',
      mobileUiDefaultTheme: 'dark',
      mobileUiDefaultPrimaryColor: '#2563EB',
      mobileUiDefaultLanguage: 'ta',
      mobileUiDefaultShowHandoff: false,
    },
  });

  assert.equal(valid.settings.mobileUiDefaultMode, 'customizable');
  assert.equal(valid.settings.mobileUiDefaultTheme, 'dark');

  assert.throws(
    () =>
      validateUpdateSettingsBody('widget', {
        reason: 'Bad color',
        settings: { mobileUiDefaultPrimaryColor: 'blue' },
      }),
    (err) => err.code === 'INVALID_SETTING_VALUE',
  );
});

test('handleGetMobileConfig rejects missing or invalid publicAppId', async () => {
  const res = { set: () => {}, status: () => res, json: () => res };
  await assert.rejects(
    () => handleGetMobileConfig({ query: {} }, res),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
  await assert.rejects(
    () => handleGetMobileConfig({ query: { publicAppId: 'short' } }, res),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
  );
});

