'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;
const ok = (route, result) => route.fulfill({ json: { ok: true, result } });
const date = Date.UTC(2026, 0, 3, 12);

test('Home, card and details distinguish source, package, queue and confirmed installation', async ({ fixture, page }) => {
  await fixture.authenticate();
  let phase = 'source';
  await page.route(command('db:stats'), route => ok(route, { totalGames: 0, installed: 0, backedUp: 0, totalBackups: 0 }));
  await page.route(command('library:titles:list'), async route => {
    const original = await route.fetch();
    const { result } = await original.json();
    const states = ['queued', 'copied', 'staged', 'installed'];
    for (const title of result.items) {
      if (phase !== 'source') {
        title.localCopies = [{ copyType: phase === 'local' || phase === 'drive' ? 'folder' : 'archive', relativePath: phase === 'local' || phase === 'drive' ? 'game' : 'game.pkg', volume: { mountPath: '/fixture', availabilityState: phase === 'drive' ? 'offline' : 'available' } }];
        title.availability.localCopyCount = 1;
      }
      title.availability.missingDeviceCount = phase === 'drive' ? 1 : 0;
      title.availability.confirmedInstallCount = phase === 'installed' ? 1 : 0;
      if (states.includes(phase)) title.consoleInstalls = [{ installState: phase === 'installed' ? 'observed' : phase, versionObservedAt: date }];
    }
    return ok(route, result);
  });
  await page.route(command('db:backups:list'), route => ok(route, []));
  await page.route(command('package-recipes:list'), route => ok(route, { packageSets: [], recipes: [] }));
  await page.route(command('ps5-native-packages:folder-sources'), route => ok(route, []));
  await page.route(command('backporks:entries'), route => ok(route, []));
  await page.route(command('install:route'), route => ok(route, { route: 'ps5-package', state: 'waiting', missing: ['ftp'] }));
  await page.goto(fixture.baseURL + '/#/home');
  await expect(page.locator('#home-next-title')).toHaveText('Add your first game');
  await page.locator('#home-next-action').click();
  const card = page.locator('.game-card[data-id="PPSA22002"]');
  await expect(card).toContainText('Source needed');
  const change = async next => {
    phase = next;
    await page.evaluate(() => { void refreshLibraryGames(); });
  };
  await change('local');
  await expect(card).toContainText('Local copy available');
  await expect(card.getByRole('button', { name: 'Create .pkg' })).toBeAttached();
  await change('drive');
  await expect(card).toContainText(/Needs drive|Source drive unavailable/);
  await change('package');
  await expect(card).toContainText('Package available');
  await card.getByRole('button', { name: 'Open details for Atlas of Echoes' }).press('Enter');
  await expect(page.locator('#modal-journey')).toContainText('Package available · PS5 offline');
  await page.keyboard.press('Escape');
  for (const [next, text] of [['queued', 'Installation queued'], ['copied', 'Copied to storage'], ['staged', 'Staged for installation']]) {
    await change(next);
    await expect(card).toContainText(text);
    await expect(card).not.toContainText('Installation confirmed');
  }
  await change('installed');
  await expect(card).toContainText('Installation confirmed');
  await card.getByRole('button', { name: 'Open details for Atlas of Echoes' }).press('Enter');
  await expect(page.locator('#modal-journey')).toContainText(/Installation confirmed · .+2026/);
});

test('semantic volume review explains offline, full and unknown storage and cancellation never queues', async ({ fixture, page }) => {
  await fixture.authenticate();
  let routeCalls = 0;
  let queued = 0;
  await page.route(command('settings:get'), route => ok(route, { language: 'nl', gameConversionMode: 'pfs' }));
  await page.route(command('library:titles:list'), async route => {
    const [filter] = route.request().postDataJSON().args;
    const response = await route.fetch({ postData: { args: [{ ...filter, search: undefined }] } });
    const { result } = await response.json();
    return ok(route, { ...result, items: result.items.map(title => ({
      ...title, game_id: 'CUSA22002', externalTitleId: 'CUSA22002',
      localCopies: [{ copyType: 'folder', relativePath: 'game', volume: { mountPath: '/fixture' } }],
      availability: { ...title.availability, localCopyCount: 1 },
    })) });
  });
  await page.route(command('backporks:entries'), route => ok(route, []));
  await page.route(command('db:backups:list'), route => ok(route, [{ source: 'local', backup_type: 'folder', backup_path: '/fixture/game', size: 2048 }]));
  await page.route(command('install:destinations:list'), route => {
    if (++routeCalls === 1) return route.fulfill({ status: 500, json: { error: 'Fixture storage read failed' } });
    const make = (id, deviceName, freeBytes, reasons) => ({ volumeId: id, volumeKey: '/private-fixture', deviceName, freeBytes,
      eligible: !reasons.length, reasons, suggestedRemotePath: `/fixture/${id}/CUSA22002-app`, projectedFreeBytes: freeBytes ? freeBytes - 2048 : null });
    return ok(route, { destinations: [make('ready', 'Interne opslag', 10_000, []), make('offline', 'Externe schijf', null, ['offline-volume']),
      make('full', 'Testvolume', 128, ['insufficient-capacity']), make('unknown', 'Onbekende schijf', null, ['capacity-unknown'])] });
  });
  await page.route(command('ftp:install-pfs'), route => { queued++; return ok(route, { jobId: 'fixture-install' }); });
  await page.goto(fixture.baseURL + '/#/library/games');
  await expect(page.locator('.game-card[data-id="CUSA22002"]')).toBeVisible();
  await expect(page.locator('.game-card[data-id="CUSA22002"] [data-action="ps4-build"]')).toHaveText('.pkg maken');
  await page.evaluate(() => { setConnected(true); return openInstallModal('CUSA22002', 'pfs'); });
  const status = page.locator('#install-destination-status');
  await expect(status).toContainText('Probeer opnieuw te vernieuwen');
  await page.locator('#btn-install-cancel').click();
  await page.evaluate(() => openInstallModal('CUSA22002', 'pfs'));
  const volume = page.locator('#install-destination-volume');
  const queue = page.locator('#btn-install-confirm');
  await expect(volume).toContainText('Interne opslag');
  await expect(volume).not.toContainText('/private-fixture');
  for (const id of ['offline', 'full', 'unknown']) {
    await volume.selectOption(id);
    await expect(queue).toBeDisabled();
    await expect(status).toContainText(id === 'unknown' ? 'vrije ruimte is onbekend' : /niet beschikbaar|onvoldoende/i);
  }
  await volume.selectOption('ready');
  await queue.click();
  await expect(page.locator('#confirm-message')).toContainText('Interne opslag');
  await page.locator('#confirm-cancel').click();
  await expect(page.locator('#install-overlay')).toBeVisible();
  expect(queued).toBe(0);
  await queue.click();
  await page.locator('#confirm-ok').click();
  await expect.poll(() => queued).toBe(1);
  await expect(page.locator('#install-overlay')).toBeHidden();
});
