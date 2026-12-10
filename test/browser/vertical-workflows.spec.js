'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => '**/api/commands/' + encodeURIComponent(name);
const ok = (route, result) => route.fulfill({ json: { ok: true, result } });
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHzQAAAAASUVORK5CYII=';

test('the native worker gates gameplay while still screenshots remain usable in Security', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.route('**/api/auth/sessions', route => route.fulfill({ json: { sessions: [] } }));
  for (const [name, result] of Object.entries({
    'remote-play:discover': { state: 'ready' },
    'remote-play:status': { nickname: 'Fixture PS5', workers: [], lastDiscovery: { online: true, state: 'ready' }, jobs: [] },
    'remote-play:companion': { client: { setup: [] } },
    'operations:status': { running: false, tasks: [] },
    'companion:list': { devices: [] },
    'ps5-control:status': {
      mode: 'view', registered: true, simulated: true, token: { configured: false }, bridge: { paired: true, online: true },
      guard: { coverage: { complete: true, categories: {} }, marked: [] }, categories: [],
    },
  })) await page.route(command(name), route => ok(route, result));
  let starts = 0;
  await page.route(command('remote-play:start'), route => { starts++; return ok(route, {}); });
  const old = Promise.withResolvers();
  let pictures = 0;
  await page.route(command('ps5-control:preview'), async route => {
    if (++pictures === 1) {
      await old.promise;
      return ok(route, { image: png + '#old' });
    }
    return ok(route, { image: png + '#current' });
  });

  try {
    await page.goto(fixture.baseURL + '/#/console/remote-play');
    await expect(page.getByText('Video, audio and controller input run in chiaki-ng on your paired device.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Remote Play' })).toBeDisabled();
    await expect(page.locator('#remote-play-start-hint')).toContainText('helper offline');
    await page.goto(fixture.baseURL + '/#/settings/security');
    await expect(page.getByRole('heading', { name: 'PS5 screenshot preview' })).toBeVisible();
    const preview = page.locator('#cc-preview');
    await preview.click();
    await expect.poll(() => pictures).toBe(1);
    await preview.click();
    await preview.click();
    const image = page.getByRole('img', { name: 'The current PS5 screen' });
    await expect(image).toHaveAttribute('src', /#current$/);
    const completed = page.waitForResponse(command('ps5-control:preview'));
    old.resolve();
    await completed;
    await expect(image).toHaveAttribute('src', /#current$/);
    await preview.click();
    await expect(preview).toHaveText('Start screenshot preview');
    expect(starts).toBe(0);
  } finally {
    old.resolve();
  }
});
