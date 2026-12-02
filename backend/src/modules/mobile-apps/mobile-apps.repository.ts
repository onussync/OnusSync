import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { postgresPool, queryWithTenantScope } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';
import type {
  CreateMobileAppInput,
  MobileApp,
  MobileAppActor,
  MobileAppAuditAction,
  MobileAppConfig,
  MobileAppStatus,
  UpdateMobileAppInput,
} from './mobile-apps.types.js';
import { normalizeStoredConfig } from './mobile-apps.validation.js';

interface MobileAppRow {
  id: string;
  business_id: string;
  assistant_id: string;
  public_app_id: string;
  name: string;
  android_package_name: string;
  status: MobileAppStatus;
  config: unknown;
  active_device_count: number | string;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

// The device count is a correlated subquery on the (business_id, mobile_app_id) index.
const APP_COLUMNS = `
  a.id, a.business_id, a.assistant_id, a.public_app_id, a.name, a.android_package_name,
  a.status, a.config, a.created_by_user_id, a.created_at, a.updated_at,
  (SELECT count(*) FROM mobile_devices d
    WHERE d.business_id = a.business_id AND d.mobile_app_id = a.id AND d.status = 'active'
  ) AS active_device_count`;

function mapRow(row: MobileAppRow): MobileApp {
  return {
    id: row.id,
    businessId: row.business_id,
    assistantId: row.assistant_id,
    publicAppId: row.public_app_id,
    name: row.name,
    androidPackageName: row.android_package_name,
    status: row.status,
    config: normalizeStoredConfig(row.config),
    activeDeviceCount: Number(row.active_device_count),
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Non-secret public identifier embedded in the Android build: "ma_" + 32 base64url chars. */
export function generatePublicAppId(): string {
  return `ma_${randomBytes(24).toString('base64url')}`;
}

function uniqueViolationConstraint(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505') {
    const constraint = (error as { constraint?: unknown }).constraint;
    return typeof constraint === 'string' ? constraint : '';
  }

  return null;
}

async function runInTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;

  try {
    client = await postgresPool.connect();
  } catch {
    throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database is unavailable.');
  }

  try {
    await client.query('BEGIN');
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

async function insertAuditEvent(
  client: PoolClient,
  params: {
    businessId: string;
    mobileAppId: string;
    actor: MobileAppActor;
    action: MobileAppAuditAction;
    changes: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO mobile_app_audit_events (business_id, mobile_app_id, actor_user_id, action, changes, request_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [
      params.businessId,
      params.mobileAppId,
      params.actor.userId,
      params.action,
      JSON.stringify(params.changes),
      params.actor.requestId,
    ],
  );
}

/** Tenant-scoped assistant check, so a foreign assistant ID is a plain 404 (the FK is the backstop). */
async function assertTenantAssistant(client: PoolClient, businessId: string, assistantId: string): Promise<void> {
  const result = await client.query('SELECT 1 FROM assistants WHERE business_id = $1 AND id = $2', [
    businessId,
    assistantId,
  ]);

  if (result.rowCount === 0) {
    throw new HttpError(404, 'ASSISTANT_NOT_FOUND', 'Assistant not found.');
  }
}

async function selectApp(client: PoolClient, businessId: string, appId: string): Promise<MobileApp> {
  const result = await client.query<MobileAppRow>(
    `SELECT ${APP_COLUMNS} FROM mobile_apps a WHERE a.business_id = $1 AND a.id = $2`,
    [businessId, appId],
  );

  return mapRow(result.rows[0]!);
}

// ---------------------------------------------------------------------------------------------
// Reads (run under tenant RLS when the TENANT_RLS_RUNTIME_ENABLED pilot is on)
// ---------------------------------------------------------------------------------------------

export async function listMobileAppsForTenant(businessId: string): Promise<MobileApp[]> {
  const result = await queryWithTenantScope<MobileAppRow>(
    businessId,
    `SELECT ${APP_COLUMNS}
     FROM mobile_apps a
     WHERE a.business_id = $1
     ORDER BY a.created_at DESC, a.id DESC`,
    [businessId],
  );

  return result.rows.map(mapRow);
}

export async function findMobileAppForTenant(businessId: string, appId: string): Promise<MobileApp | null> {
  const result = await queryWithTenantScope<MobileAppRow>(
    businessId,
    `SELECT ${APP_COLUMNS} FROM mobile_apps a WHERE a.business_id = $1 AND a.id = $2`,
    [businessId, appId],
  );

  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

// ---------------------------------------------------------------------------------------------
// Writes: each change and its audit row commit together, or not at all.
// ---------------------------------------------------------------------------------------------

export async function createMobileAppForTenant(
  businessId: string,
  actor: MobileAppActor,
  input: CreateMobileAppInput,
): Promise<MobileApp> {
  try {
    return await runInTransaction(async (client) => {
      await assertTenantAssistant(client, businessId, input.assistantId);

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO mobile_apps (
           business_id, assistant_id, public_app_id, name, android_package_name, config, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING id`,
        [
          businessId,
          input.assistantId,
          generatePublicAppId(),
          input.name,
          input.androidPackageName,
          JSON.stringify(input.config),
          actor.userId,
        ],
      );
      const appId = inserted.rows[0]!.id;

      await insertAuditEvent(client, {
        businessId,
        mobileAppId: appId,
        actor,
        action: 'mobile_app.created',
        changes: {
          name: input.name,
          androidPackageName: input.androidPackageName,
          assistantId: input.assistantId,
          config: input.config,
        },
      });

      return selectApp(client, businessId, appId);
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === 'mobile_apps_business_package_unique') {
      throw new HttpError(
        409,
        'MOBILE_APP_PACKAGE_EXISTS',
        'An app with this Android package name is already registered for this business.',
      );
    }

    throw error;
  }
}

/** Returns null when the app does not exist in this tenant. */
export async function updateMobileAppForTenant(
  businessId: string,
  appId: string,
  actor: MobileAppActor,
  input: UpdateMobileAppInput,
): Promise<MobileApp | null> {
  return runInTransaction(async (client) => {
    const current = await client.query<{ name: string; assistant_id: string; config: unknown }>(
      `SELECT name, assistant_id, config FROM mobile_apps WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, appId],
    );
    const row = current.rows[0];

    if (!row) {
      return null;
    }

    const currentConfig = normalizeStoredConfig(row.config);
    const mergedUi = input.config?.ui
      ? {
          ...(currentConfig.ui ?? {}),
          ...input.config.ui,
          ...(currentConfig.ui?.composer || input.config.ui.composer
            ? {
                composer: {
                  ...(currentConfig.ui?.composer ?? {}),
                  ...(input.config.ui.composer ?? {}),
                },
              }
            : {}),
        }
      : currentConfig.ui;
    const nextConfig: MobileAppConfig = {
      allowAnonymousUsers: input.config?.allowAnonymousUsers ?? currentConfig.allowAnonymousUsers,
      requireDeviceIntegrity: input.config?.requireDeviceIntegrity ?? currentConfig.requireDeviceIntegrity,
      ...(mergedUi ? { ui: mergedUi } : {}),
    };
    const changes: Record<string, { from: unknown; to: unknown }> = {};

    if (input.name !== undefined && input.name !== row.name) {
      changes.name = { from: row.name, to: input.name };
    }

    if (input.assistantId !== undefined && input.assistantId !== row.assistant_id) {
      await assertTenantAssistant(client, businessId, input.assistantId);
      changes.assistantId = { from: row.assistant_id, to: input.assistantId };
    }

    if (nextConfig.allowAnonymousUsers !== currentConfig.allowAnonymousUsers) {
      changes['config.allowAnonymousUsers'] = { from: currentConfig.allowAnonymousUsers, to: nextConfig.allowAnonymousUsers };
    }
    if (nextConfig.requireDeviceIntegrity !== currentConfig.requireDeviceIntegrity) {
      changes['config.requireDeviceIntegrity'] = { from: currentConfig.requireDeviceIntegrity, to: nextConfig.requireDeviceIntegrity };
    }
    if (JSON.stringify(nextConfig.ui ?? null) !== JSON.stringify(currentConfig.ui ?? null)) {
      changes['config.ui'] = { from: currentConfig.ui ?? null, to: nextConfig.ui ?? null };
    }

    // A request that changes nothing is not written and not audited.
    if (Object.keys(changes).length > 0) {
      await client.query(
        `UPDATE mobile_apps
         SET name = $3, assistant_id = $4, config = $5::jsonb
         WHERE business_id = $1 AND id = $2`,
        [
          businessId,
          appId,
          input.name ?? row.name,
          input.assistantId ?? row.assistant_id,
          JSON.stringify(nextConfig),
        ],
      );
      await insertAuditEvent(client, { businessId, mobileAppId: appId, actor, action: 'mobile_app.updated', changes });
    }

    return selectApp(client, businessId, appId);
  });
}

/**
 * Enable or disable an app. Disabling also revokes the app's live mobile sessions in the same
 * transaction, so re-enabling later does not resurrect old tokens. Returns null when not found.
 */
export async function setMobileAppStatusForTenant(
  businessId: string,
  appId: string,
  actor: MobileAppActor,
  status: MobileAppStatus,
): Promise<MobileApp | null> {
  return runInTransaction(async (client) => {
    const current = await client.query<{ status: MobileAppStatus }>(
      `SELECT status FROM mobile_apps WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, appId],
    );
    const row = current.rows[0];

    if (!row) {
      return null;
    }

    if (row.status !== status) {
      await client.query(`UPDATE mobile_apps SET status = $3 WHERE business_id = $1 AND id = $2`, [
        businessId,
        appId,
        status,
      ]);

      let revokedSessionCount = 0;

      if (status === 'disabled') {
        const revoked = await client.query(
          `UPDATE mobile_sessions
           SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'app_disabled'
           WHERE business_id = $1 AND mobile_app_id = $2
             AND revoked_at IS NULL AND rotated_at IS NULL`,
          [businessId, appId],
        );
        revokedSessionCount = revoked.rowCount ?? 0;
        // Mobile 11: a disabled app gets no push notifications; its tokens are removed with its sessions.
        await client.query(
          'DELETE FROM mobile_push_tokens WHERE business_id = $1 AND mobile_app_id = $2',
          [businessId, appId],
        );
        await client.query(
          `UPDATE mobile_push_deliveries SET status = 'skipped', last_error_code = 'app_disabled'
            WHERE business_id = $1 AND mobile_app_id = $2 AND status = 'queued'`,
          [businessId, appId],
        );
      }

      await insertAuditEvent(client, {
        businessId,
        mobileAppId: appId,
        actor,
        action: status === 'active' ? 'mobile_app.enabled' : 'mobile_app.disabled',
        changes: {
          status: { from: row.status, to: status },
          ...(status === 'disabled' ? { revokedSessionCount } : {}),
        },
      });
    }

    return selectApp(client, businessId, appId);
  });
}
