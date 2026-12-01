import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createSuperAdminFixture,
  TEST_ADMIN_SESSION,
} from './helpers/superAdminFixture.mjs';

const TENANT_A_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_B_ID = '22222222-2222-4222-8222-222222222222';
const AUDIT_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AUDIT_2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeTenant(id, name, status = 'active', extra = {}) {
  return {
    id,
    name,
    status,
    suspendedAt: status === 'suspended' ? '2026-12-01T08:00:00.000Z' : null,
    suspendedReason: status === 'suspended' ? 'Billing review' : null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    memberCount: 4,
    locationCount: 2,
    assistantCount: 1,
    documentCount: 12,
    conversationCount: 45,
    ...extra,
  };
}

function makeAuditLog(id, action, targetId, reason, metadata = { previousStatus: 'active' }) {
  return {
    id,
    platformAdminId: 'pa-1',
    actorUserId: 'admin-user-1',
    actorEmail: 'platform-admin@onussync.test',
    actorDisplayName: 'Platform Operator',
    action,
    targetType: 'business',
    targetId,
    reason,
    metadata,
    requestId: `req-${id.slice(0, 8)}`,
    createdAt: '2026-12-01T09:30:00.000Z',
  };
}

test('A. Authentication: login screen, empty validation, failure, success, session restore, and logout', async (t) => {
  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: false,
    api: ({ path, method, body, send, setAuthenticated }) => {
      if (path === '/platform/auth/login' && method === 'POST') {
        if (body?.password === 'wrong-pass') {
          return send(
            { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } },
            401,
          );
        }
        setAuthenticated(true);
        return send(TEST_ADMIN_SESSION);
      }
      return undefined;
    },
  });

  // 1. Login screen renders
  await page.getByRole('heading', { name: 'Platform Administrator Sign In' }).waitFor();
  const emailInput = page.getByLabel('Platform Admin Email');
  const passwordInput = page.getByLabel('Password');
  const submitBtn = page.getByRole('button', { name: 'Sign in to Platform Admin' });

  // 2. Empty form validation prevents submission
  await submitBtn.click();
  const loginCallsAfterEmpty = requests.filter((r) => r.path === '/platform/auth/login');
  assert.equal(loginCallsAfterEmpty.length, 0);

  // 3. Login failure renders error alert
  await emailInput.fill('platform-admin@onussync.test');
  await passwordInput.fill('wrong-pass');
  await submitBtn.click();
  const alertText = await page.getByRole('alert').textContent();
  assert.match(alertText ?? '', /Invalid email or password\. \(INVALID_CREDENTIALS\)/);

  // 4. Successful login transitions to Platform Overview
  await passwordInput.fill('correct-pass');
  await submitBtn.click();
  await page.getByRole('heading', { name: 'Platform Overview', level: 2 }).waitFor();

  // 5. Session restoration on page reload
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Platform Overview', level: 2 }).waitFor();

  // 6. Logout sends CSRF header and returns to login screen
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Platform Administrator Sign In' }).waitFor();
  const logoutReq = requests.find((r) => r.path === '/platform/auth/logout');
  assert.ok(logoutReq);
  assert.equal(logoutReq.csrf, TEST_ADMIN_SESSION.session.csrfToken);
});

