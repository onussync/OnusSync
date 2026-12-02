import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { requirePlatformAdmin } from '../dist/middlewares/platform-admin.js';
import {
  validateActivateTenantBody,
  validateAddUserMembershipBody,
  validateAiUsageModelsQuery,
  validateAiUsageScopeQuery,
  validateAiUsageTenantsQuery,
  validateGrantPlatformAdminBody,
  validateListAssistantsQuery,
  validateListAuditLogsQuery,
  validateListKnowledgeBaseDocumentsQuery,
  validateListKnowledgeBasesQuery,
  validateListTenantsQuery,
  validateListUsersQuery,
  validateListWidgetsQuery,
  validateOptionalReasonBody,
  validateRequiredReasonBody,
  validateSuspendTenantBody,
  validateUpdateUserMembershipBody,
} from '../dist/modules/platform-admin/platform-admin.validation.js';
import { HttpError } from '../dist/utils/http-error.js';

test('validateListTenantsQuery normalizes valid filters and rejects invalid ones', () => {
  assert.deepEqual(validateListTenantsQuery({}), {
    status: undefined,
    search: undefined,
    limit: 25,
    offset: 0,
  });

  assert.deepEqual(
    validateListTenantsQuery({ status: 'suspended', search: '  TuneOnus ', limit: '10', offset: '5' }),
    {
      status: 'suspended',
      search: 'TuneOnus',
      limit: 10,
      offset: 5,
    },
  );

  assert.throws(() => validateListTenantsQuery({ status: 'deleted' }), HttpError);
  assert.throws(() => validateListTenantsQuery({ limit: '500' }), HttpError);
});

test('validateSuspendTenantBody requires a non-blank reason up to 500 chars', () => {
  assert.deepEqual(validateSuspendTenantBody({ reason: '  Abuse policy violation  ' }), {
    reason: 'Abuse policy violation',
  });

  assert.throws(() => validateSuspendTenantBody({}), HttpError);
  assert.throws(() => validateSuspendTenantBody({ reason: '   ' }), HttpError);
  assert.throws(() => validateSuspendTenantBody({ reason: 'x'.repeat(501) }), HttpError);
});

test('validateActivateTenantBody accepts optional reason and rejects blank reason', () => {
  assert.deepEqual(validateActivateTenantBody(undefined), { reason: null });
  assert.deepEqual(validateActivateTenantBody({ reason: '  Issue resolved  ' }), {
    reason: 'Issue resolved',
  });
  assert.throws(() => validateActivateTenantBody({ reason: '   ' }), HttpError);
});

test('validateListAuditLogsQuery validates targetId UUID', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(validateListAuditLogsQuery({ targetId: id, action: 'tenant.suspended' }), {
    targetId: id,
    action: 'tenant.suspended',
    actor: undefined,
    from: undefined,
    to: undefined,
    limit: 25,
    offset: 0,
  });

  assert.throws(() => validateListAuditLogsQuery({ targetId: 'not-a-uuid' }), HttpError);
});

test('requirePlatformAdmin rejects unauthenticated requests with 401', async () => {
  let forwardedError;
  await requirePlatformAdmin({}, {}, (err) => {
    forwardedError = err;
  });

  assert.ok(forwardedError instanceof HttpError);
  assert.equal(forwardedError.statusCode, 401);
  assert.equal(forwardedError.code, 'AUTHENTICATION_REQUIRED');
});

test('validateListUsersQuery normalizes valid filters and rejects invalid ones', () => {
  assert.deepEqual(validateListUsersQuery({}), {
    platformAdminStatus: undefined,
    businessId: undefined,
    businessRole: undefined,
    search: undefined,
    limit: 25,
    offset: 0,
  });

  assert.deepEqual(
    validateListUsersQuery({ platformAdminStatus: 'active', search: '  alice ', limit: '15', offset: '5' }),
    {
      platformAdminStatus: 'active',
      businessId: undefined,
      businessRole: undefined,
      search: 'alice',
      limit: 15,
      offset: 5,
    },
  );

  assert.throws(() => validateListUsersQuery({ platformAdminStatus: 'super' }), HttpError);
  assert.throws(() => validateListUsersQuery({ limit: '200' }), HttpError);
});

