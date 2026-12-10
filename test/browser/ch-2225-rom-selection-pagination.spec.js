'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;
const ok = (route, result) => route.fulfill({ json: { ok: true, result } });
const allGames = Array.from({ length: 1200 }, (_, index) => ({
  name: `${index < 600 ? 'Alpha' : 'Beta'} ${String(index % 600).padStart(4, '0')}`, size: 1_000_000, files: ['fixture.rom'],
}));

async function romFixture(fixture, page, present = Promise.resolve()) {
  await fixture.authenticate();
  const calls = [];
  await page.route(command('roms:library'), route => ok(route, { available: true, root: '/fixture', systems: [
    { id: 'one', label: 'Fixture one', count: allGames.length }, { id: 'two', label: 'Fixture two', count: 501 },
  ] }));
  await page.route(command('roms:games'), route => ok(route, { items: route.request().postDataJSON().args[0].system === 'one' ? allGames : allGames.slice(699) }));
  await page.route(command('roms:targets'), route => ok(route, { emulators: [
    { id: 'folder', name: 'Fixture folder', places: [{ id: 'internal', path: '/fixture' }] },
    { id: 'limited', name: 'Fixture limited', places: [{ id: 'internal', path: '/fixture' }], accepted: ['Alpha 0000'] },
  ] }));
  await page.route(command('roms:present'), async route => { await present; return ok(route, { names: [] }); });
  await page.route(command('roms:copy'), route => {
    calls.push(route.request().postDataJSON().args[0]);
    return ok(route, { jobs: [{ id: 'synthetic-copy' }] });
  });
  await page.goto(fixture.baseURL + '/#/payloads/roms');
  const roms = page.locator('#rom-library');
  await expect(roms.getByRole('checkbox').first()).toBeVisible();
  return { roms, calls };
}

test('eight reviewed ROMs survive filters, pages and delayed presence updates', async ({ fixture, page }) => {
  const presence = Promise.withResolvers();
  try {
    const { roms, calls } = await romFixture(fixture, page, presence.promise);
    const next = roms.getByRole('button', { name: 'Next page' });
    for (let index = 0; index < 5; index++) await next.click();
    await expect(roms.getByRole('checkbox', { name: /Alpha 0500/ })).toBeVisible();
    await expect(roms.locator('#rom-page-status')).toContainText('1200');
    const search = roms.locator('#rom-search');
    await search.fill('Alpha');
    for (let index = 0; index < 5; index++) await roms.getByRole('checkbox', { name: new RegExp(`Alpha 000${index}`) }).check();
    await search.fill('Beta');
    for (let index = 0; index < 3; index++) await roms.getByRole('checkbox', { name: new RegExp(`Beta 000${index}`) }).check();
    await search.fill('missing');
    await expect(roms.getByRole('checkbox')).toHaveCount(0);
    presence.resolve();
    await roms.getByRole('button', { name: 'Show selection' }).click();
    await expect(roms.getByRole('checkbox', { checked: true })).toHaveCount(8);
    await expect(roms.locator('#rom-selection-status')).toContainText('8 MB');
    await roms.locator('[data-rom-action="copy"]').click();
    const review = page.locator('#confirm-message');
    await expect(review).toContainText('8 game(s)');
    await expect(review).toContainText('Alpha 0004');
    await expect(review).toContainText('Beta 0002');
    await page.locator('#confirm-ok').click();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0]).toEqual({ system: 'one', emulator: 'folder', place: 'internal', names: [
      'Alpha 0000', 'Alpha 0001', 'Alpha 0002', 'Alpha 0003', 'Alpha 0004', 'Beta 0000', 'Beta 0001', 'Beta 0002',
    ] });
  } finally { presence.resolve(); }
});

test('blocks 201 choices, incompatible selections and confirmation for another system', async ({ fixture, page }) => {
  const { roms, calls } = await romFixture(fixture, page);
  const selectPage = roms.getByRole('button', { name: 'Select this page' });
  const next = roms.getByRole('button', { name: 'Next page' });
  await selectPage.click();
  await next.click();
  await selectPage.click();
  await next.click();
  await roms.getByRole('checkbox').first().check();
  const copy = roms.locator('[data-rom-action="copy"]');
  const status = roms.locator('#rom-selection-status');
  await expect(copy).toBeDisabled();
  await expect(status).toContainText('200');
  await roms.locator('#rom-emulator').selectOption('limited');
  await page.evaluate(() => window.i18n.load('nl'));
  await expect(status).toContainText('200 passen niet');
  await roms.getByRole('button', { name: 'Selectie wissen' }).click();
  await roms.getByRole('checkbox', { name: /Alpha 0000/ }).check();
  await copy.click();
  await expect(page.locator('#confirm-overlay')).toBeVisible();
  await roms.locator('#rom-system').evaluate(select => {
    select.value = 'two';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#confirm-ok').click();
  await expect(roms.locator('#rom-status')).toContainText('Selectie gewijzigd');
  await expect(roms.locator('#rom-page-status')).toContainText('501');
  await expect(copy).toBeDisabled();
  expect(calls).toEqual([]);
});
