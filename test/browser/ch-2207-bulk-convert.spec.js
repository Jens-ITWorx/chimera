'use strict';
const { expect, test } = require('./helpers/fixtures');

test('bulk conversion keeps its candidate list and busy controls through a view change', async ({ fixture, page }) => {
  const templates = [
    ['PPSA22070', 'First conversion'],
    ['PPSA22071', 'Unavailable source'],
    ['PPSA22072', 'Failed conversion'],
    ['PPSA22073', 'Last conversion'],
  ];
  const items = templates.map(([game_id, title]) => ({ game_id, title, platform: 'ps5', localCopies: [], consoleInstalls: [] }));
  await page.route('**/api/commands/library%3Atitles%3Alist', async (route) => {
    const [filter] = route.request().postDataJSON().args;
    if (!filter?.convertible) return route.fallback();
    await route.fulfill({ json: { ok: true, result: { items, total: items.length, hasMore: false } } });
  });
  const sources = [];
  const conversions = [];
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  await page.route('**/api/commands/ps5-native-packages%3Afolder-sources', async (route) => {
    const [{ titleId }] = route.request().postDataJSON().args;
    sources.push(titleId);
    if (titleId === 'PPSA22070') { started.resolve(); await release.promise; }
    await route.fulfill({ json: { ok: true, result: titleId === 'PPSA22071' ? [] : [{ eligible: true, copyId: 1, sourceKey: 'fixture' }] } });
  });
  await page.route('**/api/commands/ps5-native-packages%3Afolder-convert', async (route) => {
    const [{ titleId }] = route.request().postDataJSON().args;
    conversions.push(titleId);
    if (titleId === 'PPSA22072') {
      await route.fulfill({ status: 422, json: { ok: false, error: 'Synthetic conversion failure' } });
    } else {
      await route.fulfill({ json: { ok: true, result: { status: 'queued' } } });
    }
  });
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/library/games');
  await page.getByRole('button', { name: 'Ready for .pkg' }).click();
  const bulk = page.getByRole('button', { name: 'Create .pkg for all shown' });
  await expect(page.locator('#games-grid .game-card[data-id="PPSA22070"]')).toBeVisible();
  try {
    await bulk.dblclick();
    await started.promise;
    await expect(bulk).toBeDisabled();
    await expect(bulk).toHaveAttribute('aria-busy', 'true');
    await page.getByRole('button', { name: 'Details table' }).click();
    await expect(page.locator('#games-tbody').getByText('Last conversion', { exact: true })).toBeVisible();
    await expect(page.locator('#games-tbody [data-action="quick-convert"]').last()).toBeDisabled();
    await expect(bulk).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(bulk).toBeEnabled();
  const summary = page.locator('#toast-container').getByText(/2 games queued.*1 could not be used.*Failed to queue: 1/);
  await expect(summary).toHaveCount(1);
  expect(sources).toEqual(templates.map(([id]) => id));
  expect(conversions).toEqual(['PPSA22070', 'PPSA22072', 'PPSA22073']);
});
