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

      if (path === `/platform/tenants/${TENANT_A_ID}/members` && method === 'GET') {
        return send({
          businessId: TENANT_A_ID,
          members: [
            {
              membershipId: 'mem-1',
              userId: 'user-owner-1',
              businessId: TENANT_A_ID,
              email: 'owner@alphadental.test',
              displayName: 'Dr. Alice Owner',
              role: 'owner',
              invitationType: 'business_owner',
              membershipStatus: 'active',
              accountStatus: 'active',
              activeSessionCount: 2,
              lastSeenAt: '2026-12-01T09:00:00.000Z',
              createdAt: '2026-11-01T00:00:00.000Z',
              updatedAt: '2026-12-01T09:00:00.000Z',
              deactivatedAt: null,
            },
            {
              membershipId: 'mem-2',
              userId: 'user-op-1',
              businessId: TENANT_A_ID,
              email: 'operator@alphadental.test',
              displayName: 'Bob Operator',
              role: 'operator',
              invitationType: null,
              membershipStatus: 'active',
              accountStatus: 'active',
              activeSessionCount: 1,
              lastSeenAt: '2026-12-01T08:30:00.000Z',
              createdAt: '2026-11-05T00:00:00.000Z',
              updatedAt: '2026-12-01T08:30:00.000Z',
              deactivatedAt: null,
            },
            {
              membershipId: 'mem-3',
              userId: 'user-staff-1',
              businessId: TENANT_A_ID,
              email: 'staff@alphadental.test',
              displayName: 'Carol Staff',
              role: 'operator',
              invitationType: 'staff',
              membershipStatus: 'pending',
              accountStatus: 'pending_activation',
              activeSessionCount: 0,
              lastSeenAt: null,
              createdAt: '2026-12-01T07:00:00.000Z',
              updatedAt: '2026-12-01T07:00:00.000Z',
              deactivatedAt: null,
            },
          ],
        });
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

  // Tenant detail inspection, staff/members visibility & per-tenant audit history
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('heading', { name: 'Tenant Details: Alpha Dental' }).waitFor();
  await page.getByRole('heading', { name: 'Tenant Staff & Members' }).waitFor();
  await page.getByText('Dr. Alice Owner').waitFor();
  await page.getByText('Bob Operator').waitFor();
  await page.getByText('Carol Staff').waitFor();
  await page.getByText('operator (staff)').waitFor();
  await page.getByText('Pending activation').waitFor();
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

  // Actor filter + invalid date range validation + valid date range
  await page.getByLabel('From date').fill('2026-12-10');
  await page.getByLabel('To date').fill('2026-12-01');
  await page.getByRole('button', { name: 'Apply' }).click();
  const dateAlert = await page.getByRole('alert').textContent();
  assert.match(dateAlert ?? '', /From date must be on or before To date/);

  await page.getByLabel('Filter by actor').fill('platform-admin@onussync.test');
  await page.getByLabel('From date').fill('2026-12-01');
  await page.getByLabel('To date').fill('2026-12-10');
  await page.getByRole('button', { name: 'Apply' }).click();
  assert.ok(
    requests.some(
      (r) =>
        r.path === '/platform/audit-logs' &&
        r.query.actor === 'platform-admin@onussync.test' &&
        r.query.from === '2026-12-01' &&
        r.query.to === '2026-12-10',
    ),
  );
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

test('E. Users & Access: directory, user inspection, platform admin grant/revoke, session revoke, and memberships', async (t) => {
  const TARGET_USER_ID = '44444444-4444-4444-8444-444444444444';
  const MEMBERSHIP_ID = '55555555-5555-4555-8555-555555555555';

  let userState = {
    id: TARGET_USER_ID,
    email: 'jordan@alphadental.test',
    displayName: 'Jordan Lee',
    createdAt: '2026-11-15T00:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    platformAdminStatus: 'none',
    membershipCount: 0,
    activeSessionCount: 2,
    lastSeenAt: '2026-12-01T09:45:00.000Z',
    platformAdmin: null,
    memberships: [],
  };

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, body, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        return send({
          tenants: [makeTenant(TENANT_A_ID, 'Alpha Dental', 'active')],
          pagination: { total: 1, limit: 100, offset: 0 },
        });
      }
      if (path === '/platform/users' && method === 'GET') {
        const matchesStatus =
          !query.platformAdminStatus || userState.platformAdminStatus === query.platformAdminStatus;
        const matchesSearch =
          !query.search ||
          userState.email.toLowerCase().includes(query.search.toLowerCase()) ||
          userState.displayName.toLowerCase().includes(query.search.toLowerCase());
        const users = matchesStatus && matchesSearch ? [userState] : [];
        return send({
          users,
          pagination: { total: users.length, limit: 50, offset: 0 },
        });
      }
      if (path === `/platform/users/${TARGET_USER_ID}` && method === 'GET') {
        return send({ user: userState });
      }
      if (path === `/platform/users/${TARGET_USER_ID}/platform-admin/grant` && method === 'POST') {
        userState = {
          ...userState,
          platformAdminStatus: 'active',
          updatedAt: '2026-12-01T10:01:00.000Z',
          platformAdmin: {
            id: 'pa-2',
            userId: TARGET_USER_ID,
            status: 'active',
            createdAt: '2026-12-01T10:01:00.000Z',
            updatedAt: '2026-12-01T10:01:00.000Z',
          },
        };
        return send({ user: userState, auditLogId: AUDIT_1_ID });
      }
      if (path === `/platform/users/${TARGET_USER_ID}/platform-admin/revoke` && method === 'POST') {
        userState = {
          ...userState,
          platformAdminStatus: 'revoked',
          activeSessionCount: 0,
          updatedAt: '2026-12-01T10:02:00.000Z',
          platformAdmin: {
            id: 'pa-2',
            userId: TARGET_USER_ID,
            status: 'revoked',
            createdAt: '2026-12-01T10:01:00.000Z',
            updatedAt: '2026-12-01T10:02:00.000Z',
          },
        };
        return send({ user: userState, auditLogId: AUDIT_2_ID, revokedSessionsCount: 2 });
      }
      if (path === `/platform/users/${TARGET_USER_ID}/memberships` && method === 'POST') {
        userState = {
          ...userState,
          membershipCount: 1,
          updatedAt: '2026-12-01T10:03:00.000Z',
          memberships: [
            {
              id: MEMBERSHIP_ID,
              businessId: TENANT_A_ID,
              businessName: 'Alpha Dental',
              businessStatus: 'active',
              role: body.role,
              createdAt: '2026-12-01T10:03:00.000Z',
              updatedAt: '2026-12-01T10:03:00.000Z',
            },
          ],
        };
        return send({ user: userState, membershipId: MEMBERSHIP_ID, auditLogId: AUDIT_1_ID }, 201);
      }
      if (
        path === `/platform/users/${TARGET_USER_ID}/memberships/${MEMBERSHIP_ID}` &&
        method === 'PATCH'
      ) {
        userState = {
          ...userState,
          updatedAt: '2026-12-01T10:04:00.000Z',
          memberships: userState.memberships.map((m) =>
            m.id === MEMBERSHIP_ID ? { ...m, role: body.role } : m,
          ),
        };
        return send({ user: userState, auditLogId: AUDIT_2_ID });
      }
      if (
        path === `/platform/users/${TARGET_USER_ID}/memberships/${MEMBERSHIP_ID}` &&
        method === 'DELETE'
      ) {
        userState = {
          ...userState,
          membershipCount: 0,
          updatedAt: '2026-12-01T10:05:00.000Z',
          memberships: [],
        };
        return send({ user: userState, auditLogId: AUDIT_1_ID });
      }
      if (path === '/platform/audit-logs' && method === 'GET') {
        return send({ auditLogs: [], pagination: { total: 0, limit: 10, offset: 0 } });
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Users & Access' }).click();
  await page.getByRole('heading', { name: 'Users & Access', level: 2 }).waitFor();
  await page.getByText('Jordan Lee').waitFor();

  // Inspect user
  await page.getByRole('button', { name: 'Manage Access' }).click();
  await page.getByRole('heading', { name: 'User Details: Jordan Lee' }).waitFor();

  // Grant platform admin
  await page.getByRole('button', { name: 'Grant Platform Admin' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (optional)').fill('On-call escalation');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(`Platform admin access granted to ${userState.email}.`).waitFor();

  // Revoke platform admin
  await page.getByRole('button', { name: 'Revoke Platform Admin' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (required)').fill('Incident closed');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(`Platform admin access revoked for ${userState.email}`).waitFor();

  // Assign membership, change role, then remove
  await page.getByRole('button', { name: 'Assign Membership' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Tenant Role').selectOption('operator');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(`Assigned operator membership to ${userState.email}.`).waitFor();

  await page.getByRole('button', { name: 'Change Role' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Tenant Role').selectOption('owner');
  await page.getByLabel('Audit Reason (required)').fill('Promote to owner');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(`Updated membership role to owner for ${userState.email}.`).waitFor();

  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (required)').fill('Offboarding');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(`Removed tenant membership from ${userState.email}.`).waitFor();

  const mutationReqs = requests.filter((r) => ['POST', 'PATCH', 'DELETE'].includes(r.method));
  assert.equal(mutationReqs.length, 5);
  for (const req of mutationReqs) {
    assert.equal(req.csrf, TEST_ADMIN_SESSION.session.csrfToken);
  }

  // Tenant and business-role filters
  await page.getByLabel('Filter by tenant').selectOption(TENANT_A_ID);
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/platform/users') && res.url().includes('businessRole=staff'),
    ),
    page.getByLabel('Filter by business role').selectOption('staff'),
  ]);
  assert.ok(
    requests.some(
      (r) =>
        r.path === '/platform/users' &&
        r.query.businessId === TENANT_A_ID &&
        r.query.businessRole === 'staff',
    ),
  );
});

test('F. AI Assistants: directory filters, detail inspection, usage/config overview, and public access toggle', async (t) => {
  const ASSISTANT_ID = '66666666-6666-4666-8666-666666666666';
  const WIDGET_ID = '77777777-7777-4777-8777-777777777777';

  let assistantState = {
    id: ASSISTANT_ID,
    businessId: TENANT_A_ID,
    businessName: 'Alpha Dental',
    businessStatus: 'active',
    locationId: null,
    locationName: null,
    displayName: 'Alpha Concierge',
    publishState: 'published',
    publishedVersionNumber: 2,
    draftVersionNumber: 3,
    totalVersions: 3,
    publicAccessStatus: 'active',
    activeWidgetCount: 1,
    disabledWidgetCount: 0,
    healthStatus: 'degraded',
    conversationCount: 24,
    assistantResponseCount: 68,
    toolFailureCount: 2,
    lastActivityAt: '2026-12-01T10:15:00.000Z',
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-12-01T10:15:00.000Z',
    publishedConfig: {
      versionId: '88888888-8888-4888-8888-888888888888',
      versionNumber: 2,
      status: 'published',
      displayName: 'Alpha Concierge',
      language: 'en',
      tone: 'professional',
      modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 },
      allowedTools: ['lookup_availability', 'request_lead_capture'],
      allowedKnowledgeScopes: ['public'],
      knowledgeLocationScope: 'business_wide',
      selectedKnowledgeLocationCount: 0,
      publishedAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-11-20T00:00:00.000Z',
    },
    draftConfig: null,
    usage: {
      conversationsTotal: 24,
      conversationsVisitor: 20,
      conversationsPlayground: 4,
      handoffsRequested: 1,
      aiResponsesTotal: 68,
      aiCompleted: 64,
      aiAbstained: 4,
      aiGrounded: 55,
      exactCacheHits: 10,
      semanticCacheHits: 5,
      geminiResponses: 53,
      mockResponses: 0,
      inputTokens: 18500,
      outputTokens: 6400,
      totalTokens: 24900,
      latencySampleSize: 53,
      latencyAvgMs: 840,
      latencyP95Ms: 1420,
      toolFailures: 2,
    },
    widgetInstallations: [
      {
        id: WIDGET_ID,
        name: 'Primary Booking Widget',
        status: 'active',
        allowedOriginCount: 2,
        createdAt: '2026-11-21T00:00:00.000Z',
        updatedAt: '2026-11-21T00:00:00.000Z',
      },
    ],
  };

  let failNextDisable = true;

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        return send({
          tenants: [makeTenant(TENANT_A_ID, 'Alpha Dental', 'active')],
          pagination: { total: 1, limit: 100, offset: 0 },
        });
      }
      if (path === '/platform/assistants' && method === 'GET') {
        const matchesPublish =
          !query.publishState || assistantState.publishState === query.publishState;
        const matchesAccess =
          !query.publicAccessStatus ||
          assistantState.publicAccessStatus === query.publicAccessStatus;
        const matchesSearch =
          !query.search ||
          assistantState.displayName.toLowerCase().includes(query.search.toLowerCase()) ||
          assistantState.businessName.toLowerCase().includes(query.search.toLowerCase());
        const assistants = matchesPublish && matchesAccess && matchesSearch ? [assistantState] : [];
        return send({
          assistants,
          pagination: { total: assistants.length, limit: 50, offset: 0 },
        });
      }
      if (path === `/platform/assistants/${ASSISTANT_ID}` && method === 'GET') {
        return send({ assistant: assistantState });
      }
      if (path === `/platform/assistants/${ASSISTANT_ID}/public-access/disable` && method === 'POST') {
        if (failNextDisable) {
          failNextDisable = false;
          return send({ error: { code: 'TRANSIENT_FAILURE', message: 'Temporary error' } }, 500);
        }
        assistantState = {
          ...assistantState,
          publicAccessStatus: 'disabled',
          activeWidgetCount: 0,
          disabledWidgetCount: 1,
          updatedAt: '2026-12-01T10:20:00.000Z',
          widgetInstallations: assistantState.widgetInstallations.map((w) => ({
            ...w,
            status: 'disabled',
          })),
        };
        return send({
          assistant: assistantState,
          updatedInstallationCount: 1,
          revokedVisitorSessionCount: 3,
          auditLogId: AUDIT_1_ID,
        });
      }
      if (path === `/platform/assistants/${ASSISTANT_ID}/public-access/enable` && method === 'POST') {
        assistantState = {
          ...assistantState,
          publicAccessStatus: 'active',
          activeWidgetCount: 1,
          disabledWidgetCount: 0,
          updatedAt: '2026-12-01T10:25:00.000Z',
          widgetInstallations: assistantState.widgetInstallations.map((w) => ({
            ...w,
            status: 'active',
          })),
        };
        return send({
          assistant: assistantState,
          updatedInstallationCount: 1,
          revokedVisitorSessionCount: 0,
          auditLogId: AUDIT_2_ID,
        });
      }
      if (path === '/platform/audit-logs' && method === 'GET') {
        return send({ auditLogs: [], pagination: { total: 0, limit: 10, offset: 0 } });
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'AI Assistants' }).click();
  await page.getByRole('heading', { name: 'AI Assistants', level: 2 }).waitFor();
  await page.getByText('Alpha Concierge').waitFor();

  // Inspect assistant details
  await page.getByRole('button', { name: 'Inspect' }).click();
  await page.getByRole('heading', { name: 'Assistant Details: Alpha Concierge' }).waitFor();
  await page.getByText('24,900').waitFor();
  await page.getByText('Primary Booking Widget').waitFor();

  // Disable public access with API error recovery
  await page.getByRole('button', { name: 'Disable Public Access' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (required)').fill('Tool failure investigation');
  await page.getByRole('button', { name: 'Confirm Disable' }).click();
  const modalAlert = await page.getByRole('dialog').getByRole('alert').textContent();
  assert.match(modalAlert ?? '', /Temporary error \(TRANSIENT_FAILURE\)/);

  // Retry succeeds
  await page.getByRole('button', { name: 'Confirm Disable' }).click();
  await page.getByText(/Disabled 1 widget installation\(s\) and revoked 3 visitor session\(s\)/).waitFor();

  // Re-enable public access
  await page.getByRole('button', { name: 'Enable Public Access' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Confirm Enable' }).click();
  await page.getByText(/Enabled 1 widget installation\(s\) for Alpha Concierge/).waitFor();

  const postReqs = requests.filter((r) => r.method === 'POST');
  assert.equal(postReqs.length, 3);
  for (const req of postReqs) {
    assert.equal(req.csrf, TEST_ADMIN_SESSION.session.csrfToken);
  }
});

test('G. Knowledge Bases: Qdrant health, KB directory, document metadata, failed retry, and cache invalidation', async (t) => {
  const DOC_READY_ID = '99999999-9999-4999-8999-999999999991';
  const DOC_FAILED_ID = '99999999-9999-4999-8999-999999999992';
  const VER_FAILED_ID = '99999999-9999-4999-8999-999999999993';

  let kbState = {
    businessId: TENANT_A_ID,
    businessName: 'Alpha Dental',
    businessStatus: 'active',
    healthStatus: 'degraded',
    totalDocuments: 2,
    readyDocuments: 1,
    processingDocuments: 0,
    failedDocuments: 1,
    publicDocuments: 1,
    staffOnlyDocuments: 1,
    totalChunks: 14,
    activeBytes: 4096,
    totalVersionBytes: 6144,
    failedIngestionJobs: 1,
    pendingIngestionJobs: 0,
    failedCleanupJobs: 0,
    pendingCleanupJobs: 0,
    qdrantCollections: ['kb_v1_768'],
    knowledgeEpoch: 3,
    lastInvalidatedAt: '2026-12-01T08:00:00.000Z',
    lastInvalidatedReason: 'initialized',
    lastIndexedAt: '2026-12-01T09:00:00.000Z',
    lastDocumentUpdatedAt: '2026-12-01T09:30:00.000Z',
    recentFailures: [
      {
        id: 'fail-job-1',
        jobKind: 'ingestion',
        documentId: DOC_FAILED_ID,
        documentTitle: 'Internal Pricing SOP',
        documentVersionId: VER_FAILED_ID,
        status: 'failed',
        attemptCount: 3,
        maxAttempts: 3,
        lastError: 'Embedding timeout',
        updatedAt: '2026-12-01T09:30:00.000Z',
      },
    ],
  };

  let docsState = [
    {
      id: DOC_READY_ID,
      businessId: TENANT_A_ID,
      title: 'Public FAQ',
      visibility: 'public',
      status: 'ready',
      locationId: null,
      locationName: null,
      currentVersionNumber: 1,
      activeVersionId: 'ver-ready-1',
      latestVersionId: 'ver-ready-1',
      latestVersionStatus: 'ready',
      sourceFilename: 'faq.md',
      mimeType: 'text/markdown',
      byteSize: 4096,
      charCount: 3800,
      chunkCount: 14,
      qdrantCollection: 'kb_v1_768',
      embeddingModel: 'gemini-embedding-001',
      embeddingDimensions: 768,
      indexedAt: '2026-12-01T09:00:00.000Z',
      failureReason: null,
      createdAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-12-01T09:00:00.000Z',
    },
    {
      id: DOC_FAILED_ID,
      businessId: TENANT_A_ID,
      title: 'Internal Pricing SOP',
      visibility: 'staff_only',
      status: 'failed',
      locationId: null,
      locationName: null,
      currentVersionNumber: 1,
      activeVersionId: null,
      latestVersionId: VER_FAILED_ID,
      latestVersionStatus: 'failed',
      sourceFilename: 'sop.txt',
      mimeType: 'text/plain',
      byteSize: 2048,
      charCount: 1900,
      chunkCount: 0,
      qdrantCollection: null,
      embeddingModel: null,
      embeddingDimensions: null,
      indexedAt: null,
      failureReason: 'Embedding timeout',
      createdAt: '2026-12-01T09:20:00.000Z',
      updatedAt: '2026-12-01T09:30:00.000Z',
    },
  ];

  let failNextRetry = true;

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, send }) => {
      if (path === '/platform/knowledge-bases' && method === 'GET') {
        const matchesHealth = !query.healthStatus || kbState.healthStatus === query.healthStatus;
        const matchesSearch =
          !query.search || kbState.businessName.toLowerCase().includes(query.search.toLowerCase());
        const knowledgeBases = matchesHealth && matchesSearch ? [kbState] : [];
        return send({
          knowledgeBases,
          qdrantHealth: {
            aiServiceStatus: 'ready',
            collectionsCount: 1,
            collections: [
              {
                name: 'kb_v1_768',
                indexedVersionCount: 1,
                totalChunks: 14,
                embeddingModel: 'gemini-embedding-001',
                embeddingDimensions: 768,
                lastIndexedAt: '2026-12-01T09:00:00.000Z',
              },
            ],
            failedCleanupJobsTotal: 0,
            pendingCleanupJobsTotal: 0,
          },
          pagination: { total: knowledgeBases.length, limit: 50, offset: 0 },
        });
      }
      if (path === `/platform/knowledge-bases/${TENANT_A_ID}` && method === 'GET') {
        const filteredDocs = docsState.filter((doc) => {
          if (query.documentStatus && doc.status !== query.documentStatus) return false;
          if (query.visibility && doc.visibility !== query.visibility) return false;
          if (
            query.search &&
            !doc.title.toLowerCase().includes(query.search.toLowerCase()) &&
            !(doc.sourceFilename ?? '').toLowerCase().includes(query.search.toLowerCase())
          ) {
            return false;
          }
          return true;
        });
        return send({
          knowledgeBase: kbState,
          documents: filteredDocs,
          pagination: { total: filteredDocs.length, limit: 25, offset: 0 },
        });
      }
      if (
        path === `/platform/knowledge-bases/documents/${DOC_FAILED_ID}/versions/${VER_FAILED_ID}/retry` &&
        method === 'POST'
      ) {
        if (failNextRetry) {
          failNextRetry = false;
          return send({ error: { code: 'TRANSIENT_DB_ERROR', message: 'Queue busy' } }, 500);
        }
        docsState = docsState.map((doc) =>
          doc.id === DOC_FAILED_ID
            ? { ...doc, status: 'uploaded', latestVersionStatus: 'uploaded', failureReason: null }
            : doc,
        );
        kbState = {
          ...kbState,
          healthStatus: 'healthy',
          processingDocuments: 1,
          failedDocuments: 0,
          failedIngestionJobs: 0,
          pendingIngestionJobs: 1,
          recentFailures: [],
        };
        return send({
          businessId: TENANT_A_ID,
          documentId: DOC_FAILED_ID,
          versionId: VER_FAILED_ID,
          versionNumber: 1,
          documentStatus: 'uploaded',
          versionStatus: 'uploaded',
          auditLogId: AUDIT_1_ID,
        });
      }
      if (path === `/platform/knowledge-bases/${TENANT_A_ID}/invalidate-cache` && method === 'POST') {
        kbState = {
          ...kbState,
          knowledgeEpoch: kbState.knowledgeEpoch + 1,
          lastInvalidatedAt: '2026-12-01T10:30:00.000Z',
        };
        return send({
          businessId: TENANT_A_ID,
          knowledgeEpoch: kbState.knowledgeEpoch,
          lastInvalidatedAt: kbState.lastInvalidatedAt,
          auditLogId: AUDIT_2_ID,
        });
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Knowledge Bases' }).click();
  await page.getByRole('heading', { name: 'Knowledge Bases', level: 2 }).waitFor();
  await page.getByText('kb_v1_768').first().waitFor();
  await page.getByText('Alpha Dental').waitFor();

  // Inspect tenant KB
  await page.getByRole('button', { name: 'Inspect' }).click();
  await page.getByRole('heading', { name: 'Knowledge Base: Alpha Dental' }).waitFor();
  await page.getByText('Internal Pricing SOP').first().waitFor();

  // Retry failed document with error recovery
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (required)').fill('Provider outage resolved');
  await page.getByRole('button', { name: 'Confirm Retry' }).click();
  const modalAlert = await page.getByRole('dialog').getByRole('alert').textContent();
  assert.match(modalAlert ?? '', /Queue busy \(TRANSIENT_DB_ERROR\)/);

  await page.getByRole('button', { name: 'Confirm Retry' }).click();
  await page.getByText(/Queued ingestion retry for Internal Pricing SOP/).waitFor();

  // Invalidate cache from detail panel
  await page.getByRole('button', { name: 'Invalidate Cache' }).last().click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (required)').fill('Refresh retrieval epoch');
  await page.getByRole('button', { name: 'Confirm Cache Invalidation' }).click();
  await page.getByText(/Invalidated retrieval cache for Alpha Dental \(epoch 4\)/).waitFor();

  const postReqs = requests.filter((r) => r.method === 'POST');
  assert.equal(postReqs.length, 3);
  for (const req of postReqs) {
    assert.equal(req.csrf, TEST_ADMIN_SESSION.session.csrfToken);
  }
});

test('H. Widgets: directory filters, diagnostics, allowed origins, session stats, and disable/enable', async (t) => {
  const WIDGET_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
  const ASSISTANT_ID = 'bbbbbbbb-2222-4222-8222-222222222222';

  let widgetState = {
    id: WIDGET_ID,
    businessId: TENANT_A_ID,
    businessName: 'Alpha Dental',
    businessStatus: 'active',
    assistantId: ASSISTANT_ID,
    assistantDisplayName: 'Alpha Concierge',
    assistantPublished: true,
    assistantAllowsPublicScope: true,
    name: 'Main Booking Widget',
    template: 'professional-light',
    status: 'active',
    healthStatus: 'healthy',
    allowedOriginsCount: 2,
    activeSessionsCount: 4,
    totalSessionsCount: 18,
    totalConversationsCount: 15,
    totalTurnsCount: 62,
    lastSessionAt: '2026-12-01T10:15:00.000Z',
    createdAt: '2026-11-15T00:00:00.000Z',
    updatedAt: '2026-12-01T10:15:00.000Z',
    allowedOrigins: ['https://alphadental.example.com', 'https://book.alphadental.example.com'],
    sessionStats: {
      totalSessions: 18,
      activeSessions: 4,
      revokedSessions: 2,
      expiredSessions: 12,
      sessionsLastHour: 6,
      hourlySessionQuota: 300,
      lastSessionAt: '2026-12-01T10:15:00.000Z',
    },
    usageStats: {
      totalConversations: 15,
      totalTurns: 62,
    },
    originBreakdown: [
      {
        origin: 'https://alphadental.example.com',
        totalSessions: 12,
        activeSessions: 3,
        totalConversations: 10,
        lastSessionAt: '2026-12-01T10:15:00.000Z',
      },
      {
        origin: 'https://book.alphadental.example.com',
        totalSessions: 6,
        activeSessions: 1,
        totalConversations: 5,
        lastSessionAt: '2026-12-01T09:50:00.000Z',
      },
    ],
    diagnostics: {
      tenantActive: true,
      installationActive: true,
      assistantPublished: true,
      assistantAllowsPublicScope: true,
      hasAllowedOrigins: true,
      issues: [],
    },
  };

  let failNextDisable = true;

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        return send({
          tenants: [makeTenant(TENANT_A_ID, 'Alpha Dental', 'active')],
          pagination: { total: 1, limit: 100, offset: 0 },
        });
      }
      if (path === '/platform/widgets' && method === 'GET') {
        const matchesStatus = !query.status || widgetState.status === query.status;
        const matchesHealth = !query.healthStatus || widgetState.healthStatus === query.healthStatus;
        const matchesSearch =
          !query.search ||
          widgetState.name.toLowerCase().includes(query.search.toLowerCase()) ||
          widgetState.businessName.toLowerCase().includes(query.search.toLowerCase());
        const widgets = matchesStatus && matchesHealth && matchesSearch ? [widgetState] : [];
        return send({
          widgets,
          pagination: { total: widgets.length, limit: 50, offset: 0 },
        });
      }
      if (path === `/platform/widgets/${WIDGET_ID}` && method === 'GET') {
        return send({ widget: widgetState });
      }
      if (path === `/platform/widgets/${WIDGET_ID}/disable` && method === 'POST') {
        if (failNextDisable) {
          failNextDisable = false;
          return send({ error: { code: 'TRANSIENT_FAILURE', message: 'Temporary error' } }, 500);
        }
        widgetState = {
          ...widgetState,
          status: 'disabled',
          healthStatus: 'disabled',
          activeSessionsCount: 0,
          updatedAt: '2026-12-01T10:20:00.000Z',
          sessionStats: {
            ...widgetState.sessionStats,
            activeSessions: 0,
            revokedSessions: 6,
          },
          diagnostics: {
            ...widgetState.diagnostics,
            installationActive: false,
            issues: ['Widget installation is disabled.'],
          },
        };
        return send({
          widget: widgetState,
          revokedVisitorSessionCount: 4,
          auditLogId: AUDIT_1_ID,
        });
      }
      if (path === `/platform/widgets/${WIDGET_ID}/enable` && method === 'POST') {
        widgetState = {
          ...widgetState,
          status: 'active',
          healthStatus: 'healthy',
          updatedAt: '2026-12-01T10:25:00.000Z',
          diagnostics: {
            ...widgetState.diagnostics,
            installationActive: true,
            issues: [],
          },
        };
        return send({
          widget: widgetState,
          revokedVisitorSessionCount: 0,
          auditLogId: AUDIT_2_ID,
        });
      }
      if (path === '/platform/audit-logs' && method === 'GET') {
        return send({ auditLogs: [], pagination: { total: 0, limit: 10, offset: 0 } });
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Widgets' }).click();
  await page.getByRole('heading', { name: 'Widgets', level: 2 }).waitFor();
  await page.getByText('Main Booking Widget').waitFor();

  // Inspect widget details
  await page.getByRole('button', { name: 'Inspect' }).click();
  await page.getByRole('heading', { name: 'Widget Details: Main Booking Widget' }).waitFor();
  await page.getByText('https://alphadental.example.com').waitFor();
  await page.getByText('6 / 300').waitFor();

  // Disable widget with error recovery
  await page.getByRole('button', { name: 'Disable Widget' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Audit Reason (required)').fill('Investigating origin spike');
  await page.getByRole('button', { name: 'Confirm Disable' }).click();
  const modalAlert = await page.getByRole('dialog').getByRole('alert').textContent();
  assert.match(modalAlert ?? '', /Temporary error \(TRANSIENT_FAILURE\)/);

  await page.getByRole('button', { name: 'Confirm Disable' }).click();
  await page
    .getByText(/Disabled widget "Main Booking Widget" and revoked 4 active visitor session\(s\)/)
    .waitFor();

  // Re-enable widget
  await page.getByRole('button', { name: 'Enable Widget' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Confirm Enable' }).click();
  await page.getByText(/Enabled widget "Main Booking Widget"/).waitFor();

  const postReqs = requests.filter((r) => r.method === 'POST');
  assert.equal(postReqs.length, 3);
  for (const req of postReqs) {
    assert.equal(req.csrf, TEST_ADMIN_SESSION.session.csrfToken);
  }
});

test('I. AI Usage & Costs: overview metrics, cost-unavailable state, filters, pagination, tenant detail, and error retry', async (t) => {
  let failOverviewOnce = false;

  const tenantAlpha = {
    businessId: TENANT_A_ID,
    businessName: 'Alpha Dental',
    businessStatus: 'active',
    totalResponses: 42,
    completedResponses: 40,
    abstainedResponses: 2,
    toolFailures: 1,
    inputTokens: 12000,
    outputTokens: 4500,
    totalTokens: 16500,
    responsesWithUsage: 42,
    responsesWithoutUsage: 0,
    latencyAvgMs: 790,
    estimatedCostUsd: null,
  };

  const tenantBeta = {
    businessId: TENANT_B_ID,
    businessName: 'Beta Wellness',
    businessStatus: 'suspended',
    totalResponses: 8,
    completedResponses: 7,
    abstainedResponses: 1,
    toolFailures: 0,
    inputTokens: 2000,
    outputTokens: 800,
    totalTokens: 2800,
    responsesWithUsage: 8,
    responsesWithoutUsage: 0,
    latencyAvgMs: 650,
    estimatedCostUsd: null,
  };

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        return send({
          tenants: [
            makeTenant(TENANT_A_ID, 'Alpha Dental', 'active'),
            makeTenant(TENANT_B_ID, 'Beta Wellness', 'suspended'),
          ],
          pagination: { total: 2, limit: 100, offset: 0 },
        });
      }
      if (path === '/platform/ai-usage/overview' && method === 'GET') {
        if (failOverviewOnce) {
          failOverviewOnce = false;
          return send({ error: { code: 'TRANSIENT_FAILURE', message: 'Query timeout' } }, 500);
        }
        const filteredAlphaOnly = query.businessId === TENANT_A_ID;
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z', timezone: 'UTC' },
          filters: {
            businessId: query.businessId ?? null,
            provider: query.provider ?? null,
            model: query.model ?? null,
          },
          metrics: {
            totalResponses: filteredAlphaOnly ? 42 : 50,
            completedResponses: filteredAlphaOnly ? 40 : 47,
            abstainedResponses: filteredAlphaOnly ? 2 : 3,
            groundedResponses: filteredAlphaOnly ? 38 : 45,
            exactCacheHits: 5,
            semanticCacheHits: 2,
            toolFailures: filteredAlphaOnly ? 1 : 1,
            failedRequestsAvailable: false,
            failedRequestsUnavailableReason:
              'Failed AI requests (timeouts/5xx) are not persisted to conversation_messages; only completed, abstained, and tool-execution failures are recorded.',
            tokens: {
              input: filteredAlphaOnly ? 12000 : 14000,
              output: filteredAlphaOnly ? 4500 : 5300,
              total: filteredAlphaOnly ? 16500 : 19300,
              responsesWithUsage: filteredAlphaOnly ? 42 : 50,
              responsesWithoutUsage: 0,
            },
            latencyMs: { sampleSize: 43, avg: 760, p50: 710, p95: 1320, max: 1850 },
            cost: {
              costAvailable: false,
              estimatedCostUsd: null,
              currency: null,
              pricingSource: null,
              reason: 'No verified model pricing source is configured; token totals are reported instead.',
            },
          },
        });
      }
      if (path === '/platform/ai-usage/trends' && method === 'GET') {
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z', timezone: 'UTC' },
          filters: { businessId: null, provider: null, model: null },
          costAvailable: false,
          costUnavailableReason: 'No verified model pricing source is configured.',
          points: [
            {
              date: '2026-12-01',
              totalResponses: 50,
              completedResponses: 47,
              abstainedResponses: 3,
              toolFailures: 1,
              inputTokens: 14000,
              outputTokens: 5300,
              totalTokens: 19300,
              responsesWithUsage: 50,
              latencyAvgMs: 760,
              estimatedCostUsd: null,
            },
          ],
        });
      }
      if (path === '/platform/ai-usage/tenants' && method === 'GET') {
        const list = query.businessId === TENANT_A_ID ? [tenantAlpha] : [tenantAlpha, tenantBeta];
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z', timezone: 'UTC' },
          costAvailable: false,
          costUnavailableReason: 'No verified model pricing source is configured.',
          tenants: list,
          pagination: { total: list.length, limit: 25, offset: 0 },
        });
      }
      if (path === `/platform/ai-usage/tenants/${TENANT_A_ID}` && method === 'GET') {
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z', timezone: 'UTC' },
          costAvailable: false,
          costUnavailableReason: 'No verified model pricing source is configured.',
          tenant: {
            ...tenantAlpha,
            byProvider: [
              {
                provider: 'gemini',
                totalResponses: 42,
                completedResponses: 40,
                abstainedResponses: 2,
                toolFailures: 1,
                inputTokens: 12000,
                outputTokens: 4500,
                totalTokens: 16500,
                responsesWithUsage: 42,
                responsesWithoutUsage: 0,
                latencyAvgMs: 790,
                estimatedCostUsd: null,
              },
            ],
            byModel: [
              {
                provider: 'gemini',
                model: 'gemini-2.5-flash-lite',
                totalResponses: 42,
                completedResponses: 40,
                abstainedResponses: 2,
                toolFailures: 1,
                inputTokens: 12000,
                outputTokens: 4500,
                totalTokens: 16500,
                responsesWithUsage: 42,
                responsesWithoutUsage: 0,
                latencyAvgMs: 790,
                estimatedCostUsd: null,
              },
            ],
          },
        });
      }
      if (path === '/platform/ai-usage/providers' && method === 'GET') {
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z', timezone: 'UTC' },
          costAvailable: false,
          costUnavailableReason: 'No verified model pricing source is configured.',
          providers: [
            {
              provider: 'gemini',
              totalResponses: 50,
              completedResponses: 47,
              abstainedResponses: 3,
              toolFailures: 1,
              inputTokens: 14000,
              outputTokens: 5300,
              totalTokens: 19300,
              responsesWithUsage: 50,
              responsesWithoutUsage: 0,
              latencyAvgMs: 760,
              estimatedCostUsd: null,
            },
          ],
        });
      }
      if (path === '/platform/ai-usage/models' && method === 'GET') {
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z', timezone: 'UTC' },
          costAvailable: false,
          costUnavailableReason: 'No verified model pricing source is configured.',
          models: [
            {
              provider: 'gemini',
              model: 'gemini-2.5-flash-lite',
              totalResponses: 50,
              completedResponses: 47,
              abstainedResponses: 3,
              toolFailures: 1,
              inputTokens: 14000,
              outputTokens: 5300,
              totalTokens: 19300,
              responsesWithUsage: 50,
              responsesWithoutUsage: 0,
              latencyAvgMs: 760,
              estimatedCostUsd: null,
            },
          ],
          pagination: { total: 1, limit: 25, offset: 0 },
        });
      }
      if (path === '/platform/ai-usage/channels' && method === 'GET') {
        return send({
          range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z' },
          channels: {
            byChannel: {
              widget: { requests: 30, inputTokens: 9000, outputTokens: 3200, totalTokens: 12200, cost: { configured: false, usd: null } },
              mobile: { requests: 15, inputTokens: 4000, outputTokens: 1600, totalTokens: 5600, cost: { configured: false, usd: null } },
              playground: { requests: 5, inputTokens: 1000, outputTokens: 500, totalTokens: 1500, cost: { configured: false, usd: null } },
            },
            total: { requests: 50, inputTokens: 14000, outputTokens: 5300, totalTokens: 19300, cost: { configured: false, usd: null } },
            refundedRequests: 1,
          },
          tenants: [
            {
              businessId: TENANT_A_ID,
              businessName: 'Alpha Dental',
              usage: {
                total: { requests: 42, inputTokens: 12000, outputTokens: 4500, totalTokens: 16500, cost: { configured: false, usd: null } },
                byChannel: {
                  widget: { requests: 28, inputTokens: 8000, outputTokens: 3000, totalTokens: 11000, cost: { configured: false, usd: null } },
                  mobile: { requests: 14, inputTokens: 4000, outputTokens: 1500, totalTokens: 5500, cost: { configured: false, usd: null } },
                },
              },
            },
          ],
        });
      }
      return undefined;
    },
  });

  failOverviewOnce = true;
  await page.getByRole('button', { name: 'AI Usage & Costs', exact: true }).click();
  await page.getByRole('heading', { name: 'AI Usage & Costs', level: 2 }).waitFor();

  // Initial load error -> Retry
  const errorAlert = await page.getByRole('alert').textContent();
  assert.match(errorAlert ?? '', /Query timeout \(TRANSIENT_FAILURE\)/);
  await page.getByRole('button', { name: 'Retry' }).click();

  // Overview metrics, channel breakdown & cost-unavailable banner appear
  await page.getByText(/Estimated Cost: Unavailable\./).waitFor();
  await page.getByRole('heading', { name: 'AI usage by channel' }).waitFor();
  await page.getByText('Website widget').waitFor();
  await page.getByText('Mobile app').waitFor();
  await page.getByText('19,300').first().waitFor();
  await page.getByText('gemini-2.5-flash-lite').first().waitFor();

  // Filter by tenant + provider
  await page.getByLabel('Filter by tenant').selectOption(TENANT_A_ID);
  await page.getByLabel('Filter by provider').selectOption('gemini');
  await page.getByRole('button', { name: 'Apply Filters' }).click();
  await page.getByText('16,500').first().waitFor();

  // Inspect tenant detail panel
  await page.getByRole('button', { name: 'Inspect' }).first().click();
  await page.getByRole('heading', { name: 'Tenant AI Usage: Alpha Dental' }).waitFor();
  await page
    .getByRole('region', { name: 'Tenant AI usage details' })
    .getByRole('heading', { name: 'Provider Breakdown' })
    .waitFor();

  const overviewReqs = requests.filter((r) => r.path === '/platform/ai-usage/overview');
  assert.ok(overviewReqs.length >= 2);

  // Export CSV triggers download
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  assert.match(download.suggestedFilename(), /^onussync-ai-usage-.*\.csv$/);
});