test('validateGrantPlatformAdminBody and validateRequiredReasonBody enforce reason constraints', () => {
  assert.deepEqual(validateGrantPlatformAdminBody(undefined), { reason: null });
  assert.deepEqual(validateGrantPlatformAdminBody({ reason: '  On-call rotation  ' }), {
    reason: 'On-call rotation',
  });
  assert.throws(() => validateGrantPlatformAdminBody({ reason: '   ' }), HttpError);

  assert.deepEqual(validateRequiredReasonBody({ reason: '  Security incident  ' }), {
    reason: 'Security incident',
  });
  assert.throws(() => validateRequiredReasonBody({}), HttpError);
  assert.throws(() => validateRequiredReasonBody({ reason: '   ' }), HttpError);
  assert.throws(() => validateRequiredReasonBody({ reason: 'a'.repeat(501) }), HttpError);
});

test('validateAddUserMembershipBody and validateUpdateUserMembershipBody validate UUID, role, and reason', () => {
  const businessId = '22222222-2222-4222-8222-222222222222';
  assert.deepEqual(
    validateAddUserMembershipBody({ businessId, role: 'operator', reason: '  Support access  ' }),
    {
      businessId,
      role: 'operator',
      reason: 'Support access',
    },
  );

  assert.throws(
    () => validateAddUserMembershipBody({ businessId: 'invalid', role: 'owner' }),
    HttpError,
  );
  assert.throws(
    () => validateAddUserMembershipBody({ businessId, role: 'admin' }),
    HttpError,
  );

  assert.deepEqual(
    validateUpdateUserMembershipBody({ role: 'owner', reason: '  Promote primary owner  ' }),
    {
      role: 'owner',
      reason: 'Promote primary owner',
    },
  );
  assert.throws(() => validateUpdateUserMembershipBody({ role: 'owner', reason: '   ' }), HttpError);
});

test('validateListAssistantsQuery normalizes valid filters and rejects invalid ones', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(validateListAssistantsQuery({}), {
    businessId: undefined,
    publishState: undefined,
    publicAccessStatus: undefined,
    search: undefined,
    limit: 25,
    offset: 0,
  });

  assert.deepEqual(
    validateListAssistantsQuery({
      businessId,
      publishState: 'published',
      publicAccessStatus: 'active',
      search: '  Concierge ',
      limit: '20',
      offset: '10',
    }),
    {
      businessId,
      publishState: 'published',
      publicAccessStatus: 'active',
      search: 'Concierge',
      limit: 20,
      offset: 10,
    },
  );

  assert.throws(() => validateListAssistantsQuery({ businessId: 'bad-uuid' }), HttpError);
  assert.throws(() => validateListAssistantsQuery({ publishState: 'archived' }), HttpError);
  assert.throws(() => validateListAssistantsQuery({ publicAccessStatus: 'unknown' }), HttpError);
});

test('validateOptionalReasonBody accepts empty or trimmed reason and rejects blank reason', () => {
  assert.deepEqual(validateOptionalReasonBody(undefined), { reason: null });
  assert.deepEqual(validateOptionalReasonBody({ reason: '  Verified config  ' }), {
    reason: 'Verified config',
  });
  assert.throws(() => validateOptionalReasonBody({ reason: '   ' }), HttpError);
});

test('platform-admin repository never selects private assistant prompts or conversation message content', () => {
  const repoSource = readFileSync(
    new URL('../src/modules/platform-admin/platform-admin.repository.ts', import.meta.url),
    'utf8',
  )
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  assert.doesNotMatch(repoSource, /\bsystem_instructions\b/);
  assert.doesNotMatch(repoSource, /\bwelcome_message\b/);
  assert.doesNotMatch(repoSource, /\bfallback_message\b/);
  assert.doesNotMatch(repoSource, /\bcm\.content\b/);
  assert.doesNotMatch(repoSource, /\bcontent_text\b/);
  assert.doesNotMatch(repoSource, /\bchunk_text\b/);
  assert.doesNotMatch(repoSource, /\bpayload_json\b/);
  assert.doesNotMatch(repoSource, /\btoken_hash\b/);
});

