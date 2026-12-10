'use strict';
const { test, expect } = require('./helpers/fixtures');
const { libraryTitle } = require('./fixtures/library');
const { setTimeout } = require('node:timers/promises');

const enabled = process.env.CHIMERA_FLOW_BENCHMARK === '1';
const command = name => '**/api/commands/' + encodeURIComponent(name);
const profiles = enabled ? ['desktop', 'mobile'] : [];

for (const [titleCount, profile] of [1000, 12000].flatMap(size => profiles.map(profile => [size, profile]))) {
  test.describe(`performance fixture with ${titleCount} titles on ${profile}`, () => {
    test.use({ titleCount });
    for (const sample of [1, 2, 3]) {
      test(`measures sample ${sample}`, async ({ fixture, page }) => {
        const mobile = profile === 'mobile';
        await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1280, height: 850 });
        await fixture.authenticate();
        let requests = 0;
        page.on('request', request => { if (request.url().includes('/api/commands/')) requests++; });
        await page.addInitScript(() => {
          window.longTasks = [];
          const observer = new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(entry => entry.duration)));
          observer.observe({ type: 'longtask', buffered: true });
        });
        for (const [name, result] of Object.entries({
          'db:backups:list': [], 'package-recipes:list': { packageSets: [], recipes: [] },
          'ps5-native-packages:folder-sources': [], 'backporks:entries': [],
          'activity:list': { items: Array.from({ length: titleCount === 1000 ? 10 : 100 }, (_, id) =>
            ({ id: `fixture-${id}`, kind: 'transfer', state: 'running', actions: [], title: `Fixture job ${id}` })) },
        })) await page.route(command(name), route => route.fulfill({ json: { ok: true, result } }));
        if (mobile) await page.route(command('library:titles:list'), async route => {
          await setTimeout(75);
          return route.continue();
        });
        const timing = {};
        async function measure(label, action) {
          const before = performance.now();
          await action();
          timing[label] = performance.now() - before;
        }
        await measure('coldMs', async () => {
          await page.goto(fixture.baseURL + '/#/library/games');
          await expect(page.locator('.game-card').first()).toBeVisible();
        });
        await measure('searchMs', async () => {
          await page.getByRole('searchbox', { name: 'Search games' }).fill(libraryTitle);
          await expect(page.getByRole('button', { name: `Open details for ${libraryTitle}` })).toBeVisible();
          await expect(page.locator('.game-card')).toHaveCount(1);
        });
        await measure('openMs', async () => {
          await page.getByRole('button', { name: `Open details for ${libraryTitle}` }).press('Enter');
          await expect(page.locator('#modal-overlay')).toBeVisible();
        });
        await page.keyboard.press('Escape');
        await measure('routeMs', async () => {
          const navigation = mobile ? '#chimera-companion-dock' : '#sidebar';
          await page.locator(`${navigation} [data-route="home"]`).press('Enter');
          await expect(page.locator('#chimera-route-title')).toBeFocused();
        });
        await measure('jobsMs', async () => {
          await page.locator(mobile ? '#chimera-companion-actions' : '#chimera-jobs-open').click();
          await expect(page.getByText('Fixture job 0', { exact: true })).toBeVisible();
        });
        await page.keyboard.press('Escape');
        await measure('warmMs', async () => {
          await page.locator('button.chimera-home-node.node-library').click();
          await expect(page.locator('.game-card').first()).toBeVisible();
        });
        const browser = await page.evaluate(() => ({
          maxLongTaskMs: Math.max(0, ...window.longTasks), longTasks: window.longTasks.length,
          heapBytes: performance.memory?.usedJSHeapSize ?? null, browser: navigator.userAgent,
        }));
        console.log('CHIMERA_FLOW_METRIC ' + JSON.stringify({ titleCount, profile, sample, requests, ...timing, ...browser }));
      });
    }
  });
}
