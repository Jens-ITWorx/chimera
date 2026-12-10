'use strict';
const { expect, test } = require('./helpers/fixtures');
const { libraryTitle } = require('./fixtures/library');

const gamesURL = (fixture) => fixture.baseURL + '/#/library/games';
const heading = (page) => page.getByRole('heading', { name: 'My games' });

test('serves the authenticated renderer and displays real fixture library data', async ({ fixture, page }) => {
  await page.goto(gamesURL(fixture));
  await expect(page).toHaveURL(/server-login\.html/);
  await fixture.authenticate();
  await page.goto(gamesURL(fixture));
  await expect(heading(page)).toBeVisible();
  await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
});

test('renders loading, empty and failed library states with navigation available', async ({ fixture, page }) => {
  await fixture.authenticate();
  await fixture.setMode('loading');
  await page.goto(gamesURL(fixture));
  const status = page.locator('#games-request-status');
  await expect(status).toHaveText('Loading games…');
  await fixture.setMode('empty');
  await page.reload();
  await expect(page.getByText('No games found', { exact: true })).toBeVisible();
  await fixture.setMode('error');
  await page.reload();
  await expect(status).toContainText('Games could not be loaded.');
  await page.locator('#sidebar [data-route="home"]').click();
  await expect(page).toHaveURL(/#\/home$/);
  await fixture.setMode('success');
  await page.locator('button.chimera-home-node[data-route="library/games"]').first().click();
  await expect(heading(page)).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search games' }).fill('Atlas');
  await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
});

test('the library shows a transport failure offline and recovers after reconnect', async ({ context, fixture, page }) => {
  await fixture.authenticate();
  await page.goto(gamesURL(fixture));
  await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
  const search = page.locator('#games-search');
  await context.setOffline(true);
  await search.fill('synthetic filter');
  await expect(page.locator('#games-request-status')).toContainText('Games could not be loaded.');
  await context.setOffline(false);
  await search.clear();
  await expect(page.locator('#games-request-status')).toBeHidden();
  await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
});
