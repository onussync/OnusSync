// Desktop collapsible sidebar against mocked APIs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, baseUrl } from './helpers/dashboardFixture.mjs';

const width = (page) => page.locator('.app-shell__sidebar').evaluate((el) => el.getBoundingClientRect().width);

test('desktop sidebar collapses to icons, keeps link names, and remembers the choice', async (t) => {
  const { page } = await fixture(t);
  await page.goto(`${baseUrl}/`);
  const collapse = page.getByRole('button', { name: 'Collapse sidebar', exact: true });
  await collapse.waitFor();
  assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
  assert.ok((await width(page)) > 200);

  await collapse.click();
  await page.waitForFunction(() => document.querySelector('.app-shell__sidebar').getBoundingClientRect().width < 100);
  const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  assert.equal(await expand.getAttribute('aria-expanded'), 'false');

  // Icon-only links still have accessible names and tooltips, and navigation works.
  const locations = page.getByRole('link', { name: 'Locations', exact: true });
  assert.equal(await locations.getAttribute('title'), 'Locations');
  await locations.click();
  await page.waitForURL(`${baseUrl}/locations`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await page.reload();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).waitFor();
  assert.ok((await width(page)) < 100, 'collapsed state survives reload');

  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.app-shell__sidebar').getBoundingClientRect().width > 200);
  assert.equal(await page.getByRole('link', { name: 'Locations', exact: true }).getAttribute('title'), null);
  await page.locator('#workspace-switcher-select').waitFor({ state: 'visible' });
});

test('collapse control is hidden on small screens and a saved collapse does not affect the drawer', async (t) => {
  const { page } = await fixture(t);
  await page.addInitScript(() => localStorage.setItem('onussync_dashboard_sidebar_collapsed', 'true'));
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`${baseUrl}/`);
  await page.getByRole('button', { name: 'Open navigation menu', exact: true }).click();
  await page.getByRole('link', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Expand sidebar', exact: true }).isVisible(), false);
  await page.locator('.app-shell__sidebar').getByText('Locations', { exact: true }).waitFor({ state: 'visible' });
  await page.locator('#workspace-switcher-select').waitFor({ state: 'visible' });
});