test('validateListKnowledgeBasesQuery normalizes filters and rejects invalid parameters', () => {
  assert.deepEqual(validateListKnowledgeBasesQuery({}), {
    status: undefined,
    healthStatus: undefined,
    search: undefined,
    limit: 25,
    offset: 0,
  });

  assert.deepEqual(
    validateListKnowledgeBasesQuery({
      status: 'active',
      healthStatus: 'degraded',
      search: '  Alpha ',
      limit: '10',
      offset: '5',
    }),
    {
      status: 'active',
      healthStatus: 'degraded',
      search: 'Alpha',
      limit: 10,
      offset: 5,
    },
  );

  assert.throws(() => validateListKnowledgeBasesQuery({ healthStatus: 'corrupted' }), HttpError);
  assert.throws(() => validateListKnowledgeBasesQuery({ limit: '500' }), HttpError);
});

test('validateListKnowledgeBaseDocumentsQuery normalizes filters and rejects invalid parameters', () => {
  assert.deepEqual(validateListKnowledgeBaseDocumentsQuery({}), {
    documentStatus: undefined,
    visibility: undefined,
    search: undefined,
    limit: 25,
    offset: 0,
  });

  assert.deepEqual(
    validateListKnowledgeBaseDocumentsQuery({
      documentStatus: 'failed',
      visibility: 'staff_only',
      search: '  policy.md ',
      limit: '20',
      offset: '0',
    }),
    {
      documentStatus: 'failed',
      visibility: 'staff_only',
      search: 'policy.md',
      limit: 20,
      offset: 0,
    },
  );

  assert.throws(() => validateListKnowledgeBaseDocumentsQuery({ documentStatus: 'deleted' }), HttpError);
  assert.throws(() => validateListKnowledgeBaseDocumentsQuery({ visibility: 'internal' }), HttpError);
});

test('validateListWidgetsQuery normalizes filters and rejects invalid parameters', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(validateListWidgetsQuery({}), {
    businessId: undefined,
    status: undefined,
    healthStatus: undefined,
    search: undefined,
    limit: 25,
    offset: 0,
  });

  assert.deepEqual(
    validateListWidgetsQuery({
      businessId,
      status: 'active',
      healthStatus: 'misconfigured',
      search: '  Main Widget ',
      limit: '15',
      offset: '10',
    }),
    {
      businessId,
      status: 'active',
      healthStatus: 'misconfigured',
      search: 'Main Widget',
      limit: 15,
      offset: 10,
    },
  );

  assert.throws(() => validateListWidgetsQuery({ businessId: 'not-uuid' }), HttpError);
  assert.throws(() => validateListWidgetsQuery({ status: 'paused' }), HttpError);
  assert.throws(() => validateListWidgetsQuery({ healthStatus: 'broken' }), HttpError);
});

test('validateAiUsageScopeQuery, validateAiUsageTenantsQuery, and validateAiUsageModelsQuery enforce bounds and prevent SQLi sortBy', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  const scope = validateAiUsageScopeQuery({
    from: '2026-11-01',
    to: '2026-11-30',
    businessId,
    provider: 'gemini',
    model: '  gemini-2.5-flash-lite ',
  });
  assert.equal(scope.from.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(scope.to.toISOString(), '2026-11-30T23:59:59.999Z');
  assert.equal(scope.businessId, businessId);
  assert.equal(scope.provider, 'gemini');
  assert.equal(scope.model, 'gemini-2.5-flash-lite');

  // Invalid date ranges and invalid identifiers
  assert.throws(
    () => validateAiUsageScopeQuery({ from: '2026-12-02', to: '2026-12-01' }),
    HttpError,
  );
  assert.throws(
    () => validateAiUsageScopeQuery({ from: '2025-01-01', to: '2026-12-01' }),
    HttpError,
  );
  assert.throws(() => validateAiUsageScopeQuery({ from: 'not-a-date' }), HttpError);
  assert.throws(() => validateAiUsageScopeQuery({ businessId: 'bad-uuid' }), HttpError);
  assert.throws(() => validateAiUsageScopeQuery({ provider: 'openai' }), HttpError);

  // SQLi-resistant sortBy & pagination bounds
  const tenantsQuery = validateAiUsageTenantsQuery({
    sortBy: 'totalResponses',
    sortOrder: 'asc',
    limit: '10',
    offset: '5',
  });
  assert.equal(tenantsQuery.sortBy, 'totalResponses');
  assert.equal(tenantsQuery.sortOrder, 'asc');
  assert.equal(tenantsQuery.limit, 10);
  assert.equal(tenantsQuery.offset, 5);

  assert.throws(
    () => validateAiUsageTenantsQuery({ sortBy: 'total_tokens; DROP TABLE users;--' }),
    HttpError,
  );
  assert.throws(() => validateAiUsageModelsQuery({ limit: '500' }), HttpError);
});

