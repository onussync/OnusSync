import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setCsrfToken } from '../src/services/api-client.ts';
import {
  addPlatformUserMembership,
  fetchPlatformUserDetail,
  fetchPlatformUsers,
  grantPlatformAdminAccess,
  removePlatformUserMembership,
  revokePlatformAdminAccess,
  revokePlatformUserSessions,
  updatePlatformUserMembershipRole,
} from '../src/services/platform-api.ts';

function readFeatureFile(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('platform-api user & access endpoints target /api/v1/platform/users* and send CSRF on mutations', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; csrf: string | null; body: string | null }> = [];
  setCsrfToken('csrf-users-token');

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      csrf: headers.get('x-csrf-token'),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const userId = '11111111-1111-4111-8111-111111111111';
    const businessId = '22222222-2222-4222-8222-222222222222';
    const membershipId = '33333333-3333-4333-8333-333333333333';

    await fetchPlatformUsers({ platformAdminStatus: 'active', search: 'alice', limit: 25, offset: 0 });
    await fetchPlatformUserDetail(userId);
    await grantPlatformAdminAccess(userId, 'On-call escalation');
    await revokePlatformAdminAccess(userId, 'Rotation ended');
    await revokePlatformUserSessions(userId, 'Force re-login');
    await addPlatformUserMembership(userId, { businessId, role: 'owner', reason: 'Assign owner' });
    await updatePlatformUserMembershipRole(userId, membershipId, { role: 'operator', reason: 'Demote' });
    await removePlatformUserMembership(userId, membershipId, 'Offboarded');

    assert.equal(calls.length, 8);
    assert.match(calls[0]!.url, /\/api\/v1\/platform\/users\?platformAdminStatus=active&search=alice/);
    assert.equal(calls[0]!.method, 'GET');
    assert.equal(calls[1]!.url, `/api/v1/platform/users/${userId}`);
    assert.equal(calls[2]!.method, 'POST');
    assert.equal(calls[2]!.csrf, 'csrf-users-token');
    assert.equal(calls[3]!.url, `/api/v1/platform/users/${userId}/platform-admin/revoke`);
    assert.equal(calls[4]!.url, `/api/v1/platform/users/${userId}/sessions/revoke`);
    assert.equal(calls[5]!.url, `/api/v1/platform/users/${userId}/memberships`);
    assert.equal(calls[6]!.method, 'PATCH');
    assert.equal(calls[7]!.method, 'DELETE');
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('UsersView, UserDetailPanel, and UserAccessModal preserve async guards and self-action protections', () => {
  const usersView = readFeatureFile('../src/features/users/UsersView.tsx');
  const detailPanel = readFeatureFile('../src/features/users/UserDetailPanel.tsx');
  const accessModal = readFeatureFile('../src/features/users/UserAccessModal.tsx');

  assert.match(usersView, /listSeqRef/);
  assert.match(usersView, /detailSeqRef/);
  assert.match(usersView, /isAbortError/);
  assert.match(detailPanel, /const isSelf = user\?\.id === currentUserId/);
  assert.match(detailPanel, /disabled=\{isSelf\}/);
  assert.match(accessModal, /event\.key === 'Escape'/);
});

