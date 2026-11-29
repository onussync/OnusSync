import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { postgresPool } from './postgres.js';

// Both src/ and dist/ have the same depth relative to backend/database/.
const databaseDirectory = new URL('../../../database/', import.meta.url);
const defaultMigrationDirectory = new URL('migrations/', databaseDirectory);

interface Migration {
  version: number;
  filename: string;
  checksum: string;
  sql: string;
}

interface AppliedMigration {
  version: number;
  filename: string;
  checksum: string;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export async function loadMigrationFiles(directory: URL = defaultMigrationDirectory): Promise<Migration[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const migrations: Migration[] = [];
    const versions = new Set<number>();

    for (const entry of entries) {
      const match = /^(\d{4})_[a-z][a-z0-9_]*\.sql$/.exec(entry.name);
      const version = Number(match?.[1]);

      if (!entry.isFile() || !match || version < 1 || versions.has(version)) {
        throw new MigrationError('Migration files must have unique positive versions and names such as 0001_create_users.sql.');
      }

      const contents = await readFile(new URL(entry.name, directory));
      const sql = contents.toString('utf8');

      if (!sql.trim()) {
        throw new MigrationError('Migration files must not be empty.');
      }

      versions.add(version);
      migrations.push({
        version, filename: entry.name, sql,
        checksum: createHash('sha256').update(contents).digest('hex'),
      });
    }

    return migrations.sort((first, second) => first.version - second.version);
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError('Unable to read SQL migration files.');
  }
}

export async function runMigrations(directory: URL = defaultMigrationDirectory): Promise<string[]> {
  const migrations = await loadMigrationFiles(directory);
  let client: PoolClient;
  let trackingSql: string;

  try {
    trackingSql = await readFile(new URL('schema_migrations.sql', databaseDirectory), 'utf8');
    client = await postgresPool.connect();
  } catch {
    throw new MigrationError('Unable to prepare database migrations. Check database availability and SQL files.');
  }

  let failed = true;

  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // Lock before creating/reading history. Released automatically on commit or rollback.
    // The current schema permits isolated test runs without changing the production schema.
    await client.query('SELECT pg_advisory_xact_lock(hashtext(current_database()), hashtext(current_schema()))');
    await client.query(trackingSql);

    const applied = await client.query<AppliedMigration>(
      'SELECT version, filename, checksum FROM schema_migrations ORDER BY version',
    );

    for (const [index, record] of applied.rows.entries()) {
      const migration = migrations[index];

      if (
        !migration || migration.version !== record.version ||
        migration.filename !== record.filename || migration.checksum !== record.checksum
      ) {
        throw new MigrationError('Migration history differs from local files. Restore applied files and append new versions.');
      }
    }

    const pending = migrations.slice(applied.rows.length);

    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.filename, migration.checksum],
      );
    }

    await client.query('COMMIT');
    failed = false;
    return pending.map((migration) => migration.filename);
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Discard this client below; a broken connection must not return to the pool.
    }

    if (error instanceof MigrationError) throw error;
    throw new MigrationError('Database migrations failed. Check database availability and pending SQL files.');
  } finally {
    client.release(failed);
  }
}

export interface MigrationMismatch {
  version: number;
  expectedFilename: string;
  actualFilename: string | null;
  expectedChecksum: string;
  actualChecksum: string | null;
}

export interface MigrationVerificationResult {
  totalFiles: number;
  appliedCount: number;
  pendingFiles: string[];
  mismatches: MigrationMismatch[];
  isolatedVerified: boolean;
}

/**
 * Verifies applied migration checksums against local SQL files without modifying
 * schema_migrations, and optionally validates the full migration chain against
 * a temporary isolated schema.
 */
export async function verifyMigrations(options: {
  directory?: URL;
  verifyIsolated?: boolean;
} = {}): Promise<MigrationVerificationResult> {
  const directory = options.directory ?? defaultMigrationDirectory;
  const verifyIsolated = options.verifyIsolated ?? false;
  const migrations = await loadMigrationFiles(directory);

  let client: PoolClient;
  let trackingSql: string;
  try {
    trackingSql = await readFile(new URL('schema_migrations.sql', databaseDirectory), 'utf8');
    client = await postgresPool.connect();
  } catch {
    throw new MigrationError('Unable to prepare migration verification. Check database availability and SQL files.');
  }

  let failed = true;
  try {
    const tableCheck = await client.query<{ exists: boolean }>(
      `SELECT to_regclass('schema_migrations') IS NOT NULL AS exists`,
    );
    let appliedRows: AppliedMigration[] = [];
    if (tableCheck.rows[0]?.exists) {
      const applied = await client.query<AppliedMigration>(
        'SELECT version, filename, checksum FROM schema_migrations ORDER BY version',
      );
      appliedRows = applied.rows;
    }

    const mismatches: MigrationMismatch[] = [];
    const byVersion = new Map(migrations.map((m) => [m.version, m]));

    for (const record of appliedRows) {
      const local = byVersion.get(record.version);
      if (!local || local.filename !== record.filename || local.checksum !== record.checksum) {
        mismatches.push({
          version: record.version,
          expectedFilename: record.filename,
          actualFilename: local?.filename ?? null,
          expectedChecksum: record.checksum,
          actualChecksum: local?.checksum ?? null,
        });
      }
    }

    const appliedVersions = new Set(appliedRows.map((r) => r.version));
    const pendingFiles = migrations.filter((m) => !appliedVersions.has(m.version)).map((m) => m.filename);

    let isolatedVerified = false;
    if (verifyIsolated) {
      const isoSchema = `migration_verify_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      await client.query(`CREATE SCHEMA ${isoSchema}`);
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query(`SET LOCAL search_path TO ${isoSchema}`);
        await client.query(trackingSql);
        for (const migration of migrations) {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
            [migration.version, migration.filename, migration.checksum],
          );
        }
        await client.query('COMMIT');
        isolatedVerified = true;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback error; schema cleanup follows.
        }
        if (err instanceof MigrationError) throw err;
        throw new MigrationError('Isolated migration chain validation failed.');
      } finally {
        await client.query(`DROP SCHEMA IF EXISTS ${isoSchema} CASCADE`);
      }
    }

    failed = false;
    return {
      totalFiles: migrations.length,
      appliedCount: appliedRows.length,
      pendingFiles,
      mismatches,
      isolatedVerified,
    };
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError('Database migration verification failed.');
  } finally {
    client.release(failed);
  }
}