test('platformAdminRouter mounts GET /web-apps behind requireAuth, requireCsrf, and requirePlatformAdmin', async () => {
  const fs = await import('node:fs');
  const routesSource = fs.readFileSync(
    new URL('../src/modules/platform-admin/platform-admin.routes.ts', import.meta.url),
    'utf8',
  );
  const authUseIndex = routesSource.indexOf('platformAdminRouter.use(requireAuth, requireCsrf, requirePlatformAdmin)');
  const webAppsRouteIndex = routesSource.indexOf("platformAdminRouter.get('/web-apps', listPlatformWebAppsHandler)");
  assert.ok(authUseIndex !== -1, 'Expected platformAdminRouter auth middleware');
  assert.ok(webAppsRouteIndex > authUseIndex, 'Expected /web-apps route to be mounted after auth middleware');

  const controllerSource = fs.readFileSync(
    new URL('../src/modules/platform-admin/platform-admin.controller.ts', import.meta.url),
    'utf8',
  );
  assert.match(controllerSource, /export async function listPlatformWebAppsHandler/);
  assert.match(controllerSource, /res\.set\('Cache-Control', 'no-store'\)/);
});

test('platformAdminRouter mounts GET /tenants/:businessId/members behind auth + tenant isolation', async () => {
  const fs = await import('node:fs');
  const routesSource = fs.readFileSync(
    new URL('../src/modules/platform-admin/platform-admin.routes.ts', import.meta.url),
    'utf8',
  );
  const authUseIndex = routesSource.indexOf('platformAdminRouter.use(requireAuth, requireCsrf, requirePlatformAdmin)');
  const membersRouteIndex = routesSource.indexOf(
    "platformAdminRouter.get('/tenants/:businessId/members', getTenantMembersHandler)",
  );
  assert.ok(authUseIndex !== -1);
  assert.ok(membersRouteIndex > authUseIndex, 'Expected /tenants/:businessId/members after auth middleware');

  const controllerSource = fs.readFileSync(
    new URL('../src/modules/platform-admin/platform-admin.controller.ts', import.meta.url),
    'utf8',
  );
  assert.match(controllerSource, /export async function getTenantMembersHandler/);
  assert.match(controllerSource, /validateUuid\(req\.params\.businessId, 'businessId'\)/);

  const repoSource = fs.readFileSync(
    new URL('../src/modules/platform-admin/platform-admin.repository.ts', import.meta.url),
    'utf8',
  );
  assert.match(repoSource, /WHERE bm\.business_id = \$1/);
});

test('validateListUsersQuery validates businessId and businessRole filters', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  const parsed = validateListUsersQuery({
    platformAdminStatus: 'none',
    businessId,
    businessRole: 'staff',
    search: ' alice ',
    limit: '20',
    offset: '5',
  });
  assert.deepEqual(parsed, {
    platformAdminStatus: 'none',
    businessId,
    businessRole: 'staff',
    search: 'alice',
    limit: 20,
    offset: 5,
  });

  assert.throws(() => validateListUsersQuery({ businessId: 'invalid-uuid' }), HttpError);
  assert.throws(() => validateListUsersQuery({ businessRole: 'superadmin' }), HttpError);
});

test('validateListAuditLogsQuery validates actor and date range filters', () => {
  const parsed = validateListAuditLogsQuery({
    actor: '  admin@onussync.test ',
    from: '2026-12-01',
    to: '2026-12-05',
    limit: '50',
    offset: '0',
  });
  assert.equal(parsed.actor, 'admin@onussync.test');
  assert.equal(parsed.from?.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(parsed.to?.toISOString(), '2026-12-05T23:59:59.999Z');

  assert.throws(
    () => validateListAuditLogsQuery({ from: '2026-12-10', to: '2026-12-01' }),
    HttpError,
  );
  assert.throws(() => validateListAuditLogsQuery({ from: 'bad-date' }), HttpError);
});

