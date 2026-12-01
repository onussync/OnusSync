// Overview activity cards (pending approvals, recent conversations) against mocked APIs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, baseUrl } from './helpers/dashboardFixture.mjs';

const T0 = '2026-11-30T10:00:00.000Z';
const approval = (id, businessId = 'business-a') => ({
  id, businessId, locationId: null, conversationId: 'c-1', actionType: 'confirm_booking', targetResourceType: 'booking_request',
  targetResourceId: `book-${id}`, actionVersion: 1, argumentHash: 'a'.repeat(64), status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z',
  requestedByUserId: null, decidedByUserId: null, decidedAt: null, decisionReason: null, threadId: null, workflowRunId: null,
  interruptId: null, resumeStatus: 'not_needed', resumedMessageId: null, createdAt: T0, updatedAt: T0,
});
const conversation = (id, status, channel = 'visitor', businessId = 'business-a') => ({
  id, businessId, assistantId: 'a', assistantVersionId: 'v', locationId: null, channel, status, messageCount: 3, createdAt: T0, updatedAt: T0,
});
const conversationsBody = (businessId, conversations) => ({
  businessId, conversations, pagination: { limit: 20, offset: 0, total: conversations.length, hasMore: false },
});

test('overview lists pending approvals and recent conversations with deep links', async (t) => {
  const calls = [];
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      if (path === '/businesses/business-a/approvals') { calls.push(path); return send({ approvals: [approval('ap-1'), approval('ap-2')], total: 7 }); }
      if (path === '/businesses/business-a/conversations') {
        return send(conversationsBody('business-a', [
          conversation('c-1', 'pending_human'), conversation('c-2', 'active', 'playground'),
          ...['c-3', 'c-4', 'c-5', 'c-6'].map((id) => conversation(id, 'closed')),
        ]));
      }
      return undefined;
    },
  });
  await page.goto(`${baseUrl}/`);

  const approvals = page.getByRole('list', { name: 'Pending approvals' });
  await approvals.waitFor();
  assert.equal(await approvals.getByRole('listitem').count(), 2);
  await page.getByText('7 pending', { exact: true }).waitFor();

  const recent = page.getByRole('list', { name: 'Recent conversations' });
  await recent.waitFor();
  assert.equal(await recent.getByRole('listitem').count(), 5, 'only the first five conversations are shown');
  await recent.getByText('Waiting for staff', { exact: true }).waitFor();
  assert.equal(await recent.getByRole('link').first().getAttribute('href'), '/conversations?workspace=business-a&conversation=c-1');

  // The list is requested with the pending filter and a small limit.
  const request = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/approvals?')));
  assert.match(request, /status=pending/);
  assert.match(request, /limit=5/);

  await approvals.getByRole('link').first().click();
  await page.waitForURL(`${baseUrl}/approvals?approval=ap-1`);
  assert.ok(calls.length >= 1);
});

test('overview shows empty states without errors', async (t) => {
  const { page } = await fixture(t);
  await page.goto(`${baseUrl}/`);
  await page.getByText('No approvals waiting. You are all caught up.', { exact: true }).waitFor();
  await page.getByText('No conversations yet.', { exact: true }).waitFor();
  await page.getByText('0 pending', { exact: true }).waitFor();
});

test('a failed card shows an error and recovers on retry while the other card still loads', async (t) => {
  let failApprovals = true;
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      if (path === '/businesses/business-a/approvals') {
        return failApprovals
          ? send({ error: { code: 'INTERNAL_ERROR', message: 'Approvals are temporarily unavailable.' } }, 500)
          : send({ approvals: [approval('ap-9')], total: 1 });
      }
      if (path === '/businesses/business-a/conversations') return send(conversationsBody('business-a', [conversation('c-1', 'active')]));
      return undefined;
    },
  });
  await page.goto(`${baseUrl}/`);
  const alert = page.getByRole('alert').filter({ hasText: 'Unable to load approvals' });
  await alert.waitFor();
  await page.getByRole('list', { name: 'Recent conversations' }).waitFor();

  failApprovals = false;
  await alert.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('list', { name: 'Pending approvals' }).getByRole('listitem').first().waitFor();
  assert.equal(await alert.count(), 0);
});

test('switching workspace shows only the new workspace activity', async (t) => {
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      const match = path.match(/^\/businesses\/(business-[ab])\/(approvals|conversations)$/);
      if (!match) return undefined;
      const [, businessId, kind] = match;
      return kind === 'approvals'
        ? send({ approvals: [approval(`ap-${businessId}`, businessId)], total: 1 })
        : send(conversationsBody(businessId, [conversation(`c-${businessId}`, 'active', 'visitor', businessId)]));
    },
  });
  await page.goto(`${baseUrl}/`);
  const recentLink = page.getByRole('list', { name: 'Recent conversations' }).getByRole('link').first();
  await recentLink.waitFor();
  assert.match(await recentLink.getAttribute('href'), /workspace=business-a&conversation=c-business-a/);

  await page.locator('#workspace-switcher-select').selectOption('business-b');
  await page.waitForFunction(() => document.querySelector('[aria-label="Recent conversations"] a')?.getAttribute('href')?.includes('c-business-b'));
  assert.match(await page.getByRole('list', { name: 'Pending approvals' }).getByRole('link').first().getAttribute('href'), /ap-business-b/);
});

test('activity cards fit phone width in both themes', async (t) => {
  const { page } = await fixture(t, {
    api: ({ path, send }) => {
      if (path === '/businesses/business-a/approvals') return send({ approvals: [approval('ap-1')], total: 1 });
      if (path === '/businesses/business-a/conversations') return send(conversationsBody('business-a', [conversation('c-1', 'human_active')]));
      return undefined;
    },
  });
  await page.goto(`${baseUrl}/`);
  await page.getByRole('list', { name: 'Recent conversations' }).waitFor();
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByRole('button', { name: `Use ${theme} theme`, exact: true }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
});
