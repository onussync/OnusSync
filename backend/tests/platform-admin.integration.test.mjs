import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const separator = pair.indexOf('=');
    if (separator > 0) {
      cookies[pair.slice(0, separator)] = pair.slice(separator + 1);
    }
  }
  return cookies;
}

function cookieHeader(cookies) {
  return Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ');
}

function withSearchPath(connectionString, schemaName) {
  const url = new URL(connectionString);
  url.searchParams.set('options', `-c search_path=${schemaName},public`);
  return url.toString();
}

test('platform-admin auth, tenant directory, audited suspend/activate, overview, and RLS isolation', {
  skip: !databaseUrl,
}, async (t) => {
  const schemaName = `test_platform_admin_${randomUUID().replace(/-/g, '')}`;
  const adminPool = new Pool({ connectionString: databaseUrl });

  t.after(async () => {
    await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool.end();
  });

  await adminPool.query(`CREATE SCHEMA ${schemaName}`);

  const schemaDatabaseUrl = withSearchPath(databaseUrl, schemaName);
  process.env.DATABASE_URL = schemaDatabaseUrl;
  process.env.NODE_ENV = 'test';
  process.env.CORS_ORIGIN = 'http://localhost:5173';
  process.env.AI_SERVICE_URL = 'http://127.0.0.1:8001';
  process.env.AI_SERVICE_TIMEOUT_MS = '5000';
  process.env.AI_INTERNAL_AUTH_SECRET = 'test-internal-auth-secret-at-least-32-characters';
  process.env.REDIS_ENABLED = 'false';

  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { closeDatabasePool, postgresPool, runWithTenantRls } = await import(
    '../dist/integrations/database/postgres.js'
  );
  const { app } = await import('../dist/app.js');
  const { hashPassword } = await import('../dist/utils/password.js');

  await runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await closeDatabasePool();
  });

  // Seed users: platform admin, tenant owner, tenant operator, and a revoked platform admin.
  const passwordHash = await hashPassword('StrongPassphrase123!');

  const adminUser = (
    await postgresPool.query(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['platform.admin@onussync.test', 'Platform Admin'],
    )
  ).rows[0];
  const ownerUser = (
    await postgresPool.query(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['owner@tenant-a.test', 'Tenant A Owner'],
    )
  ).rows[0];
  const operatorUser = (
    await postgresPool.query(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['operator@tenant-a.test', 'Tenant A Operator'],
    )
  ).rows[0];
  const revokedAdminUser = (
    await postgresPool.query(
      `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['revoked.admin@onussync.test', 'Revoked Admin'],
    )
  ).rows[0];

  for (const user of [adminUser, ownerUser, operatorUser, revokedAdminUser]) {
    await postgresPool.query(
      `INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)`,
      [user.id, passwordHash],
    );
  }

  await postgresPool.query(
    `INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active')`,
    [adminUser.id],
  );
  await postgresPool.query(
    `INSERT INTO platform_admins (user_id, status) VALUES ($1, 'revoked')`,
    [revokedAdminUser.id],
  );

  // Seed two businesses + memberships + a conversation with a sensitive message body.
  const businessA = (
    await postgresPool.query(
      `INSERT INTO businesses (name) VALUES ('Alpha Hospitality') RETURNING id`,
    )
  ).rows[0];
  const businessB = (
    await postgresPool.query(
      `INSERT INTO businesses (name) VALUES ('Beta Clinics') RETURNING id`,
    )
  ).rows[0];

  await postgresPool.query(
    `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'operator')`,
    [businessA.id, ownerUser.id, operatorUser.id],
  );

  const assistantA = (
    await postgresPool.query(
      `INSERT INTO assistants (business_id) VALUES ($1) RETURNING id`,
      [businessA.id],
    )
  ).rows[0];

  const versionA = (
    await postgresPool.query(
      `INSERT INTO assistant_versions (
         assistant_id, business_id, version_number, status, display_name,
         welcome_message, system_instructions, fallback_message, model_settings
       )
       VALUES ($1, $2, 1, 'draft', 'Alpha Concierge', 'Hello!', 'Help politely.', 'Fallback.', '{}'::jsonb)
       RETURNING id`,
      [assistantA.id, businessA.id],
    )
  ).rows[0];

  const convA = (
    await postgresPool.query(
      `INSERT INTO conversations (business_id, assistant_id, assistant_version_id, channel, status, retain_until)
       VALUES ($1, $2, $3, 'visitor', 'active', CURRENT_TIMESTAMP + INTERVAL '30 days')
       RETURNING id`,
      [businessA.id, assistantA.id, versionA.id],
    )
  ).rows[0];

  const secretTranscript = 'CONFIDENTIAL_VISITOR_TRANSCRIPT_DO_NOT_EXPOSE';
  await postgresPool.query(
    `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content, idempotency_key)
     VALUES ($1, $2, 1, 'user', $3, $4)`,
    [businessA.id, convA.id, secretTranscript, `idem-${randomUUID()}`],
  );

  await t.test('unauthenticated requests to /api/v1/platform/* return 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/platform/tenants`);
    assert.equal(res.status, 401);
  });

  await t.test('tenant owner and operator cannot access platform endpoints or platform login', async () => {
    // 1. Direct platform login attempt by tenant owner fails with 403 and sets no session cookie.
    const platformLoginRes = await fetch(`${baseUrl}/api/v1/platform/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@tenant-a.test', password: 'StrongPassphrase123!' }),
    });
    assert.equal(platformLoginRes.status, 403);
    assert.equal((await platformLoginRes.json()).error.code, 'PLATFORM_ACCESS_DENIED');
    assert.equal(platformLoginRes.headers.getSetCookie().length, 0);

    // 2. Revoked platform admin also fails with 403.
    const revokedRes = await fetch(`${baseUrl}/api/v1/platform/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'revoked.admin@onussync.test', password: 'StrongPassphrase123!' }),
    });
    assert.equal(revokedRes.status, 403);

    // 3. Tenant owner logs into normal staff auth, then tries platform endpoints -> 403.
    const staffLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@tenant-a.test', password: 'StrongPassphrase123!' }),
    });
    assert.equal(staffLoginRes.status, 200);
    const ownerCookies = extractCookies(staffLoginRes);

    for (const path of ['/overview', '/tenants', `/tenants/${businessA.id}`, '/audit-logs', '/auth/me']) {
      const res = await fetch(`${baseUrl}/api/v1/platform${path}`, {
        headers: { cookie: cookieHeader(ownerCookies) },
      });
      assert.equal(res.status, 403, `Expected 403 for ${path}`);
    }

    const suspendAttempt = await fetch(`${baseUrl}/api/v1/platform/tenants/${businessA.id}/suspend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(ownerCookies),
        'x-csrf-token': ownerCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Unauthorized attempt' }),
    });
    assert.equal(suspendAttempt.status, 403);
  });

  let adminCookies;

  await t.test('platform admin can log in, inspect /auth/me, and list tenants without transcript exposure', async () => {
    const loginRes = await fetch(`${baseUrl}/api/v1/platform/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'platform.admin@onussync.test', password: 'StrongPassphrase123!' }),
    });
    assert.equal(loginRes.status, 200);
    adminCookies = extractCookies(loginRes);
    assert.ok(adminCookies.onussync_session);
    assert.ok(adminCookies.onussync_csrf);

    const meRes = await fetch(`${baseUrl}/api/v1/platform/auth/me`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.user.email, 'platform.admin@onussync.test');
    assert.equal(meBody.platformAdmin.status, 'active');
    assert.equal(meBody.memberships, undefined);

    const listRes = await fetch(`${baseUrl}/api/v1/platform/tenants?search=Alpha`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.pagination.total, 1);
    assert.equal(listBody.tenants[0].id, businessA.id);
    assert.equal(listBody.tenants[0].conversationCount, 1);
    assert.equal(JSON.stringify(listBody).includes(secretTranscript), false);

    const detailRes = await fetch(`${baseUrl}/api/v1/platform/tenants/${businessA.id}`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.tenant.memberCount, 2);
    assert.equal(detailBody.tenant.conversationCount, 1);
    assert.equal(JSON.stringify(detailBody).includes(secretTranscript), false);
  });

  await t.test('audited tenant suspend blocks tenant access and activate restores it', async () => {
    // Missing CSRF token is rejected.
    const noCsrfRes = await fetch(`${baseUrl}/api/v1/platform/tenants/${businessA.id}/suspend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
      },
      body: JSON.stringify({ reason: 'Missing CSRF' }),
    });
    assert.equal(noCsrfRes.status, 403);
    assert.equal((await noCsrfRes.json()).error.code, 'CSRF_TOKEN_INVALID');

    // Suspend businessA with reason.
    const suspendRes = await fetch(`${baseUrl}/api/v1/platform/tenants/${businessA.id}/suspend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Billing review' }),
    });
    assert.equal(suspendRes.status, 200);
    const suspendBody = await suspendRes.json();
    assert.equal(suspendBody.tenant.status, 'suspended');
    assert.equal(suspendBody.tenant.suspendedReason, 'Billing review');
    assert.ok(suspendBody.auditLogId);

    // Duplicate suspend returns 409.
    const dupSuspendRes = await fetch(`${baseUrl}/api/v1/platform/tenants/${businessA.id}/suspend`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Again' }),
    });
    assert.equal(dupSuspendRes.status, 409);

    // Tenant owner is now blocked from accessing their suspended business.
    const ownerLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@tenant-a.test', password: 'StrongPassphrase123!' }),
    });
    const ownerCookies = extractCookies(ownerLoginRes);
    const blockedProfileRes = await fetch(`${baseUrl}/api/v1/businesses/${businessA.id}`, {
      headers: { cookie: cookieHeader(ownerCookies) },
    });
    assert.equal(blockedProfileRes.status, 403);
    assert.equal((await blockedProfileRes.json()).error.code, 'TENANT_SUSPENDED');

    // Activate businessA.
    const activateRes = await fetch(`${baseUrl}/api/v1/platform/tenants/${businessA.id}/activate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Billing cleared' }),
    });
    assert.equal(activateRes.status, 200);
    assert.equal((await activateRes.json()).tenant.status, 'active');

    // Tenant owner access is restored.
    const restoredProfileRes = await fetch(`${baseUrl}/api/v1/businesses/${businessA.id}`, {
      headers: { cookie: cookieHeader(ownerCookies) },
    });
    assert.equal(restoredProfileRes.status, 200);

    // Audit logs contain both events.
    const auditRes = await fetch(
      `${baseUrl}/api/v1/platform/audit-logs?targetId=${businessA.id}`,
      { headers: { cookie: cookieHeader(adminCookies) } },
    );
    assert.equal(auditRes.status, 200);
    const auditBody = await auditRes.json();
    assert.equal(auditBody.pagination.total, 2);
    assert.deepEqual(
      auditBody.auditLogs.map((entry) => entry.action),
      ['tenant.activated', 'tenant.suspended'],
    );
  });

  await t.test('platform overview returns health and aggregate usage', async () => {
    const res = await fetch(`${baseUrl}/api/v1/platform/overview`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.dependencies.database.status, 'ready');
    assert.equal(body.usage.tenants.total, 2);
    assert.equal(body.usage.tenants.active, 2);
    assert.equal(body.usage.users.platformAdminsActive, 1);
    assert.equal(body.usage.resources.conversations, 1);
  });

  await t.test('existing tenant RLS and onussync_tenant_app isolation from platform tables remain intact', async () => {
    const rlsRows = await runWithTenantRls(businessB.id, async (client) => {
      const res = await client.query(`SELECT id FROM businesses`);
      return res.rows;
    });
    assert.deepEqual(
      rlsRows.map((r) => r.id),
      [businessB.id],
    );

    await assert.rejects(
      () =>
        runWithTenantRls(businessB.id, async (client) => {
          await client.query(`SELECT id FROM platform_admins`);
        }),
      /permission denied/i,
    );

    await assert.rejects(
      () =>
        runWithTenantRls(businessB.id, async (client) => {
          await client.query(`SELECT id FROM platform_audit_logs`);
        }),
      /permission denied/i,
    );
  });

  // Later subtests use tenant staff sessions; the earlier subtests logged in inside their own
  // scope, so these shared sessions are created here.
  async function staffLogin(email) {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'StrongPassphrase123!' }),
    });
    assert.equal(res.status, 200);
    return extractCookies(res);
  }
  const ownerCookies = await staffLogin('owner@tenant-a.test');
  const operatorCookies = await staffLogin('operator@tenant-a.test');

  await t.test('platform user directory, platform-admin grant/revoke, session revocation, and membership management with audit', async () => {
    // 1. List users with search and status filter
    const listRes = await fetch(`${baseUrl}/api/v1/platform/users?platformAdminStatus=revoked&search=revoked`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.pagination.total, 1);
    assert.equal(listBody.users[0].id, revokedAdminUser.id);
    assert.equal(listBody.users[0].platformAdminStatus, 'revoked');

    // 2. Self-revoke is forbidden
    const selfRevokeRes = await fetch(`${baseUrl}/api/v1/platform/users/${adminUser.id}/platform-admin/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Testing self revoke guard' }),
    });
    assert.equal(selfRevokeRes.status, 409);
    assert.equal((await selfRevokeRes.json()).error.code, 'SELF_REVOKE_FORBIDDEN');

    // 3. Grant platform-admin to revokedAdminUser, then revoke with session invalidation
    const grantRes = await fetch(`${baseUrl}/api/v1/platform/users/${revokedAdminUser.id}/platform-admin/grant`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Restored for incident response' }),
    });
    assert.equal(grantRes.status, 200);
    const grantBody = await grantRes.json();
    assert.equal(grantBody.user.platformAdminStatus, 'active');

    const revokeRes = await fetch(`${baseUrl}/api/v1/platform/users/${revokedAdminUser.id}/platform-admin/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Incident resolved' }),
    });
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.user.platformAdminStatus, 'revoked');

    // 4. Add membership for operatorUser on businessB, verify last-owner protection, update & remove
    const addMembershipRes = await fetch(`${baseUrl}/api/v1/platform/users/${operatorUser.id}/memberships`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({
        businessId: businessB.id,
        role: 'owner',
        reason: 'Assign initial owner for Beta Clinics',
      }),
    });
    assert.equal(addMembershipRes.status, 201);
    const addMembershipBody = await addMembershipRes.json();
    const businessBMembership = addMembershipBody.user.memberships.find((m) => m.businessId === businessB.id);
    assert.ok(businessBMembership);
    assert.equal(businessBMembership.role, 'owner');

    // Last owner cannot be demoted or removed
    const demoteLastOwnerRes = await fetch(
      `${baseUrl}/api/v1/platform/users/${operatorUser.id}/memberships/${businessBMembership.id}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ role: 'operator', reason: 'Attempt demote last owner' }),
      },
    );
    assert.equal(demoteLastOwnerRes.status, 409);
    assert.equal((await demoteLastOwnerRes.json()).error.code, 'LAST_BUSINESS_OWNER_FORBIDDEN');

    // Add ownerUser to businessB as owner so operatorUser can be demoted and removed
    await fetch(`${baseUrl}/api/v1/platform/users/${ownerUser.id}/memberships`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ businessId: businessB.id, role: 'owner' }),
    });

    const demoteOkRes = await fetch(
      `${baseUrl}/api/v1/platform/users/${operatorUser.id}/memberships/${businessBMembership.id}`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ role: 'operator', reason: 'Secondary owner demoted' }),
      },
    );
    assert.equal(demoteOkRes.status, 200);

    const removeOkRes = await fetch(
      `${baseUrl}/api/v1/platform/users/${operatorUser.id}/memberships/${businessBMembership.id}`,
      {
        method: 'DELETE',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Cleanup temporary access' }),
      },
    );
    assert.equal(removeOkRes.status, 200);

    // 5. Revoke sessions for ownerUser & verify self-session-revoke is forbidden
    const selfSessionRevokeRes = await fetch(`${baseUrl}/api/v1/platform/users/${adminUser.id}/sessions/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Self revoke check' }),
    });
    assert.equal(selfSessionRevokeRes.status, 409);
    assert.equal((await selfSessionRevokeRes.json()).error.code, 'SELF_SESSION_REVOKE_FORBIDDEN');

    const revokeSessionsRes = await fetch(`${baseUrl}/api/v1/platform/users/${ownerUser.id}/sessions/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Force re-authentication' }),
    });
    assert.equal(revokeSessionsRes.status, 200);
    const revokeSessionsBody = await revokeSessionsRes.json();
    assert.ok(revokeSessionsBody.revokedSessionsCount >= 1);

    const ownerMeAfterRevoke = await fetch(`${baseUrl}/api/v1/businesses/${businessA.id}`, {
      headers: { cookie: cookieHeader(ownerCookies) },
    });
    assert.equal(ownerMeAfterRevoke.status, 401);
  });

  await t.test('platform AI assistant directory, detail privacy/stats, and audited widget public access controls', async () => {
    // Seed a widget installation + visitor session + assistant message with AI metadata
    const installation = (
      await postgresPool.query(
        `INSERT INTO widget_installations (business_id, assistant_id, name, allowed_origins, status)
         VALUES ($1, $2, 'Main Web Widget', ARRAY['https://alpha.example.com'], 'active')
         RETURNING id`,
        [businessA.id, assistantA.id],
      )
    ).rows[0];

    await postgresPool.query(
      `INSERT INTO visitor_sessions (business_id, installation_id, token_hash, origin, expires_at)
       VALUES ($1, $2, $3, 'https://alpha.example.com', CURRENT_TIMESTAMP + INTERVAL '1 hour')`,
      [businessA.id, installation.id, 'a'.repeat(64)],
    );

    await postgresPool.query(
      `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content, metadata)
       VALUES ($1, $2, 2, 'assistant', 'Secret tenant reply content', $3::jsonb)`,
      [
        businessA.id,
        convA.id,
        JSON.stringify({
          aiStatus: 'completed',
          mode: 'gemini',
          grounded: true,
          inputTokens: 120,
          outputTokens: 45,
          totalTokens: 165,
          latencyMs: 420,
          toolExecutionsJson: JSON.stringify([{ tool: 'lookup_availability', status: 'failed' }]),
        }),
      ],
    );

    // 1. Non-platform user cannot access platform assistants
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/platform/assistants`, {
      headers: { cookie: cookieHeader(operatorCookies) },
    });
    assert.equal(forbiddenRes.status, 403);

    // 2. Directory list with tenant filter
    const listRes = await fetch(`${baseUrl}/api/v1/platform/assistants?businessId=${businessA.id}`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.pagination.total, 1);
    assert.equal(listBody.assistants[0].id, assistantA.id);
    assert.equal(listBody.assistants[0].publicAccessStatus, 'active');

    // 3. Detail view omits private instructions/messages and includes usage stats
    const detailRes = await fetch(`${baseUrl}/api/v1/platform/assistants/${assistantA.id}`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.text();
    assert.doesNotMatch(detailJson, /Help politely\./);
    assert.doesNotMatch(detailJson, /Secret tenant reply content/);
    const detailBody = JSON.parse(detailJson);
    assert.equal(detailBody.assistant.usage.aiResponsesTotal, 1);
    assert.equal(detailBody.assistant.usage.totalTokens, 165);
    assert.equal(detailBody.assistant.usage.toolFailures, 1);

    // 4. Disable public access revokes visitor sessions and logs audit entry
    const disableRes = await fetch(
      `${baseUrl}/api/v1/platform/assistants/${assistantA.id}/public-access/disable`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Investigating elevated tool failures' }),
      },
    );
    assert.equal(disableRes.status, 200);
    const disableBody = await disableRes.json();
    assert.equal(disableBody.updatedInstallationCount, 1);
    assert.equal(disableBody.revokedVisitorSessionCount, 1);
    assert.equal(disableBody.assistant.publicAccessStatus, 'disabled');

    // 5. Re-enable public access
    const enableRes = await fetch(
      `${baseUrl}/api/v1/platform/assistants/${assistantA.id}/public-access/enable`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Tool failures mitigated' }),
      },
    );
    assert.equal(enableRes.status, 200);
    const enableBody = await enableRes.json();
    assert.equal(enableBody.assistant.publicAccessStatus, 'active');
  });

  await t.test('platform knowledge base directory, document metadata privacy, Qdrant health, retry, and cache invalidation', async () => {
    const readyDoc = (
      await postgresPool.query(
        `INSERT INTO documents (business_id, title, visibility, status, current_version_number)
         VALUES ($1, 'Public FAQ Guide', 'public', 'ready', 1)
         RETURNING id`,
        [businessA.id],
      )
    ).rows[0];

    const readyVersion = (
      await postgresPool.query(
        `INSERT INTO document_versions (
           document_id, business_id, version_number, status, source_filename, mime_type, source_type,
           byte_size, char_count, content_sha256, content_text, indexed_at, chunk_version, chunk_count,
           embedding_model, embedding_dimensions, qdrant_collection
         )
         VALUES (
           $1, $2, 1, 'ready', 'faq.md', 'text/markdown', 'markdown',
           2048, 25, $3, 'TOP SECRET FAQ CONTENT 123', CURRENT_TIMESTAMP, 'v1', 3,
           'gemini-embedding-001', 768, 'kb_v1_768'
         )
         RETURNING id`,
        [readyDoc.id, businessA.id, 'b'.repeat(64)],
      )
    ).rows[0];

    await postgresPool.query(
      `UPDATE documents SET active_version_id = $2 WHERE id = $1`,
      [readyDoc.id, readyVersion.id],
    );

    const failedDoc = (
      await postgresPool.query(
        `INSERT INTO documents (business_id, title, visibility, status, current_version_number)
         VALUES ($1, 'Internal SOP', 'staff_only', 'failed', 1)
         RETURNING id`,
        [businessA.id],
      )
    ).rows[0];

    const failedVersion = (
      await postgresPool.query(
        `INSERT INTO document_versions (
           document_id, business_id, version_number, status, source_filename, mime_type, source_type,
           byte_size, char_count, content_sha256, content_text, failure_reason
         )
         VALUES (
           $1, $2, 1, 'failed', 'sop.txt', 'text/plain', 'txt',
           1024, 24, $3, 'PRIVATE INTERNAL SOP TEXT', 'Embedding rate limit'
         )
         RETURNING id`,
        [failedDoc.id, businessA.id, 'c'.repeat(64)],
      )
    ).rows[0];

    await postgresPool.query(
      `INSERT INTO document_ingestion_jobs (
         business_id, document_id, document_version_id, status, attempt_count, max_attempts, last_error
       )
       VALUES ($1, $2, $3, 'failed', 3, 3, 'Embedding rate limit')`,
      [businessA.id, failedDoc.id, failedVersion.id],
    );

    // 1. Authorization check: non-platform user is denied
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/platform/knowledge-bases`, {
      headers: { cookie: cookieHeader(operatorCookies) },
    });
    assert.equal(forbiddenRes.status, 403);

    // 2. Directory + Qdrant collection summary
    const listRes = await fetch(`${baseUrl}/api/v1/platform/knowledge-bases?healthStatus=degraded`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.pagination.total, 1);
    assert.equal(listBody.knowledgeBases[0].businessId, businessA.id);
    assert.equal(listBody.knowledgeBases[0].failedDocuments, 1);
    assert.equal(listBody.qdrantHealth.collectionsCount, 1);
    assert.equal(listBody.qdrantHealth.collections[0].name, 'kb_v1_768');

    // 3. Detail omits private document content_text
    const detailRes = await fetch(
      `${baseUrl}/api/v1/platform/knowledge-bases/${businessA.id}?documentStatus=failed`,
      { headers: { cookie: cookieHeader(adminCookies) } },
    );
    assert.equal(detailRes.status, 200);
    const detailText = await detailRes.text();
    assert.doesNotMatch(detailText, /TOP SECRET FAQ CONTENT 123/);
    assert.doesNotMatch(detailText, /PRIVATE INTERNAL SOP TEXT/);
    const detailBody = JSON.parse(detailText);
    assert.equal(detailBody.documents.length, 1);
    assert.equal(detailBody.documents[0].id, failedDoc.id);
    assert.equal(detailBody.knowledgeBase.recentFailures.length, 1);

    // 4. Retry failed document version (and reject retrying ready version)
    const invalidRetryRes = await fetch(
      `${baseUrl}/api/v1/platform/knowledge-bases/documents/${readyDoc.id}/versions/${readyVersion.id}/retry`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Invalid retry check' }),
      },
    );
    assert.equal(invalidRetryRes.status, 409);

    const retryRes = await fetch(
      `${baseUrl}/api/v1/platform/knowledge-bases/documents/${failedDoc.id}/versions/${failedVersion.id}/retry`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Provider recovered' }),
      },
    );
    assert.equal(retryRes.status, 200);
    const retryBody = await retryRes.json();
    assert.equal(retryBody.versionStatus, 'uploaded');

    // 5. Invalidate cache bumps knowledgeEpoch and writes audit log
    const invalidateRes = await fetch(
      `${baseUrl}/api/v1/platform/knowledge-bases/${businessA.id}/invalidate-cache`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Force retrieval cache refresh' }),
      },
    );
    assert.equal(invalidateRes.status, 200);
    const invalidateBody = await invalidateRes.json();
    assert.equal(invalidateBody.knowledgeEpoch, 2);
  });

  await t.test('platform widget directory, detail diagnostics, origin privacy, and audited disable/enable with session revocation', async () => {
    const widgetInstallation = (
      await postgresPool.query(
        `INSERT INTO widget_installations (business_id, assistant_id, name, allowed_origins, status)
         VALUES ($1, $2, 'Support Portal Widget', ARRAY['https://support.alpha.test'], 'active')
         RETURNING id`,
        [businessA.id, assistantA.id],
      )
    ).rows[0];

    const secretTokenHash = 'd'.repeat(64);
    await postgresPool.query(
      `INSERT INTO visitor_sessions (
         business_id, installation_id, token_hash, origin, conversation_count, turn_count, expires_at
       )
       VALUES ($1, $2, $3, 'https://support.alpha.test', 2, 7, CURRENT_TIMESTAMP + INTERVAL '1 hour')`,
      [businessA.id, widgetInstallation.id, secretTokenHash],
    );

    // 1. Authorization check: non-platform user is denied
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/platform/widgets`, {
      headers: { cookie: cookieHeader(operatorCookies) },
    });
    assert.equal(forbiddenRes.status, 403);

    // 2. Directory list with search
    const listRes = await fetch(
      `${baseUrl}/api/v1/platform/widgets?businessId=${businessA.id}&search=Support`,
      { headers: { cookie: cookieHeader(adminCookies) } },
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.pagination.total, 1);
    assert.equal(listBody.widgets[0].id, widgetInstallation.id);
    assert.equal(listBody.widgets[0].activeSessionsCount, 1);

    // 3. Detail view exposes diagnostics and origin stats but never token_hash
    const detailRes = await fetch(`${baseUrl}/api/v1/platform/widgets/${widgetInstallation.id}`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(detailRes.status, 200);
    const detailText = await detailRes.text();
    assert.doesNotMatch(detailText, new RegExp(secretTokenHash));
    const detailBody = JSON.parse(detailText);
    assert.deepEqual(detailBody.widget.allowedOrigins, ['https://support.alpha.test']);
    assert.equal(detailBody.widget.sessionStats.activeSessions, 1);
    assert.equal(detailBody.widget.usageStats.totalConversations, 2);
    assert.equal(detailBody.widget.usageStats.totalTurns, 7);

    // 4. Disable widget revokes active visitor sessions and writes audit log
    const disableRes = await fetch(
      `${baseUrl}/api/v1/platform/widgets/${widgetInstallation.id}/disable`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Abuse mitigation' }),
      },
    );
    assert.equal(disableRes.status, 200);
    const disableBody = await disableRes.json();
    assert.equal(disableBody.revokedVisitorSessionCount, 1);
    assert.equal(disableBody.widget.status, 'disabled');
    assert.equal(disableBody.widget.sessionStats.activeSessions, 0);

    // Duplicate disable is rejected with 409
    const duplicateDisableRes = await fetch(
      `${baseUrl}/api/v1/platform/widgets/${widgetInstallation.id}/disable`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Duplicate check' }),
      },
    );
    assert.equal(duplicateDisableRes.status, 409);

    // 5. Re-enable widget
    const enableRes = await fetch(
      `${baseUrl}/api/v1/platform/widgets/${widgetInstallation.id}/enable`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Verified clean traffic' }),
      },
    );
    assert.equal(enableRes.status, 200);
    const enableBody = await enableRes.json();
    assert.equal(enableBody.widget.status, 'active');
  });

  await t.test('platform AI usage & cost analytics: aggregation, missing tokens/pricing, tenant isolation, and privacy', async () => {
    // Seed a second assistant message on convA without token usage metadata (mock) to verify responsesWithoutUsage
    await postgresPool.query(
      `INSERT INTO conversation_messages (business_id, conversation_id, sequence_number, role, content, metadata)
       VALUES ($1, $2, 3, 'assistant', 'Mock reply content secret', $3::jsonb)`,
      [
        businessA.id,
        convA.id,
        JSON.stringify({
          aiStatus: 'abstained',
          mode: 'mock',
          model: 'mock',
          grounded: false,
        }),
      ],
    );

    // 1. Authorization check: non-platform user is denied
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/platform/ai-usage/overview`, {
      headers: { cookie: cookieHeader(operatorCookies) },
    });
    assert.equal(forbiddenRes.status, 403);

    // 2. Overview returns exact token sums, missing-usage count, costAvailable: false, and no message content
    const overviewRes = await fetch(`${baseUrl}/api/v1/platform/ai-usage/overview`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(overviewRes.status, 200);
    const overviewText = await overviewRes.text();
    assert.doesNotMatch(overviewText, /Mock reply content secret/);
    assert.doesNotMatch(overviewText, /Secret tenant reply content/);
    const overviewBody = JSON.parse(overviewText);
    assert.equal(overviewBody.metrics.totalResponses, 2);
    assert.equal(overviewBody.metrics.completedResponses, 1);
    assert.equal(overviewBody.metrics.abstainedResponses, 1);
    assert.equal(overviewBody.metrics.tokens.total, 165);
    assert.equal(overviewBody.metrics.tokens.responsesWithUsage, 1);
    assert.equal(overviewBody.metrics.tokens.responsesWithoutUsage, 1);
    assert.equal(overviewBody.metrics.cost.costAvailable, false);
    assert.equal(overviewBody.metrics.cost.estimatedCostUsd, null);
    assert.equal(overviewBody.metrics.failedRequestsAvailable, false);

    // 3. Trends, providers, models, and tenant isolation
    const [trendsRes, providersRes, modelsRes, tenantsRes, tenantDetailRes] = await Promise.all([
      fetch(`${baseUrl}/api/v1/platform/ai-usage/trends?businessId=${businessA.id}`, {
        headers: { cookie: cookieHeader(adminCookies) },
      }),
      fetch(`${baseUrl}/api/v1/platform/ai-usage/providers`, {
        headers: { cookie: cookieHeader(adminCookies) },
      }),
      fetch(`${baseUrl}/api/v1/platform/ai-usage/models?provider=mock`, {
        headers: { cookie: cookieHeader(adminCookies) },
      }),
      fetch(`${baseUrl}/api/v1/platform/ai-usage/tenants?businessId=${businessB.id}`, {
        headers: { cookie: cookieHeader(adminCookies) },
      }),
      fetch(`${baseUrl}/api/v1/platform/ai-usage/tenants/${businessA.id}`, {
        headers: { cookie: cookieHeader(adminCookies) },
      }),
    ]);

    assert.equal(trendsRes.status, 200);
    const trendsBody = await trendsRes.json();
    assert.equal(trendsBody.costAvailable, false);
    assert.ok(trendsBody.points.length >= 1);

    assert.equal(providersRes.status, 200);
    const providersBody = await providersRes.json();
    assert.equal(providersBody.providers.length, 2);

    assert.equal(modelsRes.status, 200);
    const modelsBody = await modelsRes.json();
    assert.equal(modelsBody.models.length, 1);
    assert.equal(modelsBody.models[0].model, 'mock');

    assert.equal(tenantsRes.status, 200);
    const tenantsBody = await tenantsRes.json();
    assert.equal(tenantsBody.tenants.length, 1);
    assert.equal(tenantsBody.tenants[0].businessId, businessB.id);
    assert.equal(tenantsBody.tenants[0].totalResponses, 0);

    assert.equal(tenantDetailRes.status, 200);
    const tenantDetailBody = await tenantDetailRes.json();
    assert.equal(tenantDetailBody.tenant.businessId, businessA.id);
    assert.equal(tenantDetailBody.tenant.byProvider.length, 2);
  });

  await t.test('platform billing: plan CRUD, manual subscription lifecycle, snapshot isolation, payments/invoices, and RLS isolation', async () => {
    // 1. Non-platform user denied
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/platform/billing/overview`, {
      headers: { cookie: cookieHeader(operatorCookies) },
    });
    assert.equal(forbiddenRes.status, 403);

    // 2. Create two plans (Starter active, Legacy inactive)
    const createStarterRes = await fetch(`${baseUrl}/api/v1/platform/billing/plans`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({
        name: 'Starter',
        monthlyPriceCents: 2900,
        yearlyPriceCents: 29000,
        currency: 'USD',
        aiRequestLimit: 5000,
        widgetLimit: 2,
        staffLimit: 5,
        reason: 'Launch starter plan',
      }),
    });
    assert.equal(createStarterRes.status, 201);
    const starterPlan = (await createStarterRes.json()).plan;

    const createProRes = await fetch(`${baseUrl}/api/v1/platform/billing/plans`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({
        name: 'Pro',
        monthlyPriceCents: 9900,
        yearlyPriceCents: 99000,
        currency: 'USD',
        isActive: false,
        reason: 'Draft pro plan',
      }),
    });
    assert.equal(createProRes.status, 201);
    const proPlan = (await createProRes.json()).plan;

    // 3. Inactive plan cannot be assigned
    const inactiveAssignRes = await fetch(`${baseUrl}/api/v1/platform/billing/subscriptions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({
        businessId: businessA.id,
        planId: proPlan.id,
        billingInterval: 'monthly',
        trialDays: 0,
        reason: 'Attempt inactive plan',
      }),
    });
    assert.equal(inactiveAssignRes.status, 409);
    assert.equal((await inactiveAssignRes.json()).error.code, 'PLAN_INACTIVE');

    // 4. Assign active Starter plan to businessA; duplicate assignment rejected
    const assignRes = await fetch(`${baseUrl}/api/v1/platform/billing/subscriptions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({
        businessId: businessA.id,
        planId: starterPlan.id,
        billingInterval: 'monthly',
        trialDays: 14,
        reason: 'Assign trial to Alpha Hospitality',
      }),
    });
    assert.equal(assignRes.status, 201);
    const subscription = (await assignRes.json()).subscription;
    assert.equal(subscription.status, 'trialing');
    assert.equal(subscription.unitPriceCents, 2900);

    const dupAssignRes = await fetch(`${baseUrl}/api/v1/platform/billing/subscriptions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({
        businessId: businessA.id,
        planId: starterPlan.id,
        billingInterval: 'monthly',
        trialDays: 0,
        reason: 'Duplicate check',
      }),
    });
    assert.equal(dupAssignRes.status, 409);

    // 5. Editing Starter plan price does not mutate existing subscription snapshot
    const editPlanRes = await fetch(`${baseUrl}/api/v1/platform/billing/plans/${starterPlan.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ monthlyPriceCents: 3900, reason: 'Price increase for new signups' }),
    });
    assert.equal(editPlanRes.status, 200);
    const subAfterPlanEdit = await (
      await fetch(`${baseUrl}/api/v1/platform/billing/subscriptions/${subscription.id}`, {
        headers: { cookie: cookieHeader(adminCookies) },
      })
    ).json();
    assert.equal(subAfterPlanEdit.subscription.unitPriceCents, 2900);

    // 6. Activate Pro plan, change plan, extend, suspend, cancel, reactivate
    await fetch(`${baseUrl}/api/v1/platform/billing/plans/${proPlan.id}/activate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader(adminCookies),
        'x-csrf-token': adminCookies.onussync_csrf,
      },
      body: JSON.stringify({ reason: 'Enable Pro tier' }),
    });

    const changeRes = await fetch(
      `${baseUrl}/api/v1/platform/billing/subscriptions/${subscription.id}/change-plan`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ planId: proPlan.id, billingInterval: 'yearly', reason: 'Upgrade' }),
      },
    );
    assert.equal(changeRes.status, 200);
    assert.equal((await changeRes.json()).subscription.unitPriceCents, 99000);

    const cancelRes = await fetch(
      `${baseUrl}/api/v1/platform/billing/subscriptions/${subscription.id}/cancel`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Customer churn' }),
      },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).subscription.status, 'cancelled');

    const reactivateRes = await fetch(
      `${baseUrl}/api/v1/platform/billing/subscriptions/${subscription.id}/reactivate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader(adminCookies),
          'x-csrf-token': adminCookies.onussync_csrf,
        },
        body: JSON.stringify({ reason: 'Customer returned' }),
      },
    );
    assert.equal(reactivateRes.status, 200);
    assert.equal((await reactivateRes.json()).subscription.status, 'active');

    // 7. Overview, payments, invoices report gatewayConfigured: false
    const ov = await (
      await fetch(`${baseUrl}/api/v1/platform/billing/overview`, {
        headers: { cookie: cookieHeader(adminCookies) },
      })
    ).json();
    assert.equal(ov.gatewayConfigured, false);
    assert.equal(ov.revenueAvailable, false);
    assert.equal(ov.mrrCents, null);

    // 8. Tenant RLS role cannot read billing tables
    await assert.rejects(
      () =>
        runWithTenantRls(businessB.id, async (client) => {
          await client.query(`SELECT id FROM tenant_subscriptions`);
        }),
      /permission denied/i,
    );

    // 9. Infrastructure monitoring endpoints require platform admin & report live DB status safely
    const unauthInfra = await fetch(`${baseUrl}/api/v1/platform/infrastructure/overview`);
    assert.equal(unauthInfra.status, 401);

    const tenantInfra = await fetch(`${baseUrl}/api/v1/platform/infrastructure/overview`, {
      headers: { cookie: cookieHeader(operatorCookies) },
    });
    assert.equal(tenantInfra.status, 403);

    const infraOverviewRes = await fetch(
      `${baseUrl}/api/v1/platform/infrastructure/overview?refresh=true`,
      { headers: { cookie: cookieHeader(adminCookies) } },
    );
    assert.equal(infraOverviewRes.status, 200);
    const infraOverviewText = await infraOverviewRes.text();
    const infraOverview = JSON.parse(infraOverviewText);
    assert.equal(Array.isArray(infraOverview.services), true);
    assert.equal(infraOverview.services.length, 8);
    const pgSvc = infraOverview.services.find((s) => s.name === 'postgres');
    assert.equal(pgSvc.status, 'healthy');
    assert.equal(infraOverviewText.includes('postgres://'), false);

    const infraInvalidSvc = await fetch(
      `${baseUrl}/api/v1/platform/infrastructure/services/nonexistent`,
      { headers: { cookie: cookieHeader(adminCookies) } },
    );
    assert.equal(infraInvalidSvc.status, 400);

    const infraMetricsRes = await fetch(`${baseUrl}/api/v1/platform/infrastructure/metrics`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(infraMetricsRes.status, 200);
    const infraMetrics = await infraMetricsRes.json();
    assert.equal(infraMetrics.database.status, 'healthy');
    assert.equal(infraMetrics.database.pool.max, 10);

    const infraHistoryRes = await fetch(`${baseUrl}/api/v1/platform/infrastructure/history`, {
      headers: { cookie: cookieHeader(adminCookies) },
    });
    assert.equal(infraHistoryRes.status, 200);
    const infraHistory = await infraHistoryRes.json();
    assert.equal(infraHistory.available, false);
    assert.deepEqual(infraHistory.snapshots, []);
  });
});
