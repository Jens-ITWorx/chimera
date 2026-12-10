'use strict';
const AxeBuilder = require('@axe-core/playwright').default;
const { expect, test } = require('./helpers/fixtures');
const { libraryTitle } = require('./fixtures/library');

test('first-run setup can finish with no console and the library is keyboard accessible', async ({ context, fixture, page }) => {
  const commandCalls = [];
  page.on('request', request => {
    if (request.url().includes('/api/setup/test-ftp')) commandCalls.push(request.url());
  });
  await page.goto(fixture.baseURL + '/#/library/games');
  const setup = page.locator('#setup-form');
  await expect(setup).toBeVisible();
  await setup.getByLabel('Username').fill('matrix-owner');
  await setup.getByLabel('Password (12 characters minimum)').fill('matrix-fixture-only-2239');
  await expect(setup.getByLabel('PS5 address (IP)')).toHaveValue('');
  await setup.getByLabel(/I understand that destructive PS5 actions/).check();
  await setup.getByRole('button', { name: 'Complete setup' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.locator('button.chimera-home-node[data-route="library/games"]').first().click();
  await expect(page).toHaveURL(/#\/library\/games$/);
  await expect(page.getByRole('heading', { name: 'My games' })).toBeVisible();
  await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
  expect(commandCalls).toEqual([]);
  const session = await context.request.get(fixture.baseURL + '/api/auth/status');
  expect((await session.json()).authenticated).toBe(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'My games' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await page.getByRole('searchbox', { name: 'Search games' }).fill(libraryTitle);
  await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
});

for (const width of [320, 390, 700, 701, 768, 1280]) {
  test(`daily navigation is reachable at ${width}px`, async ({ fixture, page }) => {
    await page.setViewportSize({ width, height: 850 });
    await fixture.authenticate();
    const language = width === 390 || width === 701 ? 'nl' : 'en';
    await page.route('**/api/commands/settings%3Aget', route => route.fulfill({ json: { ok: true, result: { language } } }));
    await page.goto(fixture.baseURL + '/#/library/games');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.getByText(libraryTitle, { exact: true }).first()).toBeVisible();
    const menu = page.locator('#mobile-nav-toggle');
    if (await menu.isVisible()) await menu.press('Enter');
    const home = page.locator('#sidebar [data-route="home"]');
    await expect(home).toBeVisible();
    await home.press('Enter');
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.locator('#chimera-route-title')).toBeFocused();
    const overflows = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflows, 'document fits the viewport').toBe(false);
    if (width === 390 || width === 1280) {
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) }))).toEqual([]);
    }
  });
}

test('one interrupted job stays visible after reload and retries only after activation', async ({ fixture, page }) => {
  await fixture.authenticate();
  let state = 'interrupted';
  let retries = 0;
  const routeCommand = name => '**/api/commands/' + encodeURIComponent(name);
  await page.route(routeCommand('activity:list'), route => route.fulfill({ json: { ok: true, result: {
    items: [{ id: 'fixture-activity', sourceId: 'fixture-job', kind: 'transfer', state, actions: state === 'interrupted' ? ['retry'] : [], title: 'Fixture transfer' }],
  } } }));
  await page.route(routeCommand('transfer:retry'), route => {
    expect(route.request().postDataJSON().args).toEqual([{ id: 'fixture-job' }]);
    retries++;
    state = 'running';
    return route.fulfill({ json: { ok: true, result: { ok: true } } });
  });
  await page.goto(fixture.baseURL + '/#/home');
  const opener = page.locator('#chimera-jobs-open');
  const dialog = page.getByRole('dialog', { name: 'Action Center' });
  await opener.click();
  await expect(dialog.getByText('Fixture transfer')).toBeVisible();
  await page.reload();
  await opener.click();
  await dialog.getByRole('article').filter({ hasText: 'Fixture transfer' }).getByRole('button', { name: 'Open', exact: true }).click();
  const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  expect(retries).toBe(0);
  await retry.press('Enter');
  await expect(retry).toHaveCount(0);
  await expect(dialog.getByText('Fixture transfer')).toBeVisible();
  expect(retries).toBe(1);
});
