// Mobile 12: the published tarball must never contain Gradle build output (found by `npm pack --dry-run`).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('npm pack ships sources and docs but no Android build output', () => {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' });
  const [manifest] = JSON.parse(output);
  const paths = manifest.files.map((file) => file.path);

  assert.ok(paths.includes('android/build.gradle'));
  assert.ok(paths.includes('dist/index.js'));
  assert.deepEqual(paths.filter((path) => path.startsWith('android/build/') || path.includes('.gradle/')), []);
  assert.deepEqual(paths.filter((path) => /(^|\/)(\.env|node_modules|tests?)\//.test(path)), []);
});
