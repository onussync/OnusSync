// Regression for the Mobile 04 incident: a live test ran migrations against the runtime (Neon)
// DATABASE_URL from backend/.env. No case here opens a database connection.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parse } from 'dotenv';
import { RUNTIME_ENV_FILE, databaseIdentity, resolveTestDatabaseUrl, withSearchPath } from './helpers/test-database.mjs';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const PRODUCTION_LIKE = 'postgresql://app:secret@ep-example-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
// Unreachable (discard port): if anything ever connected with it, it would fail, not hit a real DB.
const SENTINEL = 'postgresql://sentinel:sentinel@127.0.0.1:9/never_used';

function withEnvFile(t, contents) {
  const directory = mkdtempSync(join(tmpdir(), 'onussync-env-guard-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, '.env');
  writeFileSync(file, contents);
  return file;
}

test('without TEST_DATABASE_URL a live test is skipped even when DATABASE_URL is set', (t) => {
  const envFile = withEnvFile(t, `DATABASE_URL=${PRODUCTION_LIKE}\n`);
  const result = resolveTestDatabaseUrl({ env: { DATABASE_URL: PRODUCTION_LIKE }, envFile });
  assert.equal(result.url, undefined);
  assert.match(result.skip, /TEST_DATABASE_URL is not configured/);
  assert.match(resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: '  ' }, envFile }).skip, /not configured/);
});

test('TEST_DATABASE_URL pointing at the backend/.env runtime database is refused', (t) => {
  const envFile = withEnvFile(t, `DATABASE_URL=${PRODUCTION_LIKE}\n`);
  // Different credentials, case, default port, and query options still identify the same database.
  for (const candidate of [
    PRODUCTION_LIKE,
    'postgres://other:pw@EP-EXAMPLE-POOLER.ap-southeast-1.aws.neon.tech:5432/neondb',
    'postgresql://app:secret@ep-example-pooler.ap-southeast-1.aws.neon.tech/neondb?options=-c%20search_path%3Dx',
  ]) {
    assert.throws(() => resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: candidate }, envFile }), /runtime database configured in backend\/\.env/);
  }
  const local = 'postgresql://onussync_test:pw@127.0.0.1:5434/onussync_test';
  assert.deepEqual(resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: local }, envFile }), { url: local });
  assert.throws(() => resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: 'mysql://x@y/z' }, envFile }), /postgres/);
  for (const unsafe of [
    'postgresql://tester:pw@test-db.example.test:5432/onussync',
    'postgresql://tester:pw@another-db.example.test:5432/sample',
    'postgresql://tester:pw@127.0.0.1:5432/onussync',
    'postgresql://tester:pw@127.0.0.1:5433/onussync',
    'postgresql://tester:pw@127.0.0.1:5434/onussync',
    'postgresql://tester:pw@127.0.0.1:5433/onussync_test',
    'postgresql://tester:pw@127.0.0.1:5434/production',
    'postgresql://tester:pw@localhost:5434/onussync_test',
  ]) {
    assert.throws(
      () => resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: unsafe }, envFile }),
      /isolated local Docker test database/,
    );
  }
});

test('the real backend/.env DATABASE_URL can never be used as a test database', { skip: !existsSync(RUNTIME_ENV_FILE) && 'backend/.env not present' }, () => {
  const runtimeUrl = parse(readFileSync(RUNTIME_ENV_FILE)).DATABASE_URL;
  if (!runtimeUrl) return;
  assert.throws(() => resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: runtimeUrl } }), /runtime database/);
});

test('isolated schema URL keeps existing options and rejects unsafe schema names', () => {
  const scoped = new URL(withSearchPath('postgresql://u:p@127.0.0.1:5433/db?options=-c%20statement_timeout%3D5000', 'onussync_test_x'));
  assert.equal(scoped.searchParams.get('options'), '-c statement_timeout=5000 -c search_path=onussync_test_x');
  assert.throws(() => withSearchPath('postgresql://u:p@h/db', 'x;DROP SCHEMA public'), /Invalid schema/);
  assert.equal(databaseIdentity('postgresql://h/db'), 'h:5432/db');
});

test('checkpoint integration test skips instead of falling back to DATABASE_URL or backend/.env', (t) => {
  const env = { ...process.env, DATABASE_URL: SENTINEL };
  delete env.TEST_DATABASE_URL;
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ['tests/conversations-checkpoint.integration.test.mjs'], {
    cwd: backendDirectory, env, encoding: 'utf8', timeout: 60_000,
  });
  if (run.error?.code === 'EPERM') {
    t.skip('Environment blocked the nested checkpoint test process with EPERM.');
    return;
  }
  if (run.error) throw run.error;
  const output = `${run.stdout}\n${run.stderr}`;
  assert.equal(run.status, 0, output);
  assert.match(output, /TEST_DATABASE_URL is not configured/);
  assert.match(output, /skipped 1/);
  assert.doesNotMatch(output, /pass [1-9]|ECONNREFUSED|MigrationError/);
});

test('no live test falls back from TEST_DATABASE_URL to DATABASE_URL', () => {
  const testsDirectory = new URL('./', import.meta.url);
  const testFiles = readdirSync(testsDirectory).filter((name) => name.endsWith('.mjs'));
  const sources = new Map(testFiles.map((name) => [name, readFileSync(new URL(name, testsDirectory), 'utf8')]));
  const fallbackOffenders = [...sources]
    .filter(([, source]) => /TEST_DATABASE_URL\s*(\|\||\?\?)\s*process\.env\.DATABASE_URL/.test(source))
    .map(([name]) => name);
  const unguardedLiveTests = [...sources]
    .filter(([name, source]) => name.endsWith('.integration.test.mjs') && /TEST_DATABASE_URL|runMigrations\(/.test(source))
    .filter(([, source]) => !source.includes('resolveTestDatabaseUrl'))
    .map(([name]) => name);
  const unsafeUnitFixtures = [...sources]
    .filter(([name]) => name !== 'test-database-guard.unit.test.mjs')
    .filter(([, source]) => /@127\.0\.0\.1:5433\/onussync/.test(source))
    .map(([name]) => name);
  // Found by this check: approvals-and-handoffs.integration.test.mjs had the same fallback.
  assert.deepEqual(fallbackOffenders, []);
  assert.deepEqual(unguardedLiveTests, []);
  assert.deepEqual(unsafeUnitFixtures, []);
});
