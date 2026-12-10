'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createCompanionActionsService } = require('../../src/services/companion-actions-service');

const device = { id: 'paired-fixture' };
const ip = '192.0.2.10';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chimera-tv-receipts-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const confirmationReceiptsFile = path.join(directory, 'confirmation-receipts.json');
  let dispatches = 0;
  let profile = 'console-fixture';
  let entered, finish;
  const started = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const buildService = () => createCompanionActionsService({
    confirmationReceiptsFile,
    activeProfile: () => profile,
    listTitles: () => [],
    packageSetFor: () => null,
    async invoke(name) {
      if (name === 'ps5-console-package:preview')
        return { titleId: 'PPSA91001', name: 'Synthetic title', parts: [{ type: 'base' }], running: true };
      assert.equal(name, 'ps5-console-package:start');
      dispatches++;
      entered();
      await pending;
      return { id: 'work-fixture' };
    },
  });
  const service = buildService();
  const plan = await service.planAction(device, ip, { action: 'package', target: 'PPSA91001' });
  return {
    buildService, service, plan, started, finish, confirmationReceiptsFile,
    setProfile(value) { profile = value; },
    get dispatches() { return dispatches; },
  };
}

test('a lost confirmation reply is recovered from the same plan after reopening the server store', async t => {
  const f = await fixture(t);
  const requested = f.service.confirm(device, ip, f.plan);
  await f.started;
  const restarted = f.buildService();
  assert.deepEqual(restarted.confirmationStatus(device, ip, f.plan), { accepted: false, state: 'unknown' });
  await assert.rejects(restarted.confirm(device, ip, f.plan), { code: 'COMPANION_CONFIRMATION_STATUS' });
  f.finish();
  await requested; // Simulates the server reply being lost before the TV can read it.
  const result = restarted.confirmationStatus(device, ip, f.plan);
  assert.deepEqual(result, { accepted: true, kind: 'started', installed: false, jobId: 'pkg-work-fixture' });
  assert.equal(f.dispatches, 1);
  assert.deepEqual(restarted.confirmationStatus({ id: 'other-fixture' }, ip, f.plan), { accepted: false, state: 'unavailable' });
  assert.deepEqual(restarted.confirmationStatus(device, '192.0.2.11', f.plan), { accepted: false, state: 'unavailable' });
  f.setProfile('other-console-fixture');
  assert.deepEqual(restarted.confirmationStatus(device, ip, f.plan), { accepted: false, state: 'unavailable' });
  const bytes = await fs.readFile(f.confirmationReceiptsFile, 'utf8');
  assert.ok(!bytes.includes(f.plan.planToken) && !bytes.includes(f.plan.confirmCode));
});

test('a damaged confirmation store is preserved and blocks dispatch before any action', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.confirmationReceiptsFile, 'incomplete state');
  await assert.rejects(f.service.confirm(device, ip, f.plan), { code: 'COMPANION_CONFIRMATION_STATUS' });
  assert.equal(f.dispatches, 0);
  assert.equal(await fs.readFile(f.confirmationReceiptsFile, 'utf8'), 'incomplete state');
});
