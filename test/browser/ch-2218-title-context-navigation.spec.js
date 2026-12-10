'use strict';
const { expect, test } = require('./helpers/fixtures');

const titleId = 'PPSA22002';
const otherTitleId = 'PPSA22018';
const command = (name) => `**/api/commands/${encodeURIComponent(name)}`;

async function fixtureCommands(page, entries) {
  for (const [name, result] of Object.entries(entries)) {
    await page.route(command(name), (route) => route.fulfill({ json: { ok: true, result } }));
  }
}

test('opens empty Saves and Media destinations with the selected title and returns to a filtered library', async ({ fixture, page }) => {
  await fixture.authenticate();
  await fixtureCommands(page, {
    'db:backups:list': [], 'package-recipes:list': { packageSets: [], recipes: [] }, 'ps5-native-packages:folder-sources': [],
    'backporks:entries': [], 'ecosystem:saves:list': [], 'media:catalog': { items: [] },
  });
  await page.goto(fixture.baseURL + '/#/library/games');
  const filter = page.getByRole('searchbox', { name: 'Search games' });
  await expect(page.locator('#chimera-route-refresh')).toBeEnabled();
  await filter.fill('Atlas');
  const card = page.locator(`.game-card[data-id="${titleId}"]`);
  const modal = page.locator('#modal-overlay');
  const routeTitle = page.locator('#chimera-route-title');
  await expect(page.locator('#games-request-status')).toBeHidden();
  await expect(card).toBeVisible();
  await card.locator('.game-card-art').click({ position: { x: 12, y: 12 } });
  await expect(modal).toBeVisible();
  await modal.locator('#modal-tab-saves').click();
  const saves = modal.getByRole('button', { name: 'Open Save Vault' });
  await saves.evaluate((button) => { button.click(); button.click(); });
  await expect(page).toHaveURL(/#\/protection\/saves$/);
  await expect(modal).toBeHidden();
  await expect(page.locator('#ecosystem-save-vault')).toContainText(titleId);
  await expect(routeTitle).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/#\/library\/games$/);
  await expect(filter).toHaveValue('Atlas');
  await expect(card.locator('[data-game-detail]')).toBeFocused();
  await card.locator('[data-game-detail]').press('Enter');
  await modal.getByRole('button', { name: 'Open Media Library' }).click();
  await expect(page).toHaveURL(/#\/library\/media$/);
  await expect(modal).toBeHidden();
  await expect(page.locator('#media-search')).toHaveValue(titleId);
});

test('two titles open exact Trophy and Package views, with a clear empty result', async ({ fixture, page }) => {
  await fixture.authenticate();
  await fixtureCommands(page, {
    'settings:get': { language: 'nl', autoConnect: false }, 'session:expert-mode': { enabled: true },
    'db:backups:list': [], 'package-recipes:list': { packageSets: [], recipes: [] }, 'ps5-native-packages:folder-sources': [], 'backporks:entries': [],
    'trophy:installed-titles': { available: true, items: [{ titleId, title: 'Atlas of Echoes', platform: 'PS5' }] },
    'package-catalog:list': { sets: [{ title: { id: 1, externalTitleId: titleId, name: 'Atlas of Echoes' }, label: 'Atlas package', components: [], recipes: [] }], stats: {} },
  });
  await page.route(command('library:titles:list'), async (route) => {
    const [filter] = route.request().postDataJSON().args;
    const next = await route.fetch();
    const packet = await next.json();
    if (filter.installed) return route.fulfill({ response: next });
    const source = packet.result.items[0];
    if (!source) {
      if (filter.search !== otherTitleId) return route.fulfill({ response: next });
      const list = await route.fetch({ postData: { args: [{ ...filter, search: titleId }] } });
      const { result } = await list.json();
      packet.result.items = result.items;
    }
    const item = packet.result.items[0];
    const alternate = { ...item, id: 2, game_id: otherTitleId, externalTitleId: otherTitleId, name: 'Other fixture', title: 'Other fixture' };
    if (!filter.search) packet.result.items.push(alternate);
    if (filter.search === otherTitleId) packet.result.items = [alternate];
    return route.fulfill({ response: next, json: packet });
  });
  await page.goto(fixture.baseURL + '/#/library/games');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await page.locator('#chimera-expert-mode').check();
  const modal = page.locator('#modal-overlay');
  await page.locator(`.game-card[data-id="${titleId}"] .game-card-art`).click({ position: { x: 12, y: 12 } });
  await modal.locator('#modal-tab-packages').click();
  await modal.getByRole('button', { name: 'Pakketbibliotheek openen' }).click();
  await expect(page.locator('#package-library-search')).toHaveValue(titleId);
  await expect(page.getByText('Atlas package')).toBeVisible();
  await page.goBack();
  await expect(page.locator(`.game-card[data-id="${titleId}"] [data-game-detail]`)).toBeFocused();
  await page.locator(`.game-card[data-id="${otherTitleId}"] .game-card-art`).click({ position: { x: 12, y: 12 } });
  await modal.locator('#modal-tab-trophies').click();
  await modal.getByRole('button', { name: 'Trofeebibliotheek openen' }).click();
  await expect(page.locator('#trophy-overview-root')).toContainText(`Geselecteerde titel: ${otherTitleId}`);
  await expect(page.locator('#trophy-overview-root')).not.toContainText('Atlas of Echoes');
  await page.goto(fixture.baseURL + '/#/library/games');
  await page.goto(fixture.baseURL + '/#/trophies/library');
  await expect(page.locator('#trophy-overview-root')).toContainText('Atlas of Echoes');
});
