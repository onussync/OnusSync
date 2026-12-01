import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  validateResetSettingsBody,
  validateSettingsCategory,
  validateUpdateSettingsBody,
} from '../dist/modules/platform-admin/settings.validation.js';
import { HttpError } from '../dist/utils/http-error.js';

test('platform settings allow only known categories and editable keys', () => {
  assert.equal(validateSettingsCategory('general'), 'general');
  assert.throws(() => validateSettingsCategory('arbitrary'), (error) => error instanceof HttpError && error.code === 'INVALID_SETTINGS_CATEGORY');

  const update = validateUpdateSettingsBody('general', {
    settings: { platformDisplayName: '  OnusSync Platform  ', maintenanceMode: true },
    reason: 'Incident response',
  });
  assert.deepEqual(update.settings, { platformDisplayName: 'OnusSync Platform', maintenanceMode: true });

  assert.throws(
    () => validateUpdateSettingsBody('general', { settings: { arbitraryKey: 'value' }, reason: 'Test' }),
    (error) => error instanceof HttpError && error.code === 'UNSUPPORTED_SETTING',
  );
  assert.throws(
    () => validateUpdateSettingsBody('security', { settings: { sessionLifetime: '1ms' }, reason: 'Test' }),
    (error) => error instanceof HttpError && error.code === 'UNSUPPORTED_SETTING',
  );
});

test('platform settings validate values, reasons, and explicit reset confirmation', () => {
  for (const supportEmail of ['', 'not-an-email']) {
    assert.throws(
      () => validateUpdateSettingsBody('general', { settings: { supportEmail }, reason: 'Update contact' }),
      HttpError,
    );
  }
  assert.throws(
    () => validateUpdateSettingsBody('general', { settings: { supportWebsiteUrl: 'javascript:alert(1)' }, reason: 'Update link' }),
    HttpError,
  );
  assert.throws(
    () => validateUpdateSettingsBody('general', { settings: { platformDisplayName: 'x' }, reason: '   ' }),
    HttpError,
  );
  assert.throws(() => validateResetSettingsBody({ confirmation: 'yes', reason: 'Reset' }), HttpError);
  assert.deepEqual(validateResetSettingsBody({ confirmation: 'RESET', reason: 'Restore safe defaults' }), {
    reason: 'Restore safe defaults',
  });
});
