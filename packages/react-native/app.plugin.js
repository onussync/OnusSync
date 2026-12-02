'use strict';
// Expo config plugin for @onus-sync/react-native (Android release hardening).
// Add "@onus-sync/react-native" to `plugins` in app.json. On `expo prebuild` it:
//   1. Excludes the SDK's encrypted token store from cloud backup and device transfer.
//   2. Adds upload-key signing for release builds, read from Gradle properties or environment
//      variables. No credentials or keystores are ever written into the generated project.
// Debug builds are not affected.

const fs = require('node:fs');
const path = require('node:path');

const SECURE_STORE_FILE = 'onussync_secure_store.xml';
const DATA_EXTRACTION_RULES = 'onussync_data_extraction_rules';
const FULL_BACKUP_CONTENT = 'onussync_backup_rules';

const SIGNING_BEGIN = '// >>> onussync-release-signing (managed by @onus-sync/react-native) >>>';
const SIGNING_END = '// <<< onussync-release-signing <<<';

const dataExtractionRulesXml = `<?xml version="1.0" encoding="utf-8"?>
<!-- Managed by @onus-sync/react-native. Android 12+ (API 31+). -->
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="sharedpref" path="${SECURE_STORE_FILE}" />
  </cloud-backup>
  <device-transfer>
    <exclude domain="sharedpref" path="${SECURE_STORE_FILE}" />
  </device-transfer>
</data-extraction-rules>
`;

const fullBackupContentXml = `<?xml version="1.0" encoding="utf-8"?>
<!-- Managed by @onus-sync/react-native. Android 11 and lower (API < 31). -->
<full-backup-content>
  <exclude domain="sharedpref" path="${SECURE_STORE_FILE}" />
</full-backup-content>
`;

// Groovy appended to android/app/build.gradle. Credentials come from Gradle properties
// (-P flags or ~/.gradle/gradle.properties) or environment variables, never from the repo.
const signingBlock = `${SIGNING_BEGIN}
def onussyncProp = { String name -> (findProperty(name) ?: System.getenv(name))?.toString()?.trim() }
def onussyncSigningKeys = ['ONUSSYNC_UPLOAD_STORE_FILE', 'ONUSSYNC_UPLOAD_STORE_PASSWORD', 'ONUSSYNC_UPLOAD_KEY_ALIAS', 'ONUSSYNC_UPLOAD_KEY_PASSWORD']
def onussyncMissing = onussyncSigningKeys.findAll { !onussyncProp(it) }
if (onussyncMissing.isEmpty()) {
  def onussyncStore = new File(onussyncProp('ONUSSYNC_UPLOAD_STORE_FILE'))
  if (!onussyncStore.isAbsolute()) onussyncStore = new File(rootProject.projectDir, onussyncStore.path)
  if (!onussyncStore.isFile()) {
    throw new GradleException('ONUSSYNC_UPLOAD_STORE_FILE does not point to an existing keystore file.')
  }
  android.signingConfigs.create('onussyncUpload') {
    storeFile onussyncStore
    storePassword onussyncProp('ONUSSYNC_UPLOAD_STORE_PASSWORD')
    keyAlias onussyncProp('ONUSSYNC_UPLOAD_KEY_ALIAS')
    keyPassword onussyncProp('ONUSSYNC_UPLOAD_KEY_PASSWORD')
  }
  android.buildTypes.release.signingConfig = android.signingConfigs.onussyncUpload
} else if (gradle.startParameter.taskNames.any { it =~ /(?i)(assemble|bundle|install|package)\\w*release/ } &&
    onussyncProp('ONUSSYNC_ALLOW_DEBUG_SIGNED_RELEASE') != 'true') {
  throw new GradleException('OnusSync release signing is not configured (missing: ' + onussyncMissing.join(', ') +
    '). Set them as Gradle properties or environment variables, or pass -PONUSSYNC_ALLOW_DEBUG_SIGNED_RELEASE=true ' +
    'for a local, non-distributable build. See docs/release-signing.md.')
}
${SIGNING_END}
`;

/** Returns build.gradle contents with the signing block added (or refreshed). Idempotent. */
function applySigningBlock(contents) {
  const begin = contents.indexOf(SIGNING_BEGIN);
  const end = contents.indexOf(SIGNING_END);
  if (begin !== -1 && end > begin) {
    return contents.slice(0, begin) + signingBlock.trimEnd() + contents.slice(end + SIGNING_END.length);
  }
  return `${contents.trimEnd()}\n\n${signingBlock}`;
}

/** Sets the two backup attributes unless the app already points them at something else. */
function applyBackupAttributes(application, warn) {
  const attrs = application.$;
  const wanted = {
    'android:dataExtractionRules': `@xml/${DATA_EXTRACTION_RULES}`,
    'android:fullBackupContent': `@xml/${FULL_BACKUP_CONTENT}`,
  };
  for (const [name, value] of Object.entries(wanted)) {
    if (attrs[name] && attrs[name] !== value) {
      warn(`${name} is already ${attrs[name]}; add the OnusSync exclusion for ${SECURE_STORE_FILE} to it manually.`);
    } else {
      attrs[name] = value;
    }
  }
}

// Resolve from the SDK first, then from the app project (covers linked/symlinked installs).
function requireExpoConfigPlugins() {
  try {
    return require('expo/config-plugins');
  } catch {
    return require(require.resolve('expo/config-plugins', { paths: [process.cwd()] }));
  }
}

function withOnusSync(config) {
  // Required lazily so the helpers above can be unit-tested without Expo installed.
  const { withAndroidManifest, withAppBuildGradle, withDangerousMod, AndroidConfig } = requireExpoConfigPlugins();

  config = withAndroidManifest(config, (cfg) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    applyBackupAttributes(application, (message) => console.warn(`[@onus-sync/react-native] ${message}`));
    return cfg;
  });

  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const xmlDir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(path.join(xmlDir, `${DATA_EXTRACTION_RULES}.xml`), dataExtractionRulesXml);
      fs.writeFileSync(path.join(xmlDir, `${FULL_BACKUP_CONTENT}.xml`), fullBackupContentXml);
      return cfg;
    },
  ]);

  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('@onus-sync/react-native: only Groovy android/app/build.gradle is supported; add the signing setup manually (docs/release-signing.md).');
    }
    cfg.modResults.contents = applySigningBlock(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withOnusSync;
module.exports.applySigningBlock = applySigningBlock;
module.exports.applyBackupAttributes = applyBackupAttributes;
module.exports.dataExtractionRulesXml = dataExtractionRulesXml;
module.exports.fullBackupContentXml = fullBackupContentXml;
