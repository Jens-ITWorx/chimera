'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;
const ok = (route, result) => route.fulfill({ json: { ok: true, result } });
const failed = route => route.fulfill({ status: 500, json: { error: 'Fixture unavailable' } });

test('distinguishes failed activation from unsaved activation and ignores late locale data', async ({ fixture, page }) => {
  await fixture.authenticate();
  let language = 'en', rejectLoad = true, rejectSave = true, pause;
  const writes = [];
  await page.route(command('settings:get'), route => ok(route, { language }));
  await page.route(command('settings:set'), route => {
    const [patch] = route.request().postDataJSON().args;
    writes.push(patch.language);
    if (rejectSave) return failed(route);
    language = patch.language;
    return ok(route, true);
  });
  await page.route(command('lang:load'), async route => {
    const [locale] = route.request().postDataJSON().args;
    if (locale !== 'nl') return route.continue();
    if (rejectLoad) return failed(route);
    if (pause) await pause.promise;
    return route.continue();
  });
  await page.goto(fixture.baseURL + '/#/settings/general');
  const picker = page.locator('#s-language');
  const info = page.locator('#sb-msg');
  await picker.selectOption('nl');
  await expect(info).toContainText('Could not load that language');
  await expect(picker).toHaveValue('en');
  expect(writes).toHaveLength(0);
  rejectLoad = false;
  await picker.selectOption('nl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(info).toContainText('voorlopig actief');
  await expect(picker).toHaveValue('nl');
  expect(language).toBe('en');
  rejectSave = false;
  await page.locator('#settings-save-retry').click();
  await expect.poll(() => language).toBe('nl');
  await expect(page.locator('#settings-save-status')).toHaveAttribute('data-state', 'saved');
  await picker.selectOption('en');
  await expect.poll(() => language).toBe('en');
  pause = Promise.withResolvers();
  try {
    const delayed = page.waitForRequest(command('lang:load'));
    await picker.selectOption('nl');
    await delayed;
    await picker.selectOption('en');
    const completed = page.waitForResponse(command('lang:load'));
    pause.resolve();
    await completed;
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(picker).toHaveValue('en');
    expect(writes.filter(value => value === 'nl')).toHaveLength(2);
  } finally { pause.resolve(); }
});

const romKeys = ['title', 'description', 'system', 'emulator', 'place', 'search', 'selectAll', 'copy', 'copyCount', 'noGames'];
const missingRomKeys = page => page.evaluate(async keys => {
  const response = await window.pork.langLoad('nl');
  return keys.filter(key => !Object.hasOwn(response.strings, `ecosystem.roms.${key}`));
}, romKeys);

test('ROMs update visible labels, selection and focus while a list response is delayed', async ({ fixture, page }) => {
  await fixture.authenticate();
  const gate = Promise.withResolvers();
  await page.route(command('roms:library'), route => ok(route, { available: true, systems: [{ id: 'fixture', label: 'Fixture system', count: 1 }] }));
  await page.route(command('roms:targets'), route => ok(route, { emulators: [{ id: 'folder', name: 'Fixture emulator', places: [{ id: 'internal', path: '/fixture' }] }] }));
  await page.route(command('roms:present'), route => ok(route, { names: [] }));
  await page.route(command('roms:games'), async route => {
    await gate.promise;
    return ok(route, { items: [{ name: 'Fixture ROM', size: 42, files: ['fixture.rom'] }] });
  });
  try {
    await page.goto(fixture.baseURL + '/#/payloads/roms');
    const roms = page.locator('#rom-library');
    await expect(roms.getByRole('searchbox', { name: 'Search' })).toBeVisible();
    expect(await missingRomKeys(page)).toEqual([]);
    await page.evaluate(() => window.i18n.load('nl'));
    gate.resolve();
    const search = roms.getByRole('searchbox', { name: 'Zoeken' });
    await search.fill('Fixture');
    const choice = roms.getByRole('checkbox', { name: /Fixture ROM/ });
    await choice.check();
    await choice.focus();
    await expect(roms.locator('[data-rom-action="copy"]')).toContainText(/kopi[eë]ren/i);
    await page.evaluate(() => window.i18n.load('en'));
    await expect(choice).toBeChecked();
    await expect(choice).toBeFocused();
    await expect(roms.getByRole('searchbox', { name: 'Search' })).toHaveValue('Fixture');
    await expect(roms.locator('[data-rom-action="copy"]')).toContainText('Copy');
    await roms.getByRole('searchbox', { name: 'Search' }).fill('missing');
    await expect(roms.getByText('No games found for this system.')).toBeVisible();
  } finally { gate.resolve(); }
});

test('library, modal, jobs and section errors reflect the active language', async ({ fixture, page }) => {
  await fixture.authenticate();
  const responses = {
    'db:backups:list': [], 'package-recipes:list': { packageSets: [], recipes: [] },
    'ps5-native-packages:folder-sources': [], 'backporks:entries': [],
    'activity:list': { items: [{ id: 'job', kind: 'build', state: 'running', actions: [], title: 'Fixture job' }] },
  };
  for (const [name, value] of Object.entries(responses)) await page.route(command(name), route => ok(route, value));
  await page.route(command('ecosystem:health:latest'), failed);
  await page.goto(fixture.baseURL + '/#/library/games');
  const card = page.locator('.game-card[data-id="PPSA22002"] .game-card-art');
  await card.click({ position: { x: 12, y: 12 } });
  const modal = page.locator('#modal-overlay');
  await expect(modal.getByRole('button', { name: 'Open Media Library' })).toBeVisible();
  await page.evaluate(() => window.i18n.load('nl'));
  await expect(modal.getByRole('button', { name: 'Mediabibliotheek openen' })).toBeVisible();
  await expect(modal.getByText(/PPSA22002/).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#chimera-jobs-open').click();
  const drawer = page.locator('#chimera-jobs-drawer');
  await expect(drawer.getByText('Bezig', { exact: true })).toBeVisible();
  await expect(drawer.getByText(/De PS5-status kon niet worden geladen/)).toBeVisible();
  await page.evaluate(() => window.i18n.load('en'));
  await expect(drawer.getByText('Busy', { exact: true })).toBeVisible();
  await expect(drawer.getByText(/Health status could not load/)).toBeVisible();
  await page.keyboard.press('Escape');

  const searchGate = Promise.withResolvers();
  await page.route(command('library:titles:list'), async route => {
    if (route.request().postDataJSON().args[0].limit !== 24) return route.continue();
    await searchGate.promise;
    return ok(route, { items: [] });
  });
  try {
    await page.locator('#chimera-command-open').click();
    await page.locator('#chimera-command-input').fill('zzzfixture');
    await expect(page.locator('#chimera-command-status')).toContainText('searching games');
    await page.evaluate(() => window.i18n.load('nl'));
    await expect(page.locator('#chimera-command-status')).toContainText('games doorzoeken');
    searchGate.resolve();
    await expect(page.locator('#chimera-command-status')).toContainText('Geen overeenkomsten gevonden.');
    await expect(page.locator('#chimera-command-input')).toBeFocused();
  } finally { searchGate.resolve(); }
});

test('ROM key coverage checks the native catalog even when display falls back to English', async ({ fixture, page }) => {
  const key = 'ecosystem.roms.place';
  await fixture.authenticate();
  await page.route(command('lang:load'), async route => {
    if (route.request().postDataJSON().args[0] !== 'nl') return route.continue();
    const response = await route.fetch();
    const packet = await response.json();
    delete packet.result.strings[key];
    await route.fulfill({ response, json: packet });
  });
  await page.goto(fixture.baseURL + '/#/home');
  await page.evaluate(() => window.i18n.load('nl'));
  expect(await page.evaluate(key => window.t(key), key)).toBe('Put them on');
  expect(await missingRomKeys(page)).toEqual(['place']);
});
