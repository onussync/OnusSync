import { Pool, type PoolClient } from 'pg';
import { env } from '../../config/env.js';
import { HttpError } from '../../utils/http-error.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One pool per process. Connections are opened lazily and reused by callers.
export const postgresPool = new Pool({
  connectionString: env.databaseUrl,
  max: 10,
  connectionTimeoutMillis: env.databaseConnectionTimeoutMs,
  idleTimeoutMillis: env.databaseIdleTimeoutMs,
  query_timeout: env.databaseQueryTimeoutMs,
  statement_timeout: env.databaseQueryTimeoutMs,
});

// Idle clients can fail outside a request. Handle the event without logging secrets.
postgresPool.on('error', () => {
  console.error('PostgreSQL idle connection failed.');
});

export async function checkDatabaseReadiness(): Promise<void> {
  try {
    // pool.query automatically releases the client, including on query failure.
    await postgresPool.query('SELECT 1');
  } catch {
    throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database is unavailable.');
  }
}

/**
 * Executes work inside a transaction scoped to a single tenant using the
 * least-privilege `onussync_tenant_app` role and `app.current_business_id` RLS context.
 */
export async function runWithTenantRls<T>(
  businessId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(businessId)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid tenant identifier.');
  }

  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE onussync_tenant_app');
    await client.query("SELECT set_config('app.current_business_id', $1, true)", [businessId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

let closing: Promise<void> | undefined;

export function closeDatabasePool(): Promise<void> {
  closing ??= postgresPool.end();
  return closing;
}
