import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApiClientError, setUnauthorizedHandler } from '../src/services/api-client.ts';
import {
  fetchPlatformAuditLogs,
  fetchPlatformOverview,
  fetchPlatformTenantDetail,
  fetchPlatformTenants,
} from '../src/services/platform-api.ts';
import {
  computePaginationInfo,
  getNextOffset,
  getPreviousOffset,
  isAbortError,
} from '../src/utils/pagination.ts';

test('pagination helpers compute first, middle, last, next, and previous pages accurately', () => {
  const limit = 50;
  const total = 120;

  // First page
  assert.deepEqual(computePaginationInfo(0, limit, total), {
    currentPage: 1,
    totalPages: 3,
    hasPrevious: false,
    hasNext: true,
  });

  // Next page
  const page2Offset = getNextOffset(0, limit, total);
  assert.equal(page2Offset, 50);
  assert.deepEqual(computePaginationInfo(page2Offset, limit, total), {
    currentPage: 2,
    totalPages: 3,
    hasPrevious: true,
    hasNext: true,
  });

  // Last page
  const page3Offset = getNextOffset(page2Offset, limit, total);
  assert.equal(page3Offset, 100);
  assert.deepEqual(computePaginationInfo(page3Offset, limit, total), {
    currentPage: 3,
    totalPages: 3,
    hasPrevious: true,
    hasNext: false,
  });
  // Clamped at last page
  assert.equal(getNextOffset(page3Offset, limit, total), 100);

  // Previous page
  assert.equal(getPreviousOffset(page3Offset, limit), 50);
  assert.equal(getPreviousOffset(0, limit), 0);

  // Empty dataset
  assert.deepEqual(computePaginationInfo(0, limit, 0), {
    currentPage: 1,
    totalPages: 1,
    hasPrevious: false,
    hasNext: false,
  });
});

test('TenantsView and AuditLogsView reset pagination on filter changes and preserve modal on error', () => {
  const tenantsSrc = readFileSync(
    new URL('../src/features/tenants/TenantsView.tsx', import.meta.url),
    'utf8',
  );
  const modalSrc = readFileSync(
    new URL('../src/features/tenants/TenantActionModal.tsx', import.meta.url),
    'utf8',
  );
  const auditSrc = readFileSync(
    new URL('../src/features/audit-logs/AuditLogsView.tsx', import.meta.url),
    'utf8',
  );

  // Tenant pagination resets on search, status change, and reset
  assert.match(tenantsSrc, /function handleSearchSubmit[\s\S]*setOffset\(0\)/);
  assert.match(tenantsSrc, /function handleStatusChange[\s\S]*setOffset\(0\)/);
  assert.match(tenantsSrc, /function handleResetFilters[\s\S]*setOffset\(0\)/);
  assert.match(tenantsSrc, /Page \{pagination\.currentPage\} of \{pagination\.totalPages\}/);

  // Audit logs pagination resets on action filter change
  assert.match(auditSrc, /function handleActionFilterChange[\s\S]*setOffset\(0\)/);
  assert.match(auditSrc, /Page \{pagination\.currentPage\} of \{pagination\.totalPages\}/);

  // Modal error recovery: handleConfirmAction catch sets modalError without closing modalState
  const catchBlock = tenantsSrc.match(
    /async function handleConfirmAction[\s\S]*?catch \(err\) \{([\s\S]*?)\} finally \{/,
  );
  assert.ok(catchBlock);
  assert.equal(catchBlock[1].includes('setModalError('), true);
  assert.equal(catchBlock[1].includes('setModalState(null)'), false);

  // Modal renders apiError inside dialog and blocks duplicate submits
  assert.equal(modalSrc.includes('apiError'), true);
  assert.equal(modalSrc.includes('if (submitting) {\n      return;\n    }'), true);
});

test('isAbortError and AbortSignal forwarding prevent false errors on cancellation', async () => {
  assert.equal(isAbortError(new DOMException('Aborted', 'AbortError')), true);
  assert.equal(isAbortError({ name: 'AbortError' }), true);
  assert.equal(isAbortError(new ApiClientError({ status: 500, code: 'ERR', message: 'fail' })), false);
  assert.equal(isAbortError(new Error('network')), false);

  const originalFetch = globalThis.fetch;
  let unauthorizedCalls = 0;
  setUnauthorizedHandler(() => {
    unauthorizedCalls += 1;
  });

  try {
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      })) as typeof fetch;

    const controller = new AbortController();
    const promises = [
      fetchPlatformOverview({ signal: controller.signal }),
      fetchPlatformTenants({ limit: 50, offset: 0 }, { signal: controller.signal }),
      fetchPlatformTenantDetail('11111111-1111-4111-8111-111111111111', {
        signal: controller.signal,
      }),
      fetchPlatformAuditLogs({ limit: 50, offset: 0 }, { signal: controller.signal }),
    ];

    controller.abort();

    for (const promise of promises) {
      await assert.rejects(() => promise, (err: unknown) => isAbortError(err));
    }
    assert.equal(unauthorizedCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setUnauthorizedHandler(null);
  }
});

test('stale async responses do not overwrite newer results when sequence guard is applied', async () => {
  let activeSeq = 0;
  let state = 'initial';

  async function runGuarded(delayMs: number, value: string) {
    const seq = ++activeSeq;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (seq === activeSeq) {
      state = value;
    }
  }

  const older = runGuarded(30, 'stale');
  const newer = runGuarded(5, 'fresh');

  await Promise.all([older, newer]);
  assert.equal(state, 'fresh');
});
