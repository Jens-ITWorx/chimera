'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { createOperationsService, TASK_DEFINITIONS } = require('../../src/services/operations-service');
const { fixtureServerRegistry } = require('../fixtures/chimera-server-registry');

const logger = { info() {}, warn() {}, error() {}, audit() {} };
const taskId = 'library-scan';

function fixture(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-scheduler-patch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json');
  const settings = new SettingsStore(file);
  const paths = { backups: path.join(root, 'backups'), cache: path.join(root, 'cache') };
  const runs = [];
  let busy = false;
  const db = {
    startAutomationRun: ({ task_id }) => runs.push(task_id),
    finishAutomationRun() {},
    listAutomationRuns: () => [],
  };
  const create = (settings) => createOperationsService({
    db, settings, paths, logger, ftp: {}, taskRunners: { [taskId]: async () => ({ ok: true }) },
    saveHelperVerified: () => false, isTransferActive: () => busy, ...extra,
  });
  const service = create(settings);
  t.after(() => service.stop());
  return { settings, service, runs, busy: (value) => { busy = value; }, reopen: () => create(new SettingsStore(file)) };
}

const activeTask = (service) => service.status().tasks.find(task => task.id === taskId);
const fields = ({ enabled, intervalMinutes, windowStart, windowEnd, notDuringTransfer }) => ({
  enabled, intervalMinutes, windowStart, windowEnd, notDuringTransfer,
});

test('partial scheduler patches preserve every omitted setting through reopening', (t) => {
  const f = fixture(t);
  const change = (input) => f.service.configureTask({ taskId, ...input });
  change({ enabled: true, intervalMinutes: 15, windowStart: '02:00', windowEnd: '06:00', notDuringTransfer: true });
  change({ intervalMinutes: 30 });
  assert.deepEqual(fields(activeTask(f.reopen())), {
    enabled: true, intervalMinutes: 30, windowStart: '02:00', windowEnd: '06:00', notDuringTransfer: true,
  });
  change({ enabled: false });
  assert.equal(activeTask(f.reopen()).notDuringTransfer, true);
  change({ enabled: true });
  change({ windowStart: '23:00' });
  assert.equal(activeTask(f.reopen()).windowEnd, '06:00');
  change({ notDuringTransfer: false });
  assert.equal(activeTask(f.reopen()).intervalMinutes, 30);
  change({ windowStart: null, windowEnd: '' });
  assert.deepEqual(fields(activeTask(f.reopen())), {
    enabled: true, intervalMinutes: 30, windowStart: null, windowEnd: null, notDuringTransfer: false,
  });
});

test('an invalid merged patch changes neither persistence nor next due time', (t) => {
  const f = fixture(t);
  const change = (input) => f.service.configureTask({ taskId, ...input });
  change({ enabled: true, intervalMinutes: 30 });
  const before = f.settings.get('operations.automation');
  const due = activeTask(f.service).nextRunAt;
  for (const input of [
    { windowStart: '22:00', intervalMinutes: 60 },
    { windowStart: '25:00', windowEnd: '06:00', intervalMinutes: 60 },
    { notDuringTransfer: 'true', enabled: false },
    { intervalMinutes: 'invalid' }, { enabled: 'false' },
  ]) assert.throws(() => change(input));
  assert.deepEqual(f.settings.get('operations.automation'), before);
  assert.equal(activeTask(f.service).nextRunAt, due);
  assert.throws(() => f.service.configureTask({ taskId: 'save-vault', enabled: true }), { code: 'SAVE_HELPER_UNVERIFIED' });
});

for (const [hour, busy, expected] of [[12, false, 0], [1, true, 0], [1, false, 1]]) {
  test(`reopened scheduler honours the midnight window at ${hour}:00 with transfer=${busy}`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(2026, 10, 22, hour) });
    const f = fixture(t);
    f.settings.set('operations.automation', Object.fromEntries(TASK_DEFINITIONS.map(({ id }) => [id, { enabled: id === taskId }])));
    f.service.configureTask({ taskId, windowStart: '23:00', windowEnd: '06:00', notDuringTransfer: true });
    f.service.configureTask({ taskId, intervalMinutes: 30 });
    f.busy(busy);
    const reopened = f.reopen();
    try {
      reopened.start();
      t.mock.timers.tick(5000);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.runs.length, expected);
    } finally {
      reopened.stop();
    }
  });
}

test('the server command preserves omitted fields and rejects a malformed patch', async (t) => {
  const f = await fixtureServerRegistry(t);
  const configure = (patch) => f.invoke('operations:task:configure', { taskId, ...patch });
  await configure({ windowStart: '02:00', windowEnd: '06:00', notDuringTransfer: true });
  const result = await configure({ intervalMinutes: 35 });
  assert.equal(result.tasks.find(task => task.id === taskId).windowStart, '02:00');
  const saved = f.settings.snapshot();
  await assert.rejects(configure({ windowEnd: 'invalid', intervalMinutes: 10 }), /02:00/);
  assert.deepEqual(f.settings.snapshot(), saved);
});