test('B. Tenant Directory: search, status filter, pagination, detail inspection, modal error recovery, and suspend/activate', async (t) => {
  const allTenants = [
    makeTenant(TENANT_A_ID, 'Alpha Dental', 'active'),
    makeTenant(TENANT_B_ID, 'Beta Wellness', 'suspended'),
    ...Array.from({ length: 53 }, (_, index) =>
      makeTenant(
        `33333333-3333-4333-8333-${String(index + 1).padStart(12, '0')}`,
        `Tenant ${index + 3}`,
        'active',
      ),
    ),
  ];
  let failNextSuspend = true;

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, body, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        let filtered = allTenants;
        if (query.status) {
          filtered = filtered.filter((item) => item.status === query.status);
        }
        if (query.search) {
          const term = query.search.toLowerCase();
          filtered = filtered.filter((item) => item.name.toLowerCase().includes(term));
        }
        const limit = Number(query.limit ?? 50);
        const offset = Number(query.offset ?? 0);
        return send({
          tenants: filtered.slice(offset, offset + limit),
          pagination: { total: filtered.length, limit, offset },
        });
      }

      if (path === `/platform/tenants/${TENANT_A_ID}` && method === 'GET') {
        const tenant = allTenants.find((item) => item.id === TENANT_A_ID);
        return send({ tenant: { ...tenant, leadCount: 19, bookingCount: 7 } });
      }

      if (path === `/platform/tenants/${TENANT_A_ID}/suspend` && method === 'POST') {
        if (failNextSuspend) {
          failNextSuspend = false;
          return send(
            { error: { code: 'INTERNAL_ERROR', message: 'Temporary database timeout.' } },
            500,
          );
        }
        const idx = allTenants.findIndex((item) => item.id === TENANT_A_ID);
        allTenants[idx] = makeTenant(TENANT_A_ID, 'Alpha Dental', 'suspended', {
          suspendedReason: body.reason,
        });
        return send({
          tenant: { ...allTenants[idx], leadCount: 19, bookingCount: 7 },
          auditLogId: AUDIT_1_ID,
        });
      }

      if (path === '/platform/audit-logs' && query.targetId === TENANT_A_ID) {
        return send({
          auditLogs: [makeAuditLog(AUDIT_1_ID, 'tenant.activated', TENANT_A_ID, 'Initial setup')],
          pagination: { total: 1, limit: 10, offset: 0 },
        });
      }

      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Tenant Directory' }).click();
  await page.getByRole('heading', { name: 'Tenant Directory', level: 2 }).waitFor();
  await page.getByText('Alpha Dental').waitFor();

  // Pagination: Page 1 of 2 -> Next -> Page 2 of 2 -> Previous
  await page.getByText('Page 1 of 2').waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByText('Page 2 of 2').waitFor();
  await page.getByRole('button', { name: 'Previous' }).click();
  await page.getByText('Page 1 of 2').waitFor();

  // Status filter
  await page.getByLabel('Filter by status').selectOption('suspended');
  await page.getByText('Beta Wellness').waitFor();
  assert.equal(await page.getByText('Alpha Dental').count(), 0);

  // Reset & Search
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByLabel('Search business name').fill('Alpha');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByText('Alpha Dental').waitFor();
  assert.equal(await page.getByText('Beta Wellness').count(), 0);

  // Tenant detail inspection & per-tenant audit history
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('heading', { name: 'Tenant Details: Alpha Dental' }).waitFor();
  await page.getByText('Initial setup').waitFor();

  // Suspend modal: API error preserves modal & reason, then retry succeeds
  await page.getByRole('button', { name: 'Suspend' }).first().click();
  const reasonBox = page.getByLabel('Audit Reason (required)');
  await reasonBox.fill('Overdue invoice #402');
  await page.getByRole('button', { name: 'Confirm Suspend' }).click();

  const modalAlert = await page.getByRole('dialog').getByRole('alert').textContent();
  assert.match(modalAlert ?? '', /Temporary database timeout\. \(INTERNAL_ERROR\)/);
  assert.equal(await reasonBox.inputValue(), 'Overdue invoice #402');

  await page.getByRole('button', { name: 'Confirm Suspend' }).click();
  const successBanner = await page.getByRole('status').textContent();
  assert.match(successBanner ?? '', /Tenant "Alpha Dental" is now suspended/);

  const suspendReq = requests.find((r) => r.path === `/platform/tenants/${TENANT_A_ID}/suspend`);
  assert.equal(suspendReq?.csrf, TEST_ADMIN_SESSION.session.csrfToken);
});

