'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createTransferService } = require('../../src/services/transfer-service');

const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, options) {
  const service = createTransferService({ ftp: {}, ...options });
  t.after(() => service.close());
  const started = [];
  function enqueue(label, runner, options = {}) {
    const job = service.enqueue('fixture', { label, ...options }, async () => {
      started.push(label);
      return runner();
    });
    job.promise.catch(() => {});
    return job;
  }
  return { service, started, enqueue };
}

for (const concurrency of [1, 2]) {
  test(`three same-turn enqueues drain at concurrency ${concurrency}`, async (t) => {
    const { started, enqueue } = fixture(t, { maxConcurrent: concurrency });
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const jobs = [enqueue('first', () => first.promise), enqueue('second', () => second.promise), enqueue('third', () => 'third')];
    await settle();
    assert.deepEqual(started, ['first', 'second'].slice(0, concurrency));
    first.resolve('first');
    await settle();
    assert.deepEqual(started, ['first', 'second', 'third'].slice(0, concurrency + 1));
    second.resolve('second');
    await settle();
    assert.deepEqual(started, ['first', 'second', 'third']);
    assert.deepEqual(await Promise.all(jobs.map(({ promise }) => promise)), ['first', 'second', 'third']);
  });
}

test('permanent errors and active cancellation each release a slot', async (t) => {
  const { service, started, enqueue } = fixture(t);
  const gate = Promise.withResolvers();
  const failed = enqueue('failed', () => { throw Object.assign(new Error('permanent'), { code: 'ENOSPC' }); });
  const cancelled = enqueue('cancelled', () => gate.promise);
  const next = enqueue('next', () => 'completed');
  await assert.rejects(failed.promise, /permanent/);
  await settle();
  assert.deepEqual(started, ['failed', 'cancelled']);
  assert.equal(service.cancel(cancelled.jobId), true);
  gate.resolve();
  await assert.rejects(cancelled.promise);
  assert.equal(service.state().jobs.find((item) => item.id === cancelled.jobId).status, 'cancelled');
  await settle();
  assert.deepEqual(started, ['failed', 'cancelled', 'next']);
  assert.equal(await next.promise, 'completed');
});

test('future retry waits while queued work drains, then pause and window gate its wake', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = new Date(2026, 10, 22, 12, 0).getTime();
  const { service, started, enqueue } = fixture(t, { now: () => clock });
  let attempts = 0;
  service.registerExecutor('retry-fixture', () => async () => {
    started.push('retry');
    if (++attempts === 1) throw new Error('retry later');
    return 'retried';
  });
  const retry = service.enqueue('fixture', { descriptor: { kind: 'retry-fixture' }, maxAttempts: 2 });
  retry.promise.catch(() => {});
  const direct = enqueue('direct', () => 'direct');
  await settle();
  assert.deepEqual(started, ['retry', 'direct']);
  assert.equal(await direct.promise, 'direct');
  assert.equal(service.state().retryingCount, 1);
  service.pause();
  clock += 2_000;
  t.mock.timers.tick(2_000);
  await settle();
  assert.equal(attempts, 1);
  service.setPolicy({ windowStart: '13:00', windowEnd: '14:00' });
  service.resume();
  await settle();
  assert.equal(attempts, 1);
  clock += 60 * 60 * 1_000;
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(attempts, 2);
  assert.equal(await retry.promise, 'retried');
});

test('lowering concurrency lets active jobs finish and observes pause before further work', async (t) => {
  const { service, started, enqueue } = fixture(t, { maxConcurrent: 2 });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  enqueue('first', () => first.promise);
  enqueue('second', () => second.promise);
  const last = enqueue('last', () => 'last');
  await settle();
  service.setConcurrent(1);
  first.resolve();
  await settle();
  assert.deepEqual(started, ['first', 'second']);
  service.pause();
  second.resolve();
  await settle();
  assert.deepEqual(started, ['first', 'second']);
  service.resume();
  assert.equal(await last.promise, 'last');
});

test('close stops pending work and an interrupted descriptor requires explicit retry after reopen', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-transfer-drain-'));
  const storageFile = path.join(root, 'queue.json');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createTransferService({ ftp: {}, storageFile });
  service.setPolicy({ windowStart: '13:00', windowEnd: '14:00' });
  const runs = [];
  service.registerExecutor('journal-fixture', ({ label }) => async () => { runs.push(label); });
  const queued = service.enqueue('fixture', { descriptor: { kind: 'journal-fixture', label: 'restored' } });
  service.close();
  await settle();
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(runs, []);

  const reopened = createTransferService({ ftp: {}, storageFile });
  try {
    const performed = Promise.withResolvers();
    reopened.registerExecutor('journal-fixture', ({ label }) => async () => { runs.push(label); performed.resolve(); });
    reopened.setPolicy({});
    await settle();
    assert.deepEqual(runs, []);
    assert.equal(reopened.state().interruptedCount, 1);
    assert.equal(reopened.retry(queued.jobId), true);
    await performed.promise;
    await settle();
    assert.deepEqual(runs, ['restored']);
    assert.equal(reopened.state().jobs[0].status, 'done');
  } finally {
    reopened.close();
  }
});
