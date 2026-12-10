'use strict';
const { expect, test } = require('./helpers/fixtures');

test.use({ payloadImport: true });

function fixtureElf(filename, size = 128) {
  const buffer = Buffer.alloc(size);
  buffer.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  buffer.writeUInt16LE(3, 16);
  buffer.writeUInt16LE(62, 18);
  buffer.writeUInt32LE(1, 20);
  return { name: filename, mimeType: 'application/octet-stream', buffer };
}

async function importFile(page, file) {
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import ELF' }).click();
  await (await picker).setFiles(file);
}

test('local ELF import shows the stored file and distinguishes a failed list refresh', async ({ fixture, page }) => {
  await fixture.authenticate();
  await page.goto(fixture.baseURL + '/#/payloads/installed');
  const list = page.locator('#payload-local-list');
  const empty = page.locator('#payload-local-empty');
  const importStatus = page.locator('#payload-import-status');
  const listError = page.locator('#payload-local-error');
  const listCommand = '**/api/commands/payload%3Alist-local';
  await expect(empty).toBeVisible();

  // Hold a real empty response until the import has already refreshed the list.
  const olderReady = Promise.withResolvers();
  const releaseOlder = Promise.withResolvers();
  await page.route(listCommand, async route => {
    const response = await route.fetch();
    olderReady.resolve();
    await releaseOlder.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  const olderRefresh = page.evaluate(() => renderLocalPayloads());
  try {
    await olderReady.promise;
    // An inert ELF header and zero-filled bytes exercise multiple upload chunks at the reported size.
    await importFile(page, fixtureElf('large-fixture.elf', 8_781_776));
    await expect(importStatus).toContainText(/Saved large-fixture\.elf on this server\. SHA-256 [a-f0-9]{64}/);
  } finally {
    releaseOlder.resolve();
    await olderRefresh;
  }
  await expect(list.getByText('large-fixture.elf', { exact: true })).toBeVisible();

  // The actual import still runs, but a temporary listing error must preserve the current rows.
  await page.route(listCommand, route => route.fulfill({ status: 500, json: { ok: false, error: 'Fixture list unavailable' } }));
  await importFile(page, fixtureElf('second-fixture.elf'));
  await expect(listError).toContainText('Fixture list unavailable');
  await expect(empty).toBeHidden();
  await expect(list.getByText('large-fixture.elf', { exact: true })).toBeVisible();
  await expect(importStatus).toContainText('second-fixture.elf was saved');
  await page.unroute(listCommand);
  await page.reload();
  await expect(list.getByText('second-fixture.elf', { exact: true })).toBeVisible();

  await importFile(page, fixtureElf('second-fixture.elf'));
  await expect(importStatus).toContainText('That payload filename already exists');
  await expect(list.getByText('second-fixture.elf', { exact: true })).toHaveCount(1);
});
