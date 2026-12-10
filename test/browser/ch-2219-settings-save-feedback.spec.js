'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;

test('keeps a rejected folder removal as a draft and retries only that setting', async ({ fixture, page }) => {
  await fixture.authenticate();
  const settings = { language: 'en', remoteGamePaths: [{ label: 'Fixture folder', path: '/fixture' }] };
  const requests = [];
  await page.route(command('settings:get'), route => route.fulfill({ json: { ok: true, result: settings } }));
  await page.route(command('settings:set'), route => {
    const [patch] = route.request().postDataJSON().args;
    requests.push(patch);
    if (requests.length === 1) return route.fulfill({ status: 500, json: { error: 'Fixture offline' } });
    Object.assign(settings, patch);
    return route.fulfill({ json: { ok: true, result: true } });
  });
  await page.goto(fixture.baseURL + '/#/settings/general');
  const status = page.locator('#settings-save-status');
  await expect(status).toHaveAttribute('data-state', 'ready');
  await page.locator('button[data-settings-category="storage"]').click();
  const folders = page.locator('#settings-remote-paths-list');
  await expect(folders).toContainText('Fixture folder');
  await folders.locator('.btn-remote-path-remove').click();
  await page.locator('#confirm-ok').click();
  await expect(status).toHaveAttribute('data-state', 'error');
  await expect(folders).not.toContainText('Fixture folder');
  expect(settings.remoteGamePaths).toHaveLength(1);
  await page.locator('button[data-settings-category="setup"]').click();
  await page.locator('#s-interface-density').selectOption('compact');
  await expect.poll(() => settings.interfaceDensity).toBe('compact');
  await expect(status).toHaveAttribute('data-state', 'error');
  await page.locator('button[data-settings-category="integrations"]').click();
  await page.locator('#s-media-psn-done').uncheck();
  await expect.poll(() => settings.mediaPsNotifyDiscordDone).toBe(false);
  await page.locator('#settings-save-retry').click();
  await expect(status).toHaveAttribute('data-state', 'saved');
  expect(requests).toEqual([{ remoteGamePaths: [] }, { interfaceDensity: 'compact' }, { mediaPsNotifyDiscordDone: false }, { remoteGamePaths: [] }]);
  await page.reload();
  await expect(status).toHaveAttribute('data-state', 'ready');
  await page.locator('button[data-settings-category="storage"]').click();
  await expect(folders).not.toContainText('Fixture folder');
});
