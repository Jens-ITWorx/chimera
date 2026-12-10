'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;
const ok = (route, result) => route.fulfill({ json: { ok: true, result } });

test('keyboard activation opens the same title from the grid and table and returns focus', async ({ fixture, page }) => {
  await fixture.authenticate();
  for (const [name, result] of Object.entries({
    'db:backups:list': [], 'package-recipes:list': { packageSets: [], recipes: [] },
    'ps5-native-packages:folder-sources': [], 'backporks:entries': [],
  })) await page.route(command(name), route => ok(route, result));
  const details = page.getByRole('button', { name: 'Open details for Atlas of Echoes' });
  const modal = page.locator('#modal-overlay');
  await page.goto(fixture.baseURL + '/#/library/games');
  await details.focus();
  await page.keyboard.press('Enter');
  await expect(modal).toBeVisible();
  await expect(modal.locator('#modal-title')).toHaveText('Atlas of Echoes');
  await page.keyboard.press('Escape');
  await expect(details).toBeFocused();
  await page.getByRole('button', { name: 'Details table' }).click();
  await details.focus();
  await page.keyboard.press('Space');
  await expect(modal).toBeVisible();
  await expect(modal.locator('#modal-subtitle')).toContainText('PPSA22002');
  await page.keyboard.press('Escape');
  await expect(details).toBeFocused();
  await page.evaluate(() => window.i18n.load('nl'));
  await expect(page.getByRole('button', { name: 'Details openen voor Atlas of Echoes' })).toBeVisible();
});

test('combobox options, active descendant and keyboard navigation stay in sync', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/home');
  const opener = page.locator('#chimera-command-open');
  await opener.click();
  const input = page.getByRole('combobox', { name: 'Search Chimera' });
  const options = page.getByRole('listbox').getByRole('option');
  const activeId = () => input.getAttribute('aria-activedescendant');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('aria-controls', 'chimera-command-results');
  await expect(input).toHaveAttribute('aria-expanded', 'true');
  const first = await options.first().getAttribute('id');
  const last = await options.last().getAttribute('id');
  expect(await activeId()).toBe(first);
  await page.keyboard.press('ArrowUp');
  expect(await activeId()).toBe(last);
  await page.keyboard.press('ArrowDown');
  expect(await activeId()).toBe(first);
  const delay = Promise.withResolvers();
  await page.route(command('library:titles:list'), async route => {
    if (route.request().postDataJSON().args[0].limit !== 24) return route.continue();
    await delay.promise;
    return route.continue();
  });
  try {
    await input.fill('zzzzfixture');
    await expect(input).not.toHaveAttribute('aria-activedescendant', /./);
    await expect(input).toHaveAttribute('aria-expanded', 'false');
    delay.resolve();
    await expect(page.locator('#chimera-command-status')).toContainText('No matches found');
    await page.locator('#chimera-command-clear').click();
    await expect(input).toBeFocused();
    expect(await activeId()).toBe(first);
    await input.fill('My games');
    const selected = page.getByRole('option', { selected: true });
    await expect(selected).toContainText('My games');
    expect(await activeId()).toBe(await selected.getAttribute('id'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/library\/games$/);
    await opener.click();
    await expect(page.locator('#chimera-command-recent').getByRole('button', { name: 'My games' })).toBeVisible();
    await expect(options.getByText('My games', { exact: true })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  } finally { delay.resolve(); }
});