test('C. Audit Logs: action filter, UUID validation, pagination, inspector, and tenant-specific handoff', async (t) => {
  const logs = [
    makeAuditLog(AUDIT_1_ID, 'tenant.suspended', TENANT_A_ID, 'Abuse review', {
      previousStatus: 'active',
      newStatus: 'suspended',
    }),
    makeAuditLog(AUDIT_2_ID, 'tenant.activated', TENANT_B_ID, 'Resolved', {
      previousStatus: 'suspended',
      newStatus: 'active',
    }),
    ...Array.from({ length: 53 }, (_, index) =>
      makeAuditLog(
        `cccccccc-cccc-4ccc-8ccc-${String(index + 1).padStart(12, '0')}`,
        'tenant.activated',
        TENANT_B_ID,
        `Bulk log ${index + 3}`,
      ),
    ),
  ];

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        return send({
          tenants: [makeTenant(TENANT_A_ID, 'Alpha Dental', 'active')],
          pagination: { total: 1, limit: 50, offset: 0 },
        });
      }
      if (path === `/platform/tenants/${TENANT_A_ID}` && method === 'GET') {
        return send({
          tenant: { ...makeTenant(TENANT_A_ID, 'Alpha Dental', 'active'), leadCount: 5, bookingCount: 2 },
        });
      }
      if (path === '/platform/audit-logs' && method === 'GET') {
        let filtered = logs;
        if (query.action) {
          filtered = filtered.filter((item) => item.action === query.action);
        }
        if (query.targetId) {
          filtered = filtered.filter((item) => item.targetId === query.targetId);
        }
        const limit = Number(query.limit ?? 50);
        const offset = Number(query.offset ?? 0);
        return send({
          auditLogs: filtered.slice(offset, offset + limit),
          pagination: { total: filtered.length, limit, offset },
        });
      }
      return undefined;
    },
  });

  // Navigate via Tenant Details -> Open in Audit Logs for tenant-specific audit history
  await page.getByRole('button', { name: 'Tenant Directory' }).click();
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Open in Audit Logs' }).click();

  await page.getByRole('heading', { name: 'Platform Audit Logs', level: 2 }).waitFor();
  assert.equal(await page.getByLabel('Filter by target UUID').inputValue(), TENANT_A_ID);
  await page.getByText('Abuse review').waitFor();

  // Reset to all logs and check pagination
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByText('Page 1 of 2').waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByText('Page 2 of 2').waitFor();
  await page.getByRole('button', { name: 'Previous' }).click();

  // Invalid UUID validation does not send API request
  const requestCountBeforeInvalid = requests.length;
  await page.getByLabel('Filter by target UUID').fill('not-a-valid-uuid');
  await page.getByRole('button', { name: 'Apply' }).click();
  const uuidAlert = await page.getByRole('alert').textContent();
  assert.match(uuidAlert ?? '', /Target ID must be a valid UUID/);
  assert.equal(requests.length, requestCountBeforeInvalid);

  // Valid UUID + action filter + Inspect expandable row
  await page.getByLabel('Filter by target UUID').fill(TENANT_A_ID);
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByLabel('Filter by action').selectOption('tenant.suspended');
  await page.getByRole('button', { name: 'Inspect' }).first().click();
  await page.getByText(`req-${AUDIT_1_ID.slice(0, 8)}`).waitFor();
  await page.getByText('"newStatus": "suspended"').waitFor();
  await page.getByRole('button', { name: 'Hide' }).click();
});

test('D. Overview: health indicators, degraded status alert, and tenant quick navigation', async (t) => {
  const { page } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, send }) => {
      if (path === '/platform/overview') {
        return send({
          status: 'degraded',
          timestamp: '2026-12-01T10:00:00.000Z',
          uptimeSeconds: 7205,
          dependencies: {
            database: { status: 'unavailable', latencyMs: null },
            redis: { status: 'ready' },
          },
          usage: {
            tenants: { total: 8, active: 6, suspended: 2 },
            users: { total: 22, platformAdminsActive: 2 },
            resources: {
              locations: 10,
              assistants: 8,
              documents: 40,
              conversations: 120,
              leads: 18,
              bookings: 9,
            },
          },
        });
      }
      if (path === '/platform/tenants') {
        const items =
          query.status === 'suspended'
            ? [makeTenant(TENANT_B_ID, 'Suspended Corp', 'suspended')]
            : [];
        return send({
          tenants: items,
          pagination: { total: items.length, limit: 50, offset: 0 },
        });
      }
      return undefined;
    },
  });

  await page.getByRole('heading', { name: 'Platform Overview', level: 2 }).waitFor();
  const degradedAlert = await page.getByRole('alert').textContent();
  assert.match(degradedAlert ?? '', /Platform health is degraded/);
  await page.getByText('unavailable', { exact: true }).waitFor();

  // Quick navigation to suspended tenants
  await page.getByRole('button', { name: 'Filter suspended' }).click();
  await page.getByRole('heading', { name: 'Tenant Directory', level: 2 }).waitFor();
  assert.equal(await page.getByLabel('Filter by status').inputValue(), 'suspended');
  await page.getByText('Suspended Corp').waitFor();
});

