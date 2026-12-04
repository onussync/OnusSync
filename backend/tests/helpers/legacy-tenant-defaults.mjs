// Test fixtures that create businesses with plain SQL model the tenants that existed before
// migration 0049 (no subscription, not metered). Migration 0049 makes every NEW business require a
// serviceable subscription (fail-closed); calling this after runMigrations() restores the legacy
// default inside the test's isolated schema only, so such fixtures keep exercising the behaviour
// they were written for. Tests of the fail-closed behaviour itself must not call it.
export async function useLegacyTenantDefaults() {
  const { postgresPool } = await import('../../dist/integrations/database/postgres.js');
  await postgresPool.query('ALTER TABLE businesses ALTER COLUMN subscription_required SET DEFAULT false');
}
