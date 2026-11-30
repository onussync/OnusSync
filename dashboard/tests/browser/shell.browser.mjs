// Step 11.01 application-shell keyboard and navigation regressions (mocked API).
// Requires PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH; see dashboardFixture.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { baseUrl, fixture } from './helpers/dashboardFixture.mjs';

const brand = JSON.parse(readFileSync(new URL('../../../packages/branding/branding.json', import.meta.url), 'utf8'));
const activeId = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
const isFocusable = (locator) => locator.evaluate((element) => {
  element.focus();
  return document.activeElement === element;
});

test('first Tab reaches the skip link and activating it focuses main content', async (t) => {
  const { page } = await fixture(t);
  await page.goto(`${baseUrl}/locations`);
  await page.getByRole('heading', { level: 1, name: 'Locations' }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to content');
  await page.keyboard.press('Enter');
  assert.equal(await activeId(page), 'main-content');
});

test('page heading, document title and active link come from one route config', async (t) => {
  const { page } = await fixture(t);
  for (const [path, label] of [['/conversations', 'Playground & Inbox'], ['/assistants', 'Assistants'], ['/', 'Overview']]) {
    await page.goto(`${baseUrl}${path}`);
    await page.getByRole('heading', { level: 1, name: label, exact: true }).waitFor();
    assert.equal(await page.title(), `${label} · ${brand.productName}`);
    const nav = page.getByRole('navigation', { name: 'Dashboard navigation' });
    assert.equal(await nav.getByRole('link', { name: label, exact: true }).getAttribute('aria-current'), 'page');
    assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
    assert.equal(await page.getByRole('main').getAttribute('aria-labelledby'), 'app-shell-page-title');
  }
});

test('keyboard navigation moves focus to the new page without reloading the shell', async (t) => {
  const { page } = await fixture(t);
  await page.goto(`${baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Overview' }).waitFor();
  assert.notEqual(await activeId(page), 'main-content', 'initial load must not steal focus');
  await page.evaluate(() => { window.__shellMarker = true; });
  const link = page.getByRole('navigation', { name: 'Dashboard navigation' }).getByRole('link', { name: 'Locations', exact: true });
  await link.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { level: 1, name: 'Locations' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'main-content');
  assert.equal(await page.evaluate(() => window.__shellMarker), true, 'client-side navigation, no reload');
});

test('mobile drawer: hidden links are not focusable, focus moves in and returns, page behind is inert', async (t) => {
  const { page } = await fixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/locations`);
  await page.getByRole('heading', { level: 1, name: 'Locations' }).waitFor();
  // DOM locator on purpose: a hidden drawer link is (correctly) absent from the accessibility tree.
  const overview = page.locator('.app-shell__sidebar a.app-shell__nav-link[href="/"]');
  assert.equal(await isFocusable(overview), false, 'closed drawer links must leave the tab order');

  const menu = page.getByRole('button', { name: 'Open navigation menu', exact: true });
  assert.equal(await menu.getAttribute('aria-controls'), 'app-shell-sidebar');
  await menu.focus();
  await page.keyboard.press('Enter');
  assert.equal(await menu.getAttribute('aria-expanded'), 'true');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Close navigation menu');
  assert.equal(await page.locator('.app-shell__main-column').evaluate((element) => element.inert), true);

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open navigation menu');
  assert.equal(await page.locator('.app-shell__main-column').evaluate((element) => element.inert), false);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-shell__sidebar')).visibility === 'hidden');
  assert.equal(await isFocusable(overview), false);

  await menu.click();
  await overview.waitFor({ state: 'visible' });
  await overview.click();
  await page.getByRole('heading', { level: 1, name: 'Overview' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'main-content');
  assert.equal(await menu.getAttribute('aria-expanded'), 'false');
});

test('drawer left open closes itself when the viewport becomes desktop width', async (t) => {
  const { page } = await fixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/locations`);
  await page.getByRole('button', { name: 'Open navigation menu', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.querySelector('.app-shell__main-column')?.inert === false);
  const locations = page.getByRole('navigation', { name: 'Dashboard navigation' }).getByRole('link', { name: 'Locations', exact: true });
  assert.equal(await isFocusable(locations), true, 'desktop sidebar stays keyboard reachable');
});

test('index.html title is generated from the shared branding package', async () => {
  const html = await (await fetch(`${baseUrl}/`)).text();
  assert.match(html, new RegExp(`<title>${brand.productName} Dashboard</title>`));
  assert.doesNotMatch(html, /%BRAND/);
});