test('J. Billing & Subscriptions: overview, gateway-not-configured banner, plan CRUD, subscription assignment/actions, payments & invoices', async (t) => {
  const PLAN_ID = 'cccccccc-1111-4111-8111-111111111111';
  const SUB_ID = 'dddddddd-2222-4222-8222-222222222222';

  let plans = [
    {
      id: PLAN_ID,
      name: 'Starter',
      description: 'Base tier',
      monthlyPriceCents: 2900,
      yearlyPriceCents: 29000,
      currency: 'USD',
      defaultBillingInterval: 'monthly',
      aiRequestLimit: 5000,
      aiTokenLimit: null,
      widgetLimit: 2,
      staffLimit: 5,
      kbStorageLimitBytes: null,
      featureEntitlements: {},
      isActive: true,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];

  let subscriptions = [];

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, method, body, send }) => {
      if (path === '/platform/tenants' && method === 'GET') {
        return send({
          tenants: [makeTenant(TENANT_A_ID, 'Alpha Dental', 'active')],
          pagination: { total: 1, limit: 100, offset: 0 },
        });
      }
      if (path === '/platform/billing/overview' && method === 'GET') {
        return send({
          gatewayConfigured: false,
          gatewayStatusReason: 'No payment gateway is integrated.',
          revenueAvailable: false,
          mrrCents: null,
          arrCents: null,
          revenueUnavailableReason: 'MRR and ARR are unavailable.',
          plans: { total: plans.length, active: plans.filter((p) => p.isActive).length },
          subscriptions: {
            total: subscriptions.length,
            subscribedTenants: subscriptions.length,
            trialing: subscriptions.filter((s) => s.status === 'trialing').length,
            active: subscriptions.filter((s) => s.status === 'active').length,
            pastDue: 0,
            cancelled: subscriptions.filter((s) => s.status === 'cancelled').length,
            expired: 0,
            suspended: 0,
          },
          payments: { total: 0, succeeded: 0, failed: 0, pending: 0, refunded: 0 },
          invoices: { total: 0, open: 0, paid: 0, void: 0, uncollectible: 0 },
        });
      }
      if (path === '/platform/billing/plans' && method === 'GET') {
        return send({ plans, pagination: { total: plans.length, limit: 100, offset: 0 } });
      }
      if (path === '/platform/billing/plans' && method === 'POST') {
        const created = {
          id: 'eeeeeeee-3333-4333-8333-333333333333',
          ...body,
          featureEntitlements: {},
          isActive: true,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        };
        plans = [...plans, created];
        return send({ plan: created, auditLogId: AUDIT_1_ID }, 201);
      }
      if (path === '/platform/billing/subscriptions' && method === 'GET') {
        return send({
          gatewayConfigured: false,
          subscriptions,
          pagination: { total: subscriptions.length, limit: 25, offset: 0 },
        });
      }
      if (path === '/platform/billing/subscriptions' && method === 'POST') {
        const sub = {
          id: SUB_ID,
          businessId: body.businessId,
          businessName: 'Alpha Dental',
          businessStatus: 'active',
          planId: body.planId,
          planName: 'Starter',
          planIsActive: true,
          status: body.trialDays > 0 ? 'trialing' : 'active',
          billingInterval: body.billingInterval,
          unitPriceCents: 2900,
          currency: 'USD',
          managementMode: 'manual',
          startedAt: '2026-12-01T10:00:00.000Z',
          currentPeriodStart: '2026-12-01T10:00:00.000Z',
          currentPeriodEnd: '2026-12-31T10:00:00.000Z',
          renewalAt: '2026-12-31T10:00:00.000Z',
          trialEndsAt: null,
          cancelledAt: null,
          gracePeriodEndsAt: null,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        };
        subscriptions = [sub];
        return send({ subscription: sub, auditLogId: AUDIT_2_ID }, 201);
      }
      if (path === `/platform/billing/subscriptions/${SUB_ID}/cancel` && method === 'POST') {
        subscriptions = subscriptions.map((s) =>
          s.id === SUB_ID ? { ...s, status: 'cancelled' } : s,
        );
        return send({ subscription: subscriptions[0], auditLogId: AUDIT_1_ID });
      }
      if (path === '/platform/billing/payments' && method === 'GET') {
        return send({
          gatewayConfigured: false,
          gatewayStatusReason: 'No payment gateway integrated.',
          payments: [],
          pagination: { total: 0, limit: 25, offset: 0 },
        });
      }
      if (path === '/platform/billing/invoices' && method === 'GET') {
        return send({
          gatewayConfigured: false,
          invoiceGenerationStatus: 'pending_gateway',
          invoices: [],
          pagination: { total: 0, limit: 25, offset: 0 },
        });
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Billing & Subscriptions' }).click();
  await page.getByRole('heading', { name: 'Billing & Subscriptions', level: 2 }).waitFor();
  await page.getByText(/Payment Gateway Not Configured:/).waitFor();

  // Create a plan
  await page.getByRole('tab', { name: 'Subscription Plans' }).click();
  await page.getByRole('button', { name: 'Create Plan' }).click();
  await page.getByLabel('Plan Name').fill('Growth');
  await page.getByLabel('Audit Reason (required)').fill('Add Growth tier');
  await page.getByRole('dialog').getByRole('button', { name: 'Create Plan' }).click();
  await page.getByText(/Created plan "Growth"/).waitFor();

  // Assign subscription & cancel it
  await page.getByRole('tab', { name: 'Tenant Subscriptions' }).click();
  await page.getByRole('button', { name: 'Assign Subscription' }).click();
  await page.getByLabel('Audit Reason (required)').fill('Manual onboarding');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(/Assigned Starter to Alpha Dental/).waitFor();

  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('Audit Reason (required)').fill('Closing pilot');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(/Cancelled subscription for Alpha Dental/).waitFor();

  // Check Payment History and Invoices empty states
  await page.getByRole('tab', { name: 'Payment History' }).click();
  await page.getByText(/No payment records exist yet/).waitFor();

  await page.getByRole('tab', { name: 'Invoices' }).click();
  await page.getByText(/Automated invoice generation is pending payment gateway integration/).waitFor();

  const postReqs = requests.filter((r) => r.method === 'POST');
  assert.equal(postReqs.length, 3);
  for (const req of postReqs) {
    assert.equal(req.csrf, TEST_ADMIN_SESSION.session.csrfToken);
  }
});

test('K. Infrastructure: renders service health cards, metrics, unavailable history, inspect detail, and manual refresh', async (t) => {
  const checkedAt = '2026-12-01T12:00:00.000Z';
  const services = [
    {
      name: 'backend',
      displayName: 'Node.js Backend',
      category: 'core',
      status: 'healthy',
      configured: true,
      liveCheckSupported: true,
      responseTimeMs: 0,
      checkedAt,
      message: 'API process is running and responsive.',
      details: { uptimeSeconds: 3600, nodeVersion: 'v22.0.0' },
    },
    {
      name: 'postgres',
      displayName: 'PostgreSQL Database',
      category: 'core',
      status: 'healthy',
      configured: true,
      liveCheckSupported: true,
      responseTimeMs: 4.2,
      checkedAt,
      message: 'Database connection pool responded to readiness query.',
      details: { poolMax: 10, poolTotal: 2, poolIdle: 1, poolActive: 1, poolWaiting: 0 },
    },
    {
      name: 'redis',
      displayName: 'Redis Cache',
      category: 'core',
      status: 'not_configured',
      configured: false,
      liveCheckSupported: false,
      responseTimeMs: null,
      checkedAt,
      message: 'Redis is not enabled in this environment.',
      details: { enabled: false },
    },
    {
      name: 'ai_backend',
      displayName: 'Python AI Backend',
      category: 'ai',
      status: 'degraded',
      configured: true,
      liveCheckSupported: true,
      responseTimeMs: 120.5,
      checkedAt,
      message: 'AI backend returned non-ok status.',
      details: { reportedStatus: 'degraded' },
    },
    {
      name: 'gemini',
      displayName: 'Google Gemini Provider',
      category: 'ai',
      status: 'unknown',
      configured: true,
      liveCheckSupported: false,
      responseTimeMs: null,
      checkedAt,
      message: 'Live Gemini probe is not supported from Node backend (managed by AI backend).',
      details: { recent24hAssistantMessages: 12 },
    },
    {
      name: 'qdrant',
      displayName: 'Qdrant Vector Database',
      category: 'ai',
      status: 'unknown',
      configured: true,
      liveCheckSupported: false,
      responseTimeMs: null,
      checkedAt,
      message: 'Live Qdrant probe is not directly exposed to Node backend; showing recorded indexing metadata.',
      details: { trackedCollections: 3, pendingCleanupJobs: 0, failedCleanupJobs: 0 },
    },
    {
      name: 'widget_hosting',
      displayName: 'Widget Script Hosting',
      category: 'frontend',
      status: 'not_configured',
      configured: false,
      liveCheckSupported: false,
      responseTimeMs: null,
      checkedAt,
      message: 'No dedicated widget hosting URL is configured for backend probing.',
      details: { activeInstallations: 4 },
    },
    {
      name: 'super_admin',
      displayName: 'Super Admin Frontend',
      category: 'frontend',
      status: 'not_configured',
      configured: false,
      liveCheckSupported: false,
      responseTimeMs: null,
      checkedAt,
      message: 'Deployed separately on Vercel; no backend probe URL is configured.',
      details: { hostingPlatform: 'vercel' },
    },
  ];

  const overviewPayload = (cached) => ({
    overallStatus: 'degraded',
    checkedAt,
    cached,
    cacheTtlMs: 10000,
    summary: { healthy: 2, degraded: 1, unhealthy: 0, unknown: 2, notConfigured: 3 },
    services,
    unavailableMetrics: ['Historical monitoring snapshots (no monitoring history table)'],
  });

  const metricsPayload = (cached) => ({
    checkedAt,
    cached,
    process: {
      uptimeSeconds: 3665,
      nodeVersion: 'v22.0.0',
      memoryRssBytes: 84 * 1024 * 1024,
      memoryHeapUsedBytes: 42 * 1024 * 1024,
      memoryHeapTotalBytes: 64 * 1024 * 1024,
      cpuUserMicros: 120000,
      cpuSystemMicros: 30000,
      eventLoopDelayMs: { mean: 1.25, p95: 3.5, max: 8.1 },
    },
    database: {
      status: 'healthy',
      responseTimeMs: 4.2,
      pool: { max: 10, totalCount: 2, idleCount: 1, activeCount: 1, waitingCount: 0 },
    },
    cache: { enabled: false, status: 'not_configured', responseTimeMs: null },
    unavailableMetrics: ['Historical monitoring snapshots (no monitoring history table)'],
  });

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, query, method, send }) => {
      if (path === '/platform/infrastructure/overview' && method === 'GET') {
        return send(overviewPayload(query.refresh !== 'true'));
      }
      if (path === '/platform/infrastructure/metrics' && method === 'GET') {
        return send(metricsPayload(query.refresh !== 'true'));
      }
      if (path === '/platform/infrastructure/history' && method === 'GET') {
        return send({
          available: false,
          reason: 'Historical monitoring data is not available yet.',
          snapshots: [],
        });
      }
      if (path === '/platform/infrastructure/services/postgres' && method === 'GET') {
        return send(services[1]);
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Infrastructure' }).click();
  await page.getByRole('heading', { name: 'System Health Overview', level: 2 }).waitFor();
  await page.getByText('PostgreSQL Database').waitFor();
  await page.getByText('Google Gemini Provider').waitFor();
  await page.getByText('Historical monitoring data is not available yet.').waitFor();

  // Inspect PostgreSQL service detail panel
  const pgCard = page.locator('.sa-card', { hasText: 'PostgreSQL Database' }).first();
  await pgCard.getByRole('button', { name: 'Inspect' }).click();
  await page.getByRole('region', { name: 'Service details for PostgreSQL Database' }).waitFor();
  await page.getByText('poolMax').waitFor();

  // Trigger manual refresh
  await page.getByRole('button', { name: 'Refresh now' }).click();
  const refreshReqs = requests.filter(
    (r) => r.path === '/platform/infrastructure/overview' && r.query.refresh === 'true',
  );
  assert.equal(refreshReqs.length >= 1, true);
});

test('L. Mobile & Web Apps: Mobile Apps and Web Apps tabs, search, status filter, and error recovery', async (t) => {
  let failAppsOnce = true;

  const mobileApps = [
    {
      id: 'mob-1',
      businessId: TENANT_A_ID,
      businessName: 'Alpha Dental',
      publicAppId: 'mob_alpha_001',
      name: 'Alpha Patient App',
      androidPackageName: 'com.alphadental.patient',
      status: 'active',
      config: { ui: { headerTitle: 'Dental Support', mode: 'prebuilt', theme: 'light', language: 'en', showHandoff: true } },
      createdAt: '2026-11-15T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'mob-2',
      businessId: TENANT_B_ID,
      businessName: 'Beta Wellness',
      publicAppId: 'mob_beta_002',
      name: 'Beta Clinic Mobile',
      androidPackageName: 'com.betawellness.app',
      status: 'disabled',
      config: { ui: { headerTitle: 'Wellness Help', mode: 'headless', theme: 'dark', language: 'es', showHandoff: false } },
      createdAt: '2026-11-16T10:00:00.000Z',
      updatedAt: '2026-12-01T11:00:00.000Z',
    },
  ];

  const webApps = [
    {
      id: 'web-1',
      businessId: TENANT_A_ID,
      businessName: 'Alpha Dental',
      assistantId: 'asst-1',
      assistantName: 'Alpha Receptionist',
      publicAppId: 'web_alpha_001',
      name: 'Alpha Web Portal',
      allowedOrigins: ['https://alphadental.example.com'],
      status: 'active',
      config: { ui: { headerTitle: 'Ask Alpha', mode: 'prebuilt', theme: 'light' } },
      createdAt: '2026-11-17T10:00:00.000Z',
      updatedAt: '2026-12-01T12:00:00.000Z',
    },
    {
      id: 'web-2',
      businessId: TENANT_B_ID,
      businessName: 'Beta Wellness',
      assistantId: 'asst-2',
      assistantName: 'Beta Concierge',
      publicAppId: 'web_beta_002',
      name: 'Beta Booking SDK',
      allowedOrigins: [],
      status: 'disabled',
      config: { ui: { headerTitle: 'Beta Chat', mode: 'headless', theme: 'dark' } },
      createdAt: '2026-11-18T10:00:00.000Z',
      updatedAt: '2026-12-01T13:00:00.000Z',
    },
  ];

  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, method, send }) => {
      if (path === '/platform/mobile-apps' && method === 'GET') {
        if (failAppsOnce) {
          failAppsOnce = false;
          return send({ error: { code: 'APPS_LOAD_FAILED', message: 'Apps query failed.' } }, 500);
        }
        return send({ mobileApps });
      }
      if (path === '/platform/web-apps' && method === 'GET') {
        return send({ webApps });
      }
      return undefined;
    },
  });

  await page.getByRole('button', { name: 'Mobile & Web Apps' }).click();
  await page.getByRole('heading', { name: 'Mobile & Web Apps', level: 2 }).waitFor();

  // Initial error state -> Refresh recovers
  const alertText = await page.getByRole('alert').textContent();
  assert.match(alertText ?? '', /Apps query failed\. \(APPS_LOAD_FAILED\)/);
  await page.getByRole('button', { name: 'Refresh' }).click();

  // Mobile Apps tab (default)
  await page.getByRole('tab', { name: 'Mobile Apps (2)' }).waitFor();
  await page.getByRole('tab', { name: 'Web Apps (2)' }).waitFor();
  await page.getByText('Alpha Patient App').waitFor();
  await page.getByText('com.alphadental.patient').waitFor();
  await page.getByText('Beta Clinic Mobile').waitFor();

  // Filter by status on Mobile Apps tab
  await page.getByLabel('Filter by app status').selectOption('active');
  await page.getByRole('tab', { name: 'Mobile Apps (1)' }).waitFor();
  assert.equal(await page.getByText('Beta Clinic Mobile').count(), 0);

  // Switch to Web Apps tab (status filter persists across tabs)
  await page.getByRole('tab', { name: 'Web Apps (1)' }).click();
  await page.getByText('Alpha Web Portal').waitFor();
  await page.getByText('https://alphadental.example.com').waitFor();
  await page.getByText('Alpha Receptionist').waitFor();
  assert.equal(await page.getByText('Beta Booking SDK').count(), 0);

  // Reset filters and search by origin/name
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('tab', { name: 'Web Apps (2)' }).waitFor();
  await page.getByText('Beta Booking SDK').waitFor();
  await page.getByLabel('Search apps').fill('alphadental.example.com');
  await page.getByRole('tab', { name: 'Web Apps (1)' }).waitFor();
  assert.equal(await page.getByText('Beta Booking SDK').count(), 0);

  assert.ok(requests.some((r) => r.path === '/platform/mobile-apps'));
  assert.ok(requests.some((r) => r.path === '/platform/web-apps'));
});

