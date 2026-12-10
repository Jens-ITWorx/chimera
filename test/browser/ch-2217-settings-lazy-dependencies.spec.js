'use strict';
const { expect, test } = require('./helpers/fixtures');

const settings = '/#/settings/general';
const media = '/#/library/media';
const reply = (route, result) => route.fulfill({ json: { ok: true, result } });
const command = (name) => `**/api/commands/${encodeURIComponent(name)}`;

test('cheat folder picker loads on demand and recovers from a failed module load', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.route(command('settings:get'), (route) => reply(route, { language: 'nl', autoConnect: false }));
  await page.route(command('session:expert-mode'), (route) => reply(route, { enabled: true }));
  await page.route(command('ftp:list-dir'), (route) => reply(route, [{ name: 'Fixture cheats', isDir: true }]));
  let moduleReads = 0;
  const moduleURL = '**/modules/ftpbrowser.js';
  await page.route(moduleURL, (route) => ++moduleReads === 1 ? route.abort() : route.continue());
  await page.goto(fixture.baseURL + settings);
  await expect(page.locator('#settings-save-status')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await page.locator('#chimera-expert-mode').check();
  await expect(page.locator('body')).toHaveClass(/chimera-expert-mode/);
  await page.getByRole('tab', { name: /Console/ }).click();
  const browse = page.locator('#btn-browse-cheats-remote');
  await browse.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => [typeof openFtpBrowser, typeof renderMediaGrid])).toEqual(['undefined', 'undefined']);
  await browse.click();
  await expect(page.getByText('De mapkiezer kon niet worden geopend.', { exact: false }).first()).toBeVisible();
  await expect(browse).toBeEnabled();
  const lists = [];
  page.on('request', (request) => {
    if (request.url().endsWith(encodeURIComponent('ftp:list-dir'))) lists.push(request);
  });
  await browse.evaluate((button) => { button.click(); button.click(); });
  const picker = page.locator('#ftp-browser');
  await expect(picker.getByText('Fixture cheats')).toBeVisible();
  expect(lists).toHaveLength(1);
  expect(moduleReads).toBe(2);
  await picker.getByText('Fixture cheats').click();
  await page.locator('#ftp-browser-select').click();
  await expect(page.locator('#s-cheats-remote')).toHaveValue(/Fixture cheats$/);
  await browse.click();
  await expect(picker).toBeVisible();
  expect(moduleReads).toBe(2);
  await page.locator('#ftp-browser-cancel').click();
});

test('time format saves in cold Settings and updates already loaded Media', async ({ fixture, page }) => {
  await fixture.authenticate();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let timeFormat = '12h';
  await page.route(command('settings:get'), (route) => reply(route, { language: 'en', autoConnect: false, timeFormat }));
  await page.route(command('settings:set'), (route) => {
    timeFormat = route.request().postDataJSON().args[0].timeFormat ?? timeFormat;
    return reply(route, true);
  });
  const stamp = await page.evaluate(() => new Date(2026, 0, 5, 13, 30).getTime());
  await page.route(command('media:catalog'), (route) => reply(route, { scannedAt: stamp, items: [
    { type: 'screenshot', game_id: 'PPSA12345', filename: 'Fixture.jpg', remotePath: '/fixture/Fixture.jpg', size: 1024, capturedAt: stamp },
  ] }));
  await page.goto(fixture.baseURL + settings);
  const format = page.locator('#s-time-format');
  const saved = page.locator('#settings-save-status');
  await expect(saved).toHaveAttribute('data-state', 'ready');
  await expect(format).toHaveValue('12h');
  expect(await page.evaluate(() => [typeof renderMediaGrid, typeof openFtpBrowser])).toEqual(['undefined', 'undefined']);
  await format.selectOption('24h');
  await expect(saved).toHaveText('Changes saved.');
  await page.reload();
  await expect(saved).toHaveAttribute('data-state', 'ready');
  await expect(format).toHaveValue('24h');
  await page.evaluate((hash) => { location.hash = hash; }, media.slice(2));
  await expect(page.locator('.media-card-date')).toContainText('13:30');
  await page.evaluate((hash) => { location.hash = hash; }, settings.slice(2));
  await expect(saved).toHaveAttribute('data-state', 'ready');
  await format.selectOption('12h');
  await expect(saved).toHaveText('Changes saved.');
  await expect(page.locator('.media-card-date')).toContainText('1:30 PM');
  await page.evaluate((hash) => { location.hash = hash; }, media.slice(2));
  await expect(page.locator('.media-card-date')).toContainText('1:30 PM');
  expect(errors).toEqual([]);
});
