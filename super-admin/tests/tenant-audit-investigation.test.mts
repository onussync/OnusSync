import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { formatDateTime, isValidUuid } from '../src/utils/validation.ts';

test('isValidUuid validates UUID v1-v5 strings and rejects malformed values', () => {
  assert.equal(isValidUuid('11111111-1111-4111-8111-111111111111'), true);
  assert.equal(isValidUuid('  AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA  '), true);
  assert.equal(isValidUuid(''), false);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid('11111111-1111-6111-8111-111111111111'), false);
});

test('formatDateTime handles null, empty, invalid, and valid ISO timestamps', () => {
  assert.equal(formatDateTime(null), '—');
  assert.equal(formatDateTime(undefined), '—');
  assert.equal(formatDateTime(''), '—');
  assert.equal(formatDateTime('not-a-date'), 'not-a-date');
  const formatted = formatDateTime('2026-12-01T10:00:00.000Z');
  assert.notEqual(formatted, '—');
  assert.ok(formatted.length > 0);
});

test('AuditLogsView validates targetId, resets pagination on filter/reset, and supports entry inspection', () => {
  const auditSrc = readFileSync(
    new URL('../src/features/audit-logs/AuditLogsView.tsx', import.meta.url),
    'utf8',
  );

  assert.match(auditSrc, /function handleTargetSubmit[\s\S]*isValidUuid\(trimmed\)[\s\S]*setOffset\(0\)/);
  assert.match(auditSrc, /function handleResetFilters[\s\S]*setTargetIdInput\(''\)[\s\S]*setOffset\(0\)/);
  assert.equal(auditSrc.includes('entry.requestId'), true);
  assert.equal(auditSrc.includes('entry.platformAdminId'), true);
  assert.equal(auditSrc.includes('entry.actorUserId'), true);
  assert.equal(auditSrc.includes('JSON.stringify(entry.metadata'), true);
  assert.equal(auditSrc.includes('aria-expanded={isExpanded}'), true);
});

test('TenantDetailPanel loads per-tenant audit history with AbortSignal and exposes lifecycle/audit actions', () => {
  const detailSrc = readFileSync(
    new URL('../src/features/tenants/TenantDetailPanel.tsx', import.meta.url),
    'utf8',
  );
  const tenantsSrc = readFileSync(
    new URL('../src/features/tenants/TenantsView.tsx', import.meta.url),
    'utf8',
  );

  assert.equal(
    detailSrc.includes('fetchPlatformAuditLogs(\n        { targetId: businessId, limit: 10, offset: 0 },\n        { signal: controller.signal }'),
    true,
  );
  assert.equal(detailSrc.includes('Open in Audit Logs'), true);
  assert.equal(detailSrc.includes('onRequestAction(tenant,'), true);
  assert.equal(tenantsSrc.includes('setDetailError('), true);
});

test('OverviewView surfaces degraded health alert and App wires cross-section navigation', () => {
  const overviewSrc = readFileSync(
    new URL('../src/features/overview/OverviewView.tsx', import.meta.url),
    'utf8',
  );
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

  assert.equal(overviewSrc.includes("overview.status === 'degraded'"), true);
  assert.equal(overviewSrc.includes('onOpenTenants'), true);
  assert.equal(appSrc.includes('handleOpenTenants'), true);
  assert.equal(appSrc.includes('handleOpenTenantAuditLogs'), true);
  assert.equal(appSrc.includes('sessionExpiresAt={session.session.expiresAt}'), true);
});

