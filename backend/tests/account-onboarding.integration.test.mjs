import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mock, test } from 'node:test';
import { Pool } from 'pg';

import { resolveTestDatabaseUrl } from './helpers/test-database.mjs';

const databaseUrl = resolveTestDatabaseUrl().url;

function extractCookies(response) {
  const cookies = {};
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const separator = pair.indexOf('=');
    if (separator > 0) cookies[pair.slice(0, separator)] = pair.slice(separator + 1);
  }
  return cookies;
}

test('account creation, invitation lifecycle, tenant roles, session revocation, CSRF, rate limits, and audit', {
  skip: !databaseUrl,
  timeout: 90_000,
}, async (t) => {
  const schema = `onussync_accounts_${randomUUID().replaceAll('-', '')}`;
  const observer = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000, query_timeout: 5000 });
  let closeDatabasePool;
  let schemaCreated = false;
  const previousFetch = globalThis.fetch;
  const deliveredMessages = [];
  globalThis.fetch = async (input, init) => {
    if (new URL(typeof input === 'string' ? input : input.url).hostname === 'api.resend.com') {
      const message = JSON.parse(init.body);
      if (message.to[0] === 'delivery-failed@example.test') return new Response('{}', { status: 503 });
      deliveredMessages.push(message);
      return new Response(JSON.stringify({ id: `email-${deliveredMessages.length}` }), { status: 200 });
    }
    return previousFetch(input, init);
  };

  t.after(async () => {
    globalThis.fetch = previousFetch;
    try {
      if (closeDatabasePool) await closeDatabasePool();
      if (schemaCreated) await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally { await observer.end(); }
  });

  await observer.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  const scopedUrl = new URL(databaseUrl);
  const options = scopedUrl.searchParams.get('options') ?? '';
  scopedUrl.searchParams.set('options', `${options} -c search_path=${schema},pg_catalog`.trim());
  Object.assign(process.env, {
    PORT: '3000', NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:5173',
    AI_SERVICE_URL: 'http://127.0.0.1:8001', AI_SERVICE_TIMEOUT_MS: '5000',
    AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
    DATABASE_URL: scopedUrl.href, DATABASE_CONNECTION_TIMEOUT_MS: '2000',
    DATABASE_IDLE_TIMEOUT_MS: '1000', DATABASE_QUERY_TIMEOUT_MS: '5000',
    REDIS_ENABLED: 'false', REDIS_RATE_LIMIT_ENABLED: 'true', REDIS_RATE_LIMIT_FAIL_CLOSED: 'true',
    ACCOUNT_INVITATION_EMAIL_API_KEY: 'test-key-not-a-real-credential',
    ACCOUNT_INVITATION_EMAIL_FROM: 'OnusSync Tests <no-reply@example.test>',
    ACCOUNT_INVITATION_BASE_URL: 'http://localhost:5173/login',
  });

  const { postgresPool, closeDatabasePool: close } = await import('../dist/integrations/database/postgres.js');
  closeDatabasePool = close;
  const { runMigrations } = await import('../dist/integrations/database/migrations.js');
  const { hashPassword } = await import('../dist/utils/password.js');
  const { app } = await import('../dist/app.js');
  await runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const adminId = (await postgresPool.query(
    `INSERT INTO users (email, display_name) VALUES ('platform@example.test', 'Platform Admin') RETURNING id`,
  )).rows[0].id;
  await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [adminId, await hashPassword('PlatformAdminPassphrase123')]);
  await postgresPool.query("INSERT INTO platform_admins (user_id, status) VALUES ($1, 'active')", [adminId]);

  async function request(path, { method = 'GET', body, cookie, csrf, headers = {} } = {}) {
    const requestHeaders = { ...headers };
    if (body !== undefined) requestHeaders['content-type'] = 'application/json';
    if (cookie) requestHeaders.cookie = cookie;
    if (csrf) requestHeaders['x-csrf-token'] = csrf;
    return fetch(`${baseUrl}/api/v1${path}`, { method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  async function assertStatus(response, status) {
    if (response.status !== status) assert.fail(`Expected HTTP ${status}, received ${response.status}: ${await response.text()}`);
  }

  async function login(path, email, password) {
    const response = await request(path, { method: 'POST', body: { email, password } });
    await assertStatus(response, 200);
    const cookies = extractCookies(response);
    const json = await response.json();
    return { cookie: `onussync_session=${cookies.onussync_session}; onussync_csrf=${cookies.onussync_csrf}`, csrf: json.session.csrfToken };
  }

  async function createBusiness(admin, input) {
    return request('/platform/accounts', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: input });
  }

  function tokenFromMessage(message) {
    const url = new URL(message.text.match(/http:\/\/localhost:5173\/login#token=[^\s]+/)[0]);
    return new URLSearchParams(url.hash.slice(1)).get('token');
  }

  const admin = await login('/platform/auth/login', 'platform@example.test', 'PlatformAdminPassphrase123');

  const unauthorizedCreate = await request('/platform/accounts', { method: 'POST', body: { businessName: 'Denied', ownerName: 'Denied', ownerEmail: 'denied@example.test' } });
  assert.equal(unauthorizedCreate.status, 401);
  const noCsrfCreate = await request('/platform/accounts', { method: 'POST', cookie: admin.cookie, body: { businessName: 'Denied', ownerName: 'Denied', ownerEmail: 'denied@example.test' } });
  assert.equal(noCsrfCreate.status, 403);
  assert.equal((await noCsrfCreate.json()).error.code, 'CSRF_TOKEN_INVALID');

  const createdResponse = await createBusiness(admin, { businessName: 'Alpha Foods', ownerName: 'Alpha Owner', ownerEmail: 'ALPHA@EXAMPLE.TEST' });
  await assertStatus(createdResponse, 201);
  const created = await createdResponse.json();
  assert.equal(created.owner.email, 'alpha@example.test');
  assert.equal(created.invitation.role, 'owner');
  assert.equal(created.invitation.deliveryStatus, 'sent');
  assert.equal(JSON.stringify(created).includes('token'), false);
  assert.equal(deliveredMessages.length, 1);
  const ownerToken = tokenFromMessage(deliveredMessages[0]);
  assert.equal(ownerToken.length, 43);
  const persistedInvitation = (await postgresPool.query('SELECT token_hash, status FROM account_invitations WHERE id = $1', [created.invitation.id])).rows[0];
  assert.equal(persistedInvitation.token_hash, (await import('../dist/utils/tokens.js')).hashToken(ownerToken));
  assert.notEqual(persistedInvitation.token_hash, ownerToken);
  assert.equal(persistedInvitation.status, 'pending');
  assert.equal((await postgresPool.query('SELECT 1 FROM user_credentials WHERE user_id = $1', [created.owner.id])).rowCount, 0);

  const duplicate = await createBusiness(admin, { businessName: 'Duplicate', ownerName: 'Other Name', ownerEmail: 'alpha@example.test' });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'EMAIL_ALREADY_IN_USE');
  const ownerPrematureLogin = await request('/auth/login', { method: 'POST', body: { email: 'alpha@example.test', password: 'Whatever-Long-Password-1' } });
  assert.equal(ownerPrematureLogin.status, 401);

  const acceptedOwner = await request('/onboarding/accept', { method: 'POST', body: { token: ownerToken, password: 'AlphaOwnerPassword123!' } });
  await assertStatus(acceptedOwner, 200);
  assert.equal((await acceptedOwner.json()).account.role, 'owner');
  const owner = await login('/auth/login', 'alpha@example.test', 'AlphaOwnerPassword123!');
  const replay = await request('/onboarding/accept', { method: 'POST', body: { token: ownerToken, password: 'AnotherPassword123!' } });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error.code, 'INVITATION_ALREADY_ACCEPTED');

  const expiredResponse = await createBusiness(admin, { businessName: 'Expired Foods', ownerName: 'Expired Owner', ownerEmail: 'expired@example.test' });
  assert.equal(expiredResponse.status, 201);
  const expired = await expiredResponse.json();
  const expiredToken = tokenFromMessage(deliveredMessages[1]);
  await postgresPool.query("UPDATE account_invitations SET expires_at = CURRENT_TIMESTAMP - interval '1 second' WHERE id = $1", [expired.invitation.id]);
  const expiredAcceptance = await request('/onboarding/accept', { method: 'POST', body: { token: expiredToken, password: 'ExpiredOwnerPassword123!' } });
  assert.equal(expiredAcceptance.status, 410);
  assert.equal((await expiredAcceptance.json()).error.code, 'INVITATION_EXPIRED');

  const deliveryFailed = await request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
    body: { displayName: 'Delivery Failure', email: 'delivery-failed@example.test', role: 'operator' },
  });
  await assertStatus(deliveryFailed, 201);
  const failedDeliveryInvitation = await deliveryFailed.json();
  assert.equal(failedDeliveryInvitation.invitation.deliveryStatus, 'failed');
  assert.equal(failedDeliveryInvitation.deliveryConfigured, false);
  assert.equal((await postgresPool.query('SELECT delivery_status FROM account_invitations WHERE id = $1', [failedDeliveryInvitation.invitation.id])).rows[0].delivery_status, 'failed');

  const invitedResponse = await request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
    body: { displayName: 'Operator One', email: 'operator@example.test', role: 'operator', businessId: created.business.id },
  });
  assert.equal(invitedResponse.status, 400, 'unknown tenant fields are rejected');
  const staffInvitationResponse = await request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
    body: { displayName: 'Operator One', email: 'operator@example.test', role: 'operator' },
  });
  await assertStatus(staffInvitationResponse, 201);
  const staffInvitation = await staffInvitationResponse.json();
  const staffToken = tokenFromMessage(deliveredMessages[2]);
  const staffId = staffInvitation.staff.id;
  const staffMembershipId = (await postgresPool.query('SELECT id FROM business_members WHERE user_id = $1 AND business_id = $2', [staffId, created.business.id])).rows[0].id;

  const ownerRoleAttempt = await request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
    body: { displayName: 'Escalation', email: 'escalation@example.test', role: 'owner' },
  });
  assert.equal(ownerRoleAttempt.status, 400);
  const ownerAccountCreationAttempt = await request('/platform/accounts', { method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: { businessName: 'Escalation', ownerName: 'Escalation', ownerEmail: 'escalation@example.test' } });
  assert.equal(ownerAccountCreationAttempt.status, 403);

  const staffAccept = await request('/onboarding/accept', { method: 'POST', body: { token: staffToken, password: 'OperatorPassword123!' } });
  assert.equal(staffAccept.status, 200);
  const operator = await login('/auth/login', 'operator@example.test', 'OperatorPassword123!');
  const otherBusinessAccess = await request(`/businesses/${expired.business.id}/staff`, { cookie: operator.cookie });
  assert.equal(otherBusinessAccess.status, 403);
  const operatorInviteAttempt = await request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: operator.cookie, csrf: operator.csrf,
    body: { displayName: 'Another', email: 'another@example.test', role: 'operator' },
  });
  assert.equal(operatorInviteAttempt.status, 403);

  const directory = await request(`/businesses/${created.business.id}/staff`, { cookie: owner.cookie });
  assert.equal(directory.status, 200);
  assert.equal((await directory.json()).staff.find((item) => item.userId === staffId).status, 'active');

  const deactivate = await request(`/businesses/${created.business.id}/staff/${staffMembershipId}/deactivate`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
  assert.equal(deactivate.status, 200);
  assert.equal((await deactivate.json()).revokedSessions, 1);
  const invalidatedSession = await request('/auth/me', { cookie: operator.cookie });
  assert.equal(invalidatedSession.status, 401);
  const reactivate = await request(`/businesses/${created.business.id}/staff/${staffMembershipId}/activate`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
  assert.equal(reactivate.status, 200);

  const ownerMembershipId = (await postgresPool.query("SELECT id FROM business_members WHERE business_id = $1 AND role = 'owner'", [created.business.id])).rows[0].id;
  const ownerDeactivation = await request(`/businesses/${created.business.id}/staff/${ownerMembershipId}/deactivate`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
  assert.equal(ownerDeactivation.status, 403);

  const revokeInvitationResponse = await request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: owner.cookie, csrf: owner.csrf,
    body: { displayName: 'Revoke Target', email: 'revoke@example.test', role: 'operator' },
  });
  assert.equal(revokeInvitationResponse.status, 201);
  const revokeInvitation = await revokeInvitationResponse.json();
  const revokeToken = tokenFromMessage(deliveredMessages[3]);
  const revokeResult = await request(`/businesses/${created.business.id}/staff/invitations/${revokeInvitation.invitation.id}/revoke`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
  assert.equal(revokeResult.status, 200);
  const revokedAcceptance = await request('/onboarding/accept', { method: 'POST', body: { token: revokeToken, password: 'RevokeTargetPassword123!' } });
  assert.equal(revokedAcceptance.status, 410);
  assert.equal((await revokedAcceptance.json()).error.code, 'INVITATION_REVOKED');
  const resendResult = await request(`/businesses/${created.business.id}/staff/invitations/${revokeInvitation.invitation.id}/resend`, { method: 'POST', cookie: owner.cookie, csrf: owner.csrf });
  assert.equal(resendResult.status, 200);
  const resendToken = tokenFromMessage(deliveredMessages[4]);
  assert.notEqual(resendToken, revokeToken);
  const resentAcceptance = await request('/onboarding/accept', { method: 'POST', body: { token: resendToken, password: 'RevokeTargetPassword123!' } });
  assert.equal(resentAcceptance.status, 200);

  // The same email is globally unique; business owners cannot use invitations to link another tenant's identity.
  const duplicateBody = { displayName: 'Duplicate Operator', email: 'operator@example.test', role: 'operator' };
  const duplicateRequest = () => request(`/businesses/${created.business.id}/staff/invitations`, {
    method: 'POST', cookie: owner.cookie, csrf: owner.csrf, body: duplicateBody,
  });
  // This owner has already used the staff_invite budget (5 per minute per actor) in this test. The
  // limiter runs before validation by design, so the sixth request is throttled, not a conflict.
  const throttledInvite = await duplicateRequest();
  assert.equal(throttledInvite.status, 429);
  assert.ok(throttledInvite.headers.get('retry-after'), 'a throttled invitation carries Retry-After');
  // Move only the clock past the one-minute window (the limiter falls back to process memory when
  // Redis is off), then the duplicate-email validation is reachable and reports a conflict.
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    mock.timers.tick(61_000);
    assert.equal((await duplicateRequest()).status, 409);
  } finally {
    mock.timers.reset();
  }

  const platformDetails = await request(`/platform/accounts/${created.business.id}`, { cookie: admin.cookie });
  assert.equal(platformDetails.status, 200);
  const details = await platformDetails.json();
  assert.equal(details.owner.email, 'alpha@example.test');
  assert.ok(details.invitations.some((item) => item.status === 'accepted' && item.invitationType === 'business_owner'));
  assert.ok(details.accountHistory.some((event) => event.action === 'business.created'));
  assert.ok(details.accountHistory.some((event) => event.action === 'account.invitation_accepted'));
  const platformAudit = await postgresPool.query("SELECT action FROM platform_audit_logs WHERE target_id = $1", [created.business.id]);
  assert.ok(platformAudit.rows.some((row) => row.action === 'account.business_created'));

  // Account creation is rate limited even when Redis is disabled (process-local fallback).
  for (let index = 0; index < 2; index += 1) {
    const limited = await request('/platform/accounts', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: {} });
    assert.equal(limited.status, 400);
  }
  const rateLimited = await request('/platform/accounts', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: {} });
  assert.equal(rateLimited.status, 429);
});