test('Q. Platform Settings: categories, validation, audited save/reset, history, and phone layout', async (t) => {
  const categoryIds = [
    'general', 'branding', 'registration', 'tenant-defaults', 'ai-providers',
    'widget', 'email-notifications', 'security', 'api-integrations', 'billing',
  ];
  const labels = ['General', 'Branding', 'Registration', 'Tenant Defaults', 'AI Providers', 'Widget', 'Email & Notifications', 'Security', 'API & Integrations', 'Billing'];
  const categories = categoryIds.map((id, index) => ({
    id,
    label: labels[index],
    description: `${labels[index]} settings description.`,
    settings: id === 'general' ? [
      { key: 'supportEmail', label: 'Support email', description: 'Platform support contact.', value: 'onussync@gmail.com', valueType: 'string', editable: true, readOnlyReason: null, isConfigured: true, updatedAt: null, updatedBy: null },
      { key: 'maintenanceMode', label: 'Maintenance mode', description: 'Temporarily restrict tenant API.', value: false, valueType: 'boolean', editable: true, readOnlyReason: null, isConfigured: true, updatedAt: null, updatedBy: null },
      { key: 'defaultTimezone', label: 'Default timezone', description: 'Tenant timezone default.', value: 'UTC', valueType: 'string', editable: false, readOnlyReason: 'No runtime default consumer exists.', isConfigured: true, updatedAt: null, updatedBy: null },
    ] : [{ key: `${id}Status`, label: `${labels[index]} status`, description: 'Status from implemented services.', value: 'Read only', valueType: 'string', editable: false, readOnlyReason: 'Managed outside this runtime settings store.', isConfigured: true, updatedAt: null, updatedBy: null }],
  }));
  const histories = Object.fromEntries(categoryIds.map((id) => [id, []]));
  const { page, requests } = await createSuperAdminFixture(t, {
    authenticated: true,
    api: ({ path, method, body, send }) => {
      if (path === '/platform/settings' && method === 'GET') {
        return send({ categories, overview: { totalCategories: 10, configuredSettings: 18, environmentManagedSettings: 4, readOnlySettings: 14, requiringAttention: 1, lastUpdatedAt: null } });
      }
      const categoryMatch = path.match(/^\/platform\/settings\/([^/]+)(?:\/(history|reset))?$/);
      if (!categoryMatch) return undefined;
      const [, categoryId, action] = categoryMatch;
      const category = categories.find((entry) => entry.id === categoryId);
      if (!category) return send({ error: { code: 'NOT_FOUND', message: 'Missing category' } }, 404);
      if (action === 'history' && method === 'GET') return send({ category: categoryId, history: histories[categoryId] });
      if (action === 'reset' && method === 'POST') {
        assert.equal(body.confirmation, 'RESET');
        for (const setting of category.settings) if (setting.editable) setting.value = setting.key === 'supportEmail' ? 'onussync@gmail.com' : false;
        return send({ category, changes: [{ key: 'supportEmail' }] });
      }
      if (!action && method === 'GET') return send({ category });
      if (!action && method === 'PATCH') {
        for (const [key, value] of Object.entries(body.settings)) {
          const setting = category.settings.find((item) => item.key === key);
          setting.value = value;
          histories[categoryId].unshift({ id: `history-${histories[categoryId].length + 1}`, settingKey: key, previousValue: 'onussync@gmail.com', newValue: value, changedBy: { displayName: 'Platform Operator', email: 'platform-admin@onussync.test', userId: 'admin-user-1' }, requestId: 'req-settings-1', reason: body.reason, createdAt: '2026-12-01T09:30:00.000Z' });
        }
        return send({ category, changes: Object.keys(body.settings).map((key) => ({ key })) });
      }
      return undefined;
    },
  });
  page.on('dialog', (dialog) => dialog.accept());

  await page.getByRole('button', { name: 'Platform Settings' }).click();
  await page.getByRole('heading', { name: 'General', level: 2 }).waitFor();
  await page.getByText('Read only').waitFor();

  const email = page.getByLabel('Support email');
  await email.fill('not-an-email');
  await page.getByLabel('Change reason (required for audit)').fill('Update support contact');
  assert.equal(await page.getByRole('button', { name: 'Save changes' }).isDisabled(), true);
  assert.equal(requests.filter((request) => request.path === '/platform/settings/general' && request.method === 'PATCH').length, 0);

  await email.fill('help@onussync.test');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('status').filter({ hasText: 'Saved 1 setting change' }).waitFor();
  await page.getByText('help@onussync.test').waitFor();
  await page.getByText('Update support contact').waitFor();

  await page.getByLabel('Change reason (required for audit)').fill('Restore platform default');
  await page.getByRole('button', { name: 'Reset category' }).click();
  await page.getByText('Restored 1 setting(s) to defaults.').waitFor();
  assert.equal(requests.find((request) => request.path === '/platform/settings/general/reset')?.csrf, TEST_ADMIN_SESSION.session.csrfToken);

  for (let index = 0; index < categoryIds.length; index += 1) {
    await page.getByRole('button', { name: labels[index], exact: true }).click();
    await page.getByRole('heading', { name: labels[index], level: 2 }).waitFor();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const width = await page.locator('html').evaluate((element) => element.scrollWidth);
  assert.equal(width <= 390, true, `Expected no horizontal overflow at 390px, got ${width}px`);
  assert.equal(requests.some((request) => request.path === '/platform/settings/billing/history'), true);
});

test('Layout width: main content uses full available width on desktop and stays overflow-free across breakpoints', async (t) => {
  const { page } = await createSuperAdminFixture(t, { authenticated: true });

  await page.getByRole('heading', { name: 'Platform Overview', level: 2 }).waitFor();

  const measureLayout = () =>
    page.locator('html').evaluate((root) => {
      const doc = root.ownerDocument;
      const win = doc.defaultView;
      const sidebar = doc.querySelector('.platform-shell__sidebar');
      const main = doc.querySelector('.platform-shell__main');
      const content = main?.firstElementChild;
      return {
        innerWidth: win?.innerWidth ?? 0,
        scrollWidth: root.scrollWidth,
        sidebarWidth: sidebar ? Math.round(sidebar.getBoundingClientRect().width) : 0,
        mainWidth: main ? Math.round(main.getBoundingClientRect().width) : 0,
        contentWidth: content ? Math.round(content.getBoundingClientRect().width) : 0,
      };
    });

  // 1440px desktop: sidebar 260px, main uses remaining 1180px
  await page.setViewportSize({ width: 1440, height: 900 });
  const desktop1440 = await measureLayout();
  assert.equal(desktop1440.sidebarWidth, 260);
  assert.equal(desktop1440.mainWidth, 1180);
  assert.equal(desktop1440.contentWidth, 1132);
  assert.ok(desktop1440.scrollWidth <= desktop1440.innerWidth, `1440px overflow: ${desktop1440.scrollWidth} > ${desktop1440.innerWidth}`);

  // 1920px desktop: sidebar 260px, main uses remaining 1660px (no 1200px cap)
  await page.setViewportSize({ width: 1920, height: 1080 });
  const desktop1920 = await measureLayout();
  assert.equal(desktop1920.sidebarWidth, 260);
  assert.equal(desktop1920.mainWidth, 1660);
  assert.equal(desktop1920.contentWidth, 1612);
  assert.ok(desktop1920.scrollWidth <= desktop1920.innerWidth, `1920px overflow: ${desktop1920.scrollWidth} > ${desktop1920.innerWidth}`);

  // 768px tablet: drawer sidebar, main uses full 768px
  await page.setViewportSize({ width: 768, height: 1024 });
  const tablet768 = await measureLayout();
  assert.equal(tablet768.mainWidth, 768);
  assert.ok(tablet768.scrollWidth <= tablet768.innerWidth, `768px overflow: ${tablet768.scrollWidth} > ${tablet768.innerWidth}`);

  // 375px mobile: drawer sidebar, main uses full 375px with zero horizontal overflow
  await page.setViewportSize({ width: 375, height: 812 });
  const mobile375 = await measureLayout();
  assert.equal(mobile375.mainWidth, 375);
  assert.ok(mobile375.scrollWidth <= mobile375.innerWidth, `375px overflow: ${mobile375.scrollWidth} > ${mobile375.innerWidth}`);

  // Verify AI Usage view at 375px also has zero horizontal overflow
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('button', { name: 'AI Usage & Costs' }).click();
  await page.getByRole('heading', { name: 'AI Usage & Costs', level: 2 }).waitFor();
  const mobileAiUsage = await measureLayout();
  assert.ok(
    mobileAiUsage.scrollWidth <= mobileAiUsage.innerWidth,
    `375px AI Usage overflow: ${mobileAiUsage.scrollWidth} > ${mobileAiUsage.innerWidth}`,
  );
});
