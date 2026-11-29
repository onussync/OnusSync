import { MigrationError, verifyMigrations } from './integrations/database/migrations.js';
import { closeDatabasePool } from './integrations/database/postgres.js';

try {
  const result = await verifyMigrations({ verifyIsolated: true });

  if (result.mismatches.length > 0) {
    for (const mismatch of result.mismatches) {
      console.error(
        `Migration checksum mismatch at version ${mismatch.version} (${mismatch.expectedFilename}): ` +
          `db=${mismatch.expectedChecksum}, file=${mismatch.actualChecksum ?? 'MISSING'}`,
      );
    }
    process.exitCode = 1;
  } else {
    console.info(
      `Verified ${result.appliedCount} applied migration(s) across ${result.totalFiles} file(s); ` +
        `pending=${result.pendingFiles.length}, isolatedSchema=${result.isolatedVerified ? 'ok' : 'skipped'}.`,
    );
  }
} catch (error) {
  console.error(error instanceof MigrationError ? error.message : 'Migration verification failed.');
  process.exitCode = 1;
} finally {
  try {
    await closeDatabasePool();
  } catch {
    console.error('PostgreSQL pool shutdown failed.');
    process.exitCode = 1;
  }
}

