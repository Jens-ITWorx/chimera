'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { test } = require('node:test');
const { expect } = require('@playwright/test');
const { _electron } = require('playwright');

test('the packaged Windows desktop opens, navigates and exits using an offline fixture', { timeout: 90000 }, async t => {
  assert.equal(process.platform, 'win32');
  const executable = fs.realpathSync(process.env.CHIMERA_DESKTOP_EXE || 'dist/win-unpacked/Chimera.exe');
  assert.ok(fs.existsSync(path.join(path.dirname(executable), 'resources', 'app.asar')), 'launches a packaged archive');
  const temporary = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(temporary, 'chimera-desktop-smoke-'));
  t.after(() => {
    const resolved = fs.realpathSync(profile);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^chimera-desktop-smoke-/);
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  fs.writeFileSync(path.join(profile, 'porkfolio-settings.json'), JSON.stringify({ language: 'en', autoConnect: false, 'webui.enabled': false }));
  const electron = await _electron.launch({ executablePath: executable, args: [`--chimera-smoke-profile=${profile}`],
    env: { ...process.env, NODE_ENV: 'test' }, timeout: 45000 });
  const child = electron.process();
  try {
    const identity = await electron.evaluate(({ app }) => ({ packaged: app.isPackaged, root: app.getPath('userData') }));
    assert.equal(identity.packaged, true);
    assert.equal(fs.realpathSync(identity.root), profile);
    const main = () => electron.windows().find(window => window.url().includes('/renderer/index.html'));
    await expect.poll(() => Boolean(main()), { timeout: 30000 }).toBe(true);
    const page = main();
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await page.locator('button.chimera-home-node.node-library').click();
    await expect(page.getByRole('heading', { name: 'My games' })).toBeVisible();
    await expect(page.getByText('No games found', { exact: true })).toBeVisible();
    await page.locator('#sidebar [data-group-toggle="console"]').click();
    await page.locator('#sidebar [data-route="console/remote-play"]').click();
    await expect(page.locator('#chimera-route-availability')).toHaveText('Open this page in the Chimera server app.');
    await expect(page.locator('#page-ecosystem')).toBeHidden();
    await page.locator('#sidebar-donate').click();
    await expect(page.getByRole('dialog', { name: /^Chimera \d/ })).toBeVisible();
    await page.keyboard.press('Escape');
    const exited = once(child, 'exit');
    const close = page.locator('#btn-cls').click().catch(error => { if (!page.isClosed()) throw error; });
    const status = await Promise.race([exited, setTimeout(10000, undefined, { ref: false }).then(() => { throw new Error('The packaged app did not exit after Close.'); })]);
    await close;
    assert.deepEqual(status, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) await electron.close();
  }
});
