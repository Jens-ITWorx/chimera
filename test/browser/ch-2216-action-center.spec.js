'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = (name) => `**/api/commands/${encodeURIComponent(name)}`;
const response = (route, result) => route.fulfill({ json: { ok: true, result } });

test('opens before data, discards closed requests and stops polling on navigation', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/home');
  const oldHealth = Promise.withResolvers();
  const activity = Promise.withResolvers();
  const transfers = Promise.withResolvers();
  let healthReads = 0;
  let activityReads = 0;
  await page.route(command('ecosystem:health:latest'), async (route) => {
    if (++healthReads === 1) {
      await oldHealth.promise;
      return response(route, { report: { alerts: [] } });
    }
    return route.fulfill({ status: 500, json: { error: 'Synthetic health failure' } });
  });
  await page.route(command('activity:list'), async (route) => {
    ++activityReads;
    await activity.promise;
    return response(route, { items: [{ id: 'one', kind: 'build', state: 'running', actions: [], title: 'Fixture build' }] });
  });
  await page.route(command('transfer:state'), async (route) => {
    await transfers.promise;
    return response(route, { jobs: [], activeCount: 0, queuedCount: 0 });
  });
  const opener = page.locator('#chimera-jobs-open');
  const dialog = page.getByRole('dialog', { name: 'Action Center' });
  try {
    const openedAt = Date.now();
    await opener.click();
    await expect(dialog).toBeVisible({ timeout: 3000 });
    await expect(dialog.getByRole('status').first()).toContainText('Loading');
    await opener.evaluate((button) => button.click());
    await expect.poll(() => healthReads).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.click();
    activity.resolve();
    await expect(dialog.getByText('Fixture build')).toBeVisible();
    await expect(dialog.getByText('Health status could not load.', { exact: false })).toBeVisible();
    await page.waitForTimeout(Math.max(0, openedAt + 5000 - Date.now()));
    oldHealth.resolve();
    await page.evaluate(() => { location.hash = '/library/games'; });
    await expect(dialog).toBeHidden();
    const readsAtClose = activityReads;
    await page.waitForTimeout(3200);
    expect(activityReads).toBe(readsAtClose);
    await expect(dialog).toBeHidden();
  } finally {
    oldHealth.resolve();
    activity.resolve();
    transfers.resolve();
  }
});

test('uses transfer state without the optional desktop activity API', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/home');
  await page.evaluate(() => { delete window.pork.activityList; });
  await page.route(command('transfer:state'), (route) => response(route, { jobs: [
    { id: 'desktop-job', status: 'interrupted', label: 'Desktop fixture', retryable: true },
  ], activeCount: 0, queuedCount: 0 }));
  await page.locator('#chimera-jobs-open').click();
  const dialog = page.getByRole('dialog', { name: 'Action Center' });
  await expect(dialog.getByText('Desktop fixture')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('retry remains actionable after failure independently of an update event', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/home');
  await page.route(command('activity:list'), (route) => response(route, { items: [
    { id: 'one', sourceId: 'fixture-job', kind: 'transfer', state: 'failed', actions: ['retry'], title: 'Fixture transfer' },
  ] }));
  let retries = 0;
  await page.route(command('transfer:retry'), (route) => {
    retries++;
    return route.fulfill({ status: 500, json: { error: 'Synthetic retry failure' } });
  });
  await page.locator('#chimera-jobs-open').click();
  const dialog = page.getByRole('dialog', { name: 'Action Center' });
  await dialog.getByRole('article').filter({ hasText: 'Fixture transfer' }).getByRole('button', { name: 'Open', exact: true }).click();
  const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
  await retry.click();
  await expect(retry).toBeEnabled({ timeout: 1500 });
  await expect(retry.locator('..').getByText('Retry failed. Try again.')).toBeVisible();
  await retry.click();
  await expect.poll(() => retries).toBe(2);
});
