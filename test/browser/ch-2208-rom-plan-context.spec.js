'use strict';
const { expect, test } = require('./helpers/fixtures');

test('a late plan and a confirmation each stay tied to the reviewed emulator and location', async ({ fixture, page }) => {
  const places = [
    { id: 'internal', path: '/fixture/roms', settable: true },
    { id: 'external', label: 'Fixture drive', path: '/fixture/drive/roms', settable: true },
  ];
  const emulators = [
    { id: 'editable', name: 'Editable Emulator', installed: true, settable: true, places },
    { id: 'fixed', name: 'Fixed Emulator', installed: true, settable: false, places },
    { id: 'folder', name: '', settable: false, places },
    { id: 'missing', name: 'Missing Emulator', installed: false, settable: true, places },
  ];
  const firstPlan = Promise.withResolvers();
  const applies = [];
  let planRequests = 0;
  const reply = (route, result) => route.fulfill({ json: { ok: true, result } });
  await page.route('**/api/commands/roms%3Alibrary', route => reply(route, { available: true, systems: [{ id: 'nes', label: 'NES', count: 0 }] }));
  await page.route('**/api/commands/roms%3Agames', route => reply(route, { items: [] }));
  await page.route('**/api/commands/roms%3Atargets', route => reply(route, { emulators }));
  await page.route('**/api/commands/roms%3Apresent', route => reply(route, { names: [] }));
  await page.route('**/api/commands/roms%3Aconfig-plan', async (route) => {
    const [{ place }] = route.request().postDataJSON().args;
    if (++planRequests === 1) await firstPlan.promise;
    await reply(route, {
      needed: !applies.some((item) => item.planId === place),
      planId: place, current: '/fixture/old', next: '/fixture/new',
      reason: 'already-set',
    });
  });
  await page.route('**/api/commands/roms%3Aconfig-apply', async (route) => {
    applies.push(route.request().postDataJSON().args[0]);
    await reply(route, {});
  });
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/payloads/roms');
  const emulator = page.locator('#rom-emulator');
  const place = page.locator('#rom-place');
  const config = page.locator('#rom-config');
  const point = config.locator('[data-rom-action="point"]');
  await expect(config).toContainText('Checking the emulator folder');
  try {
    await emulator.selectOption('fixed');
    await expect(config).toContainText('Fixed Emulator always looks in this folder');
    const response = page.waitForResponse('**/api/commands/roms%3Aconfig-plan');
    firstPlan.resolve();
    await response;
    await expect(point).toHaveCount(0);
    await expect(config).toContainText('Fixed Emulator always looks in this folder');
  } finally {
    firstPlan.resolve();
  }
  await emulator.selectOption('folder');
  await expect(config).toContainText('plain ROM folder');
  await emulator.selectOption('missing');
  await expect(config).toContainText('Missing Emulator is not on the PS5 yet');
  await emulator.selectOption('editable');
  await point.click();
  await expect(page.locator('#confirm-message')).toContainText("Change Editable Emulator's game folder");
  await place.evaluate(select => {
    select.value = 'external';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#confirm-ok').click();
  await expect(page.locator('#confirm-overlay')).toBeHidden();
  expect(applies).toEqual([]);
  await point.click();
  await page.locator('#confirm-ok').click();
  await expect(config).toContainText('Editable Emulator already');
  expect(applies.map((item) => item.planId)).toEqual(['external']);
});
