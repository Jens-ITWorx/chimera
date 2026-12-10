'use strict';
const { expect, test } = require('./helpers/fixtures');

const command = name => `**/api/commands/${encodeURIComponent(name)}`;

test('mobile navigation traps focus, restores its opener and releases the desktop sidebar', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.setViewportSize({ width: 360, height: 780 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(fixture.baseURL + '/#/home');
  const sidebar = page.locator('#sidebar');
  const close = page.locator('#mobile-nav-close');
  const more = page.locator('#chimera-companion-more');
  await expect(sidebar).toHaveAttribute('inert', '');
  await more.click();
  await expect(sidebar).toHaveAttribute('aria-modal', 'true');
  await expect(close).toBeFocused();
  await expect(page.locator('#content')).toHaveAttribute('inert', '');
  expect(await more.evaluate(node => Boolean(node.closest('[inert]')))).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await sidebar.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(sidebar).toHaveAttribute('inert', '');
  await expect(page.locator('#content')).not.toHaveAttribute('inert', '');
  await more.click();
  await page.locator('#sidebar-scrim').click({ position: { x: 350, y: 250 } });
  await expect(more).toBeFocused();
  await page.setViewportSize({ width: 768, height: 850 });
  await page.locator('#mobile-nav-toggle').click();
  await expect(close).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 950 });
  await expect(sidebar).not.toHaveAttribute('role', 'dialog');
  await expect(sidebar).not.toHaveAttribute('inert', '');
  await expect(page.locator('#content')).not.toHaveAttribute('inert', '');
  await expect(page.locator('#content')).toBeFocused();
  await page.setViewportSize({ width: 768, height: 850 });
  await page.evaluate(() => { document.body.style.zoom = '200%'; });
  const toggle = page.locator('#mobile-nav-toggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
});

test('Escape closes only the upper dialog, including a yes/no confirmation', async ({ fixture, page }) => {
  await fixture.authenticate();
  for (const [name, result] of Object.entries({
    'db:backups:list': [], 'package-recipes:list': { packageSets: [], recipes: [] },
    'ps5-native-packages:folder-sources': [], 'backporks:entries': [],
  })) await page.route(command(name), route => route.fulfill({ json: { ok: true, result } }));
  await page.goto(fixture.baseURL + '/#/library/games');
  const opener = page.getByRole('button', { name: 'Open details for Atlas of Echoes' });
  await opener.press('Enter');
  const game = page.locator('#modal-overlay');
  await expect(game).toBeVisible();
  const gameClose = page.locator('#modal-close');
  await expect(gameClose).toBeFocused();
  await page.keyboard.press('Control+k');
  const palette = page.locator('#chimera-command-overlay');
  await expect(palette).toBeVisible();
  expect(await game.evaluate(node => Boolean(node.closest('[inert]')))).toBe(true);
  await page.evaluate(() => { void showConfirm('Synthetic confirmation'); });
  await expect(page.locator('#confirm-overlay')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#confirm-overlay')).toBeHidden();
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(game).toBeVisible();
  await expect(gameClose).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(game).toBeHidden();
  await expect(opener).toBeFocused();
});
