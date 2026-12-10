'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { absentTargetScan, targetArtifacts } = require('../fixtures/ps5-install-target-scan');
const { createPs5NativePackageInstallService } = require('../../src/services/ps5-native-package-install-service');

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return;
    await delay(5);
  }
  assert.fail('Timed out waiting for the installer fixture');
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-install-queue-'));
  const stateFile = path.join(root, 'operations.json');
  const calls = { preflight: [], stages: [], installs: [] };
  const sessions = new Map();
  let sourceOverride = null, tail = Promise.resolve(), connected = true;
  let context = { id: 'fixture-console', host: 'fixture.invalid', ftpPort: 2121, revision: 1, connectionRevision: 1 };
  const provider = {
    preflight: async ({ components }) => {
      calls.preflight.push(components[0]?.metadata.titleId.value);
      return { ready: true, artifacts: targetArtifacts(components) };
    },
    start: async ({ component, operationId }) => {
      calls.installs.push(component.metadata.titleId.value);
      sessions.set(operationId, { phase: 'running' });
      return { status: 'installing', sessionId: operationId };
    },
    status: async ({ sessionId }) => {
      const snapshot = sessions.get(sessionId);
      if (snapshot instanceof Error) throw snapshot;
      return { ...snapshot, sessionId };
    },
  };
  let service;
  function reopen() {
    service?.dispose();
    service = createPs5NativePackageInstallService({ provider, stateFile, getContext: () => context, scanTarget: absentTargetScan,
      resolveQueuedPackage: (_titleId, packageSetId) => sourceOverride?.get(packageSetId) ?? input(packageSetId).packageSet,
      queueConnectionReady: () => connected,
      serializeConsole(action) { const run = tail.then(action); tail = run.catch(() => {}); return run; },
      stager: async ({ component, operationId }) => { calls.stages.push(component.metadata.titleId.value); return { stagedPath: `/fake/${operationId}.pkg` }; },
      verifyStagedArtifact: async ({ component }) => ({ algorithm: 'sha256', source: 'full-ftp-readback', size: component.size, sha256: component.sha256 }),
      pollMs: 5 });
    return service;
  }
  const input = number => {
    const titleId = `PPSA0000${number}`;
    return { titleId, packageSet: { id: number, components: [{ type: 'base', size: 1024, sha256: String(number).repeat(64), metadata: { titleId: { value: titleId } } }] } };
  };
  reopen();
  t.after(() => { service.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  async function enqueue(number) {
    const request = input(number);
    const plan = await service.plan({ ...request, deferIfBusy: true });
    return { request, plan, operation: await service.enqueue({ ...request, planToken: plan.planToken }) };
  }
  return { get service() { return service; }, reopen, calls, enqueue, sessions,
    finish(id) { sessions.set(id, { phase: 'done', providerVerified: true }); },
    connect(value) { connected = value; service.wakeQueue(); },
    changeSource(number) { const { packageSet } = input(number); packageSet.components[0].sha256 = 'a'.repeat(64); (sourceOverride ||= new Map()).set(number, packageSet); },
    changeContext(next) { context = { ...context, ...next }; } };
}

test('confirmed installs wait in FIFO order through the preceding independent console check', async t => {
  const f = fixture(t);
  const first = (await f.enqueue(1)).operation;
  await waitFor(() => f.sessions.has(first.id));
  const preflights = f.calls.preflight.length;
  const second = await f.enqueue(2);
  const third = (await f.enqueue(3)).operation;
  assert.equal(second.plan.deferred, true);
  assert.equal(second.operation.status, 'queued');
  assert.equal(third.queuePosition, 2);
  const replay = await f.service.enqueue({ ...second.request, planToken: second.plan.planToken });
  assert.equal(replay.id, second.operation.id);
  assert.equal(f.calls.preflight.length, preflights);
  assert.deepEqual(f.calls.stages, ['PPSA00001']);

  f.finish(first.id);
  await waitFor(() => f.service.get(first.id).status === 'awaiting_post_scan');
  assert.equal(f.service.get(second.operation.id).status, 'queued');
  f.service.markPostScan(first.id, { titleId: first.titleId });
  await waitFor(() => f.sessions.has(second.operation.id));
  assert.deepEqual(f.calls.installs, ['PPSA00001', 'PPSA00002']);
  f.finish(second.operation.id);
  await waitFor(() => f.service.get(second.operation.id).status === 'awaiting_post_scan');
  f.service.markPostScan(second.operation.id, { titleId: second.operation.titleId });
  await waitFor(() => f.sessions.has(third.id));
  assert.deepEqual(f.calls.installs, ['PPSA00001', 'PPSA00002', 'PPSA00003']);
});

test('stale package identity blocks just that queued operation before staging', async t => {
  const f = fixture(t);
  const first = (await f.enqueue(1)).operation;
  await waitFor(() => f.sessions.has(first.id));
  const second = (await f.enqueue(2)).operation;
  const third = (await f.enqueue(3)).operation;
  f.changeSource(2);
  f.finish(first.id);
  await waitFor(() => f.service.get(first.id).status === 'awaiting_post_scan');
  f.service.markPostScan(first.id, { titleId: first.titleId });
  await waitFor(() => f.sessions.has(third.id));
  assert.equal(f.service.get(second.id).error.code, 'PS5_PKG_QUEUE_PACKAGE_CHANGED');
  assert.deepEqual(f.calls.stages, ['PPSA00001', 'PPSA00003']);
});

test('restart preserves queued requests and an unknown preceding submission gates them', async t => {
  const f = fixture(t);
  const first = (await f.enqueue(1)).operation;
  await waitFor(() => f.sessions.has(first.id));
  const second = (await f.enqueue(2)).operation;
  f.connect(false);
  f.changeContext({ connectionRevision: 0 });
  f.reopen();
  assert.equal(f.service.get(first.id).status, 'interrupted');
  assert.equal(f.service.get(second.id).status, 'queued');
  assert.equal(f.service.get(second.id).queueBlockedBy, first.id);
  assert.equal(f.service.get(second.id).queuePauseReason, 'connection');
  assert.deepEqual(f.calls.installs, ['PPSA00001']);
  f.finish(first.id);
  f.changeContext({ revision: 3, connectionRevision: 1 });
  f.connect(true);
  await f.service.reconcile(first.id);
  f.service.markPostScan(first.id, { titleId: first.titleId });
  await waitFor(() => f.sessions.has(second.id));
  assert.deepEqual(f.calls.installs, ['PPSA00001', 'PPSA00002']);
});

test('a queued request can be cancelled and a changed console binding never receives it', async t => {
  const f = fixture(t);
  const first = (await f.enqueue(1)).operation;
  await waitFor(() => f.sessions.has(first.id));
  const second = (await f.enqueue(2)).operation;
  const third = (await f.enqueue(3)).operation;
  assert.equal((await f.service.cancel(second.id)).status, 'cancelled');
  assert.equal(f.service.get(third.id).queuePosition, 1);
  f.finish(first.id);
  await waitFor(() => f.service.get(first.id).status === 'awaiting_post_scan');
  f.service.markPostScan(first.id, { titleId: first.titleId });
  f.changeContext({ id: 'other-console', host: 'other.invalid' });
  await waitFor(() => f.service.get(third.id).queuePauseReason === 'console');
  assert.equal(f.service.get(third.id).status, 'queued');
  assert.deepEqual(f.calls.installs, ['PPSA00001']);
  f.changeContext({ id: 'fixture-console', host: 'fixture.invalid', revision: 4 });
  f.connect(true);
  await waitFor(() => f.sessions.has(third.id));
  assert.deepEqual(f.calls.installs, ['PPSA00001', 'PPSA00003']);
});

test('a queued request is not reused by another profile with the same host', async t => {
  const f = fixture(t);
  f.connect(false);
  const first = (await f.enqueue(1)).operation;

  f.changeContext({ id: 'other-console', revision: 2 });
  const second = (await f.enqueue(1)).operation;

  assert.notEqual(second.id, first.id);
  assert.equal(first.status, 'queued');
  assert.equal(second.status, 'queued');
  assert.deepEqual(f.calls.installs, []);
});

test('an old unverified submission holds the queue while duplicate requests reuse one entry', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-install-stale-'));
  const stateFile = path.join(root, 'operations.json');
  const started = [];
  const staleAt = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const context = { id: 'fixture-console', host: 'fixture.invalid', ftpPort: 2121, revision: 1, connectionRevision: 1 };
  fs.writeFileSync(stateFile, JSON.stringify([{
    id: 'stale-awaiting-scan',
    titleId: 'PPSA99999',
    packageSetId: 99,
    status: 'awaiting_post_scan',
    createdAt: staleAt,
    updatedAt: staleAt,
    consoleContext: context,
    components: [{ componentId: 'base', type: 'base', order: 0, sha256: '9'.repeat(64), size: 1024, status: 'accepted_unverified', submission: { state: 'accepted' } }],
  }]));
  const request = { titleId: 'PPSA00005', packageSet: { id: 5, components: [{ type: 'base', size: 1024, sha256: '5'.repeat(64), metadata: { titleId: { value: 'PPSA00005' } } }] } };
  const request2 = { titleId: 'PPSA00006', packageSet: { id: 6, components: [{ type: 'base', size: 1024, sha256: '6'.repeat(64), metadata: { titleId: { value: 'PPSA00006' } } }] } };
  const provider = {
    preflight: async ({ components }) => ({ ready: true, artifacts: targetArtifacts(components) }),
    start: async ({ component, operationId }) => { started.push(component.metadata.titleId.value); return { status: 'installing', sessionId: operationId }; },
    status: async ({ sessionId }) => ({ phase: 'running', sessionId }),
  };
  const service = createPs5NativePackageInstallService({
    provider, stateFile, getContext: () => context, scanTarget: absentTargetScan,
    resolveQueuedPackage: (_titleId, id) => (id === 5 ? request.packageSet : request2.packageSet),
    queueConnectionReady: () => true,
    stager: async ({ operationId }) => ({ stagedPath: `/fake/${operationId}.pkg` }),
    verifyStagedArtifact: async ({ component }) => ({ algorithm: 'sha256', source: 'full-ftp-readback', size: component.size, sha256: component.sha256 }),
    pollMs: 5,
  });
  t.after(() => { service.dispose(); fs.rmSync(root, { recursive: true, force: true }); });

  const plan1 = await service.plan({ ...request, deferIfBusy: true });
  assert.equal(plan1.deferred, true);
  const op1 = service.enqueue({ ...request, planToken: plan1.planToken });
  assert.equal(op1.queueBlockedBy, 'stale-awaiting-scan');

  const plan2a = await service.plan({ ...request2, deferIfBusy: true });
  const op2a = service.enqueue({ ...request2, planToken: plan2a.planToken });
  const plan2b = await service.plan({ ...request2, deferIfBusy: true });
  const op2b = service.enqueue({ ...request2, planToken: plan2b.planToken });
  assert.equal(op2a.status, 'queued');
  assert.equal(op2b.id, op2a.id);
  assert.equal(op2b.queuePosition, 2);
  assert.deepEqual(started, []);

  service.markPostScan('stale-awaiting-scan', { titleId: 'PPSA99999' });
  await waitFor(() => started.includes('PPSA00005'));
  assert.deepEqual(started, ['PPSA00005']);
});
