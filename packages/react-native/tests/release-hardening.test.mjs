// Android release hardening: signing block, backup exclusions, consumer R8 rules, tarball contents.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = createRequire(import.meta.url)('../app.plugin.js');

test('signing block is idempotent and holds no credentials', () => {
  const base = 'android {\n}\n';
  const once = plugin.applySigningBlock(base);
  assert.equal(plugin.applySigningBlock(once), once);
  assert.equal(once.split('onussync-release-signing (managed').length - 1, 1);
  for (const name of ['STORE_FILE', 'STORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD']) {
    assert.ok(once.includes(`ONUSSYNC_UPLOAD_${name}`));
  }
  assert.doesNotMatch(once, /storePassword\s+['"]/);
  assert.doesNotMatch(once, /signingConfigs\.debug/);
  assert.ok(once.includes('ONUSSYNC_ALLOW_DEBUG_SIGNED_RELEASE'));
});

test('backup rules exclude the secure store from cloud backup and device transfer', () => {
  const rules = plugin.dataExtractionRulesXml;
  assert.match(rules, /<cloud-backup>\s*<exclude domain="sharedpref" path="onussync_secure_store\.xml" \/>/);
  assert.match(rules, /<device-transfer>\s*<exclude domain="sharedpref" path="onussync_secure_store\.xml" \/>/);
  assert.match(plugin.fullBackupContentXml, /<exclude domain="sharedpref" path="onussync_secure_store\.xml" \/>/);
  // The file name must match the Kotlin module's PREFS_NAME.
  const kotlin = readFileSync(resolve(root, 'android/src/main/java/com/onussync/reactnative/OnusSyncSecurityModule.kt'), 'utf8');
  assert.match(kotlin, /PREFS_NAME = "onussync_secure_store"/);
});

test('backup attributes are set, but an existing app-owned rule is never overwritten', () => {
  const fresh = { $: {} };
  plugin.applyBackupAttributes(fresh, () => assert.fail('no warning expected'));
  assert.equal(fresh.$['android:dataExtractionRules'], '@xml/onussync_data_extraction_rules');
  assert.equal(fresh.$['android:fullBackupContent'], '@xml/onussync_backup_rules');

  const warnings = [];
  const custom = { $: { 'android:dataExtractionRules': '@xml/mine' } };
  plugin.applyBackupAttributes(custom, (message) => warnings.push(message));
  assert.equal(custom.$['android:dataExtractionRules'], '@xml/mine');
  assert.equal(warnings.length, 1);
});

test('consumer rules keep the security package, module and @ReactMethod members', () => {
  const rules = readFileSync(resolve(root, 'android/consumer-rules.pro'), 'utf8');
  assert.match(rules, /-keep class com\.onussync\.reactnative\.OnusSyncSecurityPackage/);
  assert.match(rules, /-keep class com\.onussync\.reactnative\.OnusSyncSecurityModule/);
  assert.match(rules, /@com\.facebook\.react\.bridge\.ReactMethod <methods>;/);
  assert.match(readFileSync(resolve(root, 'android/build.gradle'), 'utf8'), /consumerProguardFiles 'consumer-rules\.pro'/);
});

test('npm pack ships the config plugin and consumer rules', () => {
  const [manifest] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' }));
  const paths = manifest.files.map((file) => file.path);
  assert.ok(paths.includes('app.plugin.js'));
  assert.ok(paths.includes('android/consumer-rules.pro'));
  assert.deepEqual(paths.filter((path) => /\.(keystore|jks|p12)$|google-services\.json/.test(path)), []);
});
