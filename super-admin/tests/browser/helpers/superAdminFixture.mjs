import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';

const DEFAULT_PORT = 4174;
const PREVIEW_URL = process.env.SUPER_ADMIN_TEST_URL || `http://127.0.0.1:${DEFAULT_PORT}`;

function resolvePlaywrightModulePath() {
  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    return process.env.PLAYWRIGHT_MODULE_PATH;
  }
  const npxRoot = join(homedir(), '.npm', '_npx');
  if (existsSync(npxRoot)) {
    for (const dir of readdirSync(npxRoot)) {
      const candidate = join(npxRoot, dir, 'node_modules', 'playwright-core', 'index.mjs');
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  throw new Error('Set PLAYWRIGHT_MODULE_PATH to an existing playwright-core/index.mjs module.');
}

function resolveChromiumExecutablePath() {
  if (process.env.CHROMIUM_EXECUTABLE_PATH) {
    return process.env.CHROMIUM_EXECUTABLE_PATH;
  }
  const msPlaywrightRoot = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(msPlaywrightRoot)) {
    for (const dir of readdirSync(msPlaywrightRoot)) {
      if (dir.startsWith('chromium-')) {
        const candidate = join(msPlaywrightRoot, dir, 'chrome-linux64', 'chrome');
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  throw new Error('Set CHROMIUM_EXECUTABLE_PATH to an existing Chromium executable.');
}

async function waitForServer(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return;
      }
    } catch {
      // Server not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

let browser;
let previewProcess;

before(async () => {
  const playwrightPath = resolvePlaywrightModulePath();
  const executablePath = resolveChromiumExecutablePath();

  if (!process.env.SUPER_ADMIN_TEST_URL) {
    previewProcess = spawn(
      'npx',
      ['vite', 'preview', '--host', '127.0.0.1', '--port', String(DEFAULT_PORT), '--strictPort'],
      {
        cwd: new URL('../../../', import.meta.url).pathname,
        stdio: 'ignore',
      },
    );
    await waitForServer(PREVIEW_URL);
  }

  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  browser = await chromium.launch({ executablePath, headless: true });
});

after(async () => {
  await browser?.close();
  if (previewProcess && !previewProcess.killed) {
    previewProcess.kill('SIGTERM');
  }
});

export const TEST_ADMIN_SESSION = {
  user: {
    id: 'admin-user-1',
    email: 'platform-admin@onussync.test',
    displayName: 'Platform Operator',
  },
  platformAdmin: {
    id: 'pa-1',
    userId: 'admin-user-1',
    status: 'active',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  session: {
    expiresAt: '2099-01-01T00:00:00.000Z',
    csrfToken: 'test-csrf-token-123',
  },
};

export async function createSuperAdminFixture(t, { authenticated = true, api } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  t.after(() => context.close());

  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  t.after(() => assert.deepEqual(pageErrors, [], 'Expected zero uncaught browser page errors'));

  let isAuthenticated = authenticated;
  const requests = [];

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1', '');
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : undefined;

    requests.push({
      path,
      search: url.search,
      query: Object.fromEntries(url.searchParams.entries()),
      method,
      csrf: request.headers()['x-csrf-token'] ?? null,
      body,
    });

    let fulfilled = false;
    const send = (payload, status = 200) => {
      fulfilled = true;
      return route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    };

    if (api) {
      const handled = await api({
        route,
        path,
        query: Object.fromEntries(url.searchParams.entries()),
        method,
        body,
        send,
        setAuthenticated: (next) => {
          isAuthenticated = next;
        },
      });
      if (handled !== undefined || fulfilled) {
        return handled;
      }
    }

    if (path === '/platform/auth/me') {
      if (!isAuthenticated) {
        return send(
          { error: { code: 'AUTHENTICATION_REQUIRED', message: 'Not authenticated' } },
          401,
        );
      }
      return send(TEST_ADMIN_SESSION);
    }

    if (path === '/platform/auth/login' && method === 'POST') {
      isAuthenticated = true;
      return send(TEST_ADMIN_SESSION);
    }

    if (path === '/platform/auth/logout' && method === 'POST') {
      isAuthenticated = false;
      return send({ status: 'ok' });
    }

    if (path === '/platform/overview') {
      return send({
        status: 'ok',
        timestamp: '2026-12-01T10:00:00.000Z',
        uptimeSeconds: 3661,
        dependencies: {
          database: { status: 'ready', latencyMs: 4 },
          redis: { status: 'ready' },
        },
        usage: {
          tenants: { total: 12, active: 10, suspended: 2 },
          users: { total: 48, platformAdminsActive: 2 },
          resources: {
            locations: 18,
            assistants: 14,
            documents: 95,
            conversations: 340,
            leads: 52,
            bookings: 21,
          },
        },
      });
    }

    if (path === '/platform/tenants') {
      return send({ tenants: [], pagination: { total: 0, limit: 50, offset: 0 } });
    }

    if (path === '/platform/audit-logs') {
      return send({ auditLogs: [], pagination: { total: 0, limit: 50, offset: 0 } });
    }

    return send({ error: { code: 'NOT_FOUND', message: `Unmocked route: ${path}` } }, 404);
  });

  await page.goto(PREVIEW_URL, { waitUntil: 'networkidle' });
  return { page, requests, url: PREVIEW_URL };
}

