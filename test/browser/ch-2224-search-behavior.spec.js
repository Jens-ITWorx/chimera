'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;

test('ten quick keystrokes use one backend request and cached queries reuse the answer', async ({ fixture, page }) => {
  await fixture.authenticate();
  const searches = [];
  await page.route(command('library:titles:list'), route => {
    const [filter] = route.request().postDataJSON().args;
    if (filter.limit !== 24) return route.continue();
    searches.push(filter.search);
    if (filter.search === 'unavailable') return route.fulfill({ status: 500, json: { error: 'Fixture unavailable' } });
    return route.fulfill({ json: { ok: true, result: { items: [] } } });
  });
  await page.goto(fixture.baseURL + '/#/home');
  await page.locator('#chimera-command-open').click();
  const search = page.getByRole('combobox', { name: 'Search Chimera' });
  const status = page.locator('#chimera-command-status');
  await search.pressSequentially('1234567890', { delay: 6 });
  await expect(status).toHaveText('No matches found.');
  expect(searches).toEqual(['1234567890']);
  await search.fill('1');
  await expect(status).toContainText('type 1 more');
  await search.fill('1234567890');
  await expect(status).toHaveText('No matches found.');
  expect(searches).toHaveLength(1);
  await search.fill('closed before debounce');
  await page.keyboard.press('Escape');
  await page.locator('#chimera-command-open').click();
  await expect(search).toBeEmpty();
  await search.fill('unavailable');
  await expect(status).toContainText('Game search is currently unavailable');
  expect(searches).toEqual(['1234567890', 'unavailable']);
  await expect(search).not.toHaveAttribute('aria-activedescendant', /./);
});

test('Dutch Settings search finds visible storage from Setup and restores the category', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.route(command('settings:get'), route => route.fulfill({ json: { ok: true, result: { language: 'nl' } } }));
  await page.goto(fixture.baseURL + '/#/settings/general');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  const search = page.locator('#chimera-settings-search');
  const setup = page.locator('button[data-settings-category="setup"]');
  const folders = page.locator('#settings-remote-paths-card');
  await expect(setup).toHaveAttribute('aria-selected', 'true');
  await expect(folders).toBeHidden();
  await search.fill('Gamemappen op de PS5');
  await expect(folders).toBeVisible();
  await expect(folders.getByText('Opslag', { exact: true })).toBeVisible();
  await expect(page.locator('#chimera-settings-filter-status')).toContainText('Alle categorieën');
  await search.fill('Cheats');
  await expect(page.locator('#btn-browse-cheats-remote')).toBeHidden();
  await page.locator('#chimera-settings-clear').click();
  await expect(setup).toHaveAttribute('aria-selected', 'true');
  await expect(folders).toBeHidden();
  await expect(search).toBeFocused();
});

test('identical pending queries share a request until the console profile changes', async ({ fixture, page }) => {
  await fixture.authenticate();
  const original = Promise.withResolvers();
  let reads = 0;
  await page.route(command('library:titles:list'), async route => {
    const [filter] = route.request().postDataJSON().args;
    if (filter.limit !== 24) return route.continue();
    const first = ++reads === 1;
    if (first) await original.promise;
    return route.fulfill({ json: { ok: true, result: { items: [
      { id: first ? 1 : 2, game_id: first ? 'PPSA22002' : 'PPSA22018', title: first ? 'Atlas original' : 'Atlas replacement' },
    ] } } });
  });
  try {
    await page.goto(fixture.baseURL + '/#/home');
    await page.locator('#chimera-command-open').click();
    const search = page.locator('#chimera-command-input');
    await search.fill('atlas');
    await expect.poll(() => reads).toBe(1);
    await search.clear();
    await search.fill('atlas');
    await page.waitForTimeout(240);
    expect(reads).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('chimera:console-profile-changed')));
    await expect(page.getByRole('option', { name: /Atlas replacement/ })).toBeVisible();
    expect(reads).toBe(2);
    original.resolve();
    await expect(page.getByRole('option', { name: /Atlas replacement/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /Atlas original/ })).toHaveCount(0);
  } finally { original.resolve(); }
});
