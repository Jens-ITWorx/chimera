'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;
const ok = (route, result) => route.fulfill({ json: { ok: true, result } });
const error = route => route.fulfill({ status: 500, json: { error: 'Synthetic dashboard failure' } });

test('Home shows errors, keeps stale counts and recovers in English and Dutch', async ({ fixture, page }) => {
  await fixture.authenticate();
  let current = 'cold';
  await page.route(command('db:stats'), route => current === 'cold' || current === 'stale' ? error(route)
    : ok(route, { totalGames: 24, installed: 4, backedUp: 3, totalBackups: 1 }));
  await page.route(command('games:catalog-health'), route => current === 'partial' ? error(route) : ok(route, { complete: 17, missing: 7 }));
  await page.goto(fixture.baseURL + '/#/home');
  const status = page.locator('#home-load-status');
  const retry = page.locator('#home-load-retry');
  await expect(status).toHaveAttribute('data-state', 'error');
  await expect(status).toContainText('Home could not load');
  await expect(page.locator('#home-next-action')).toBeHidden();
  await retry.click();
  await expect(status).toHaveAttribute('data-state', 'error');
  current = 'partial';
  await retry.click();
  await expect(status).toHaveAttribute('data-state', 'partial');
  await expect(page.locator('#home-library-status')).toContainText('24');
  current = 'ready';
  await retry.click();
  await expect(status).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('#home-library-status')).toContainText('17/24');
  await page.evaluate(() => window.i18n.load('nl'));
  current = 'stale';
  await expect(retry).toHaveText('Vernieuwen');
  await retry.click();
  await expect(status).toHaveAttribute('data-state', 'stale');
  await expect(status).toContainText('Laatst bijgewerkt');
  await expect(page.locator('#home-library-status')).toContainText('17/24');
  current = 'ready';
  await retry.click();
  await expect(status).toHaveAttribute('data-state', 'ready');
});
