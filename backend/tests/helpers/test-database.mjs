// Guard for live database tests (Mobile 04 incident follow-up).
// A live test may only use the separate local Docker test PostgreSQL via an explicitly supplied
// TEST_DATABASE_URL. It never falls back to DATABASE_URL or accepts application/remote database hosts.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';

export const RUNTIME_ENV_FILE = new URL('../../.env', import.meta.url);

/** Server + database identity of a PostgreSQL URL, ignoring credentials and query options. */
export function databaseIdentity(value) {
  const url = new URL(value);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('TEST_DATABASE_URL must be a postgres:// or postgresql:// URL.');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, '')) || 'postgres';
  return `${url.hostname.toLowerCase()}:${url.port || '5432'}/${database}`;
}

function readRuntimeDatabaseUrl(envFile) {
  try {
    return parse(readFileSync(envFile)).DATABASE_URL ?? null;
  } catch {
    return null;
  }
}

/**
 * Returns `{ url }` for an explicit local Docker test database, or `{ skip }` when unset. Throws
 * for remote, application, non-Docker, or runtime database targets before any test can connect.
 */
export function resolveTestDatabaseUrl({ env = process.env, envFile = RUNTIME_ENV_FILE } = {}) {
  const url = env.TEST_DATABASE_URL?.trim();

  if (!url) {
    return { skip: 'TEST_DATABASE_URL is not configured (DATABASE_URL is never used by live tests)' };
  }

  const identity = databaseIdentity(url);
  const runtimeUrl = readRuntimeDatabaseUrl(envFile);

  if (runtimeUrl && databaseIdentity(runtimeUrl) === identity) {
    throw new Error(
      'TEST_DATABASE_URL points at the runtime database configured in backend/.env. ' +
        'Use a dedicated test database such as the local Docker PostgreSQL.',
    );
  }

  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, '')) || 'postgres';
  if (host !== '127.0.0.1' || parsed.port !== '5434' || database !== 'onussync_test') {
    throw new Error(
      'TEST_DATABASE_URL must target the isolated local Docker test database at 127.0.0.1:5434/onussync_test.',
    );
  }

  return { url };
}

/** The test URL with its search_path pinned to an isolated schema. */
export function withSearchPath(url, schema) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid schema name.');
  const scoped = new URL(url);
  const options = scoped.searchParams.get('options') ?? '';
  scoped.searchParams.set('options', `${options} -c search_path=${schema}`.trim());
  return scoped.toString();
}
