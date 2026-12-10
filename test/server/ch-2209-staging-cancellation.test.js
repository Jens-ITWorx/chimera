'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, addAbortSignal } = require('node:stream');
const { test } = require('node:test');
const { createImportStagingService } = require('../../src/services/import-staging-service');

const owner = 'fixture';
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, hooks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-staging-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = ['first.pkg', 'second.pkg'].map((relativePath) => {
    const file = path.join(root, relativePath);
    fs.writeFileSync(file, 'abc');
    return { relativePath, path: file, size: 3 };
  });
  const events = [];
  const stageRoot = path.join(root, 'staging');
  const options = {
    root: stageRoot,
    hooks,
    uploadStore: { openUploaded: (id) => ({ id, files }) },
    emit: (channel, job) => events.push({ channel, state: job.state }),
  };
  return {
    stageRoot, events, service: createImportStagingService(options),
    reopen: () => createImportStagingService(options),
  };
}

test('immediate cancel stops the worker before the first copy', async (t) => {
  const f = fixture(t);
  const copy = t.mock.method(fs.promises, 'copyFile', fs.promises.copyFile);
  const creation = f.service.createFromUpload({ uploadSessionId: 'upload', owner });
  const [job] = f.service.list(owner);
  const cancellation = f.service.cancel(job.id, owner);
  assert.deepEqual((await Promise.all([creation, cancellation])).map(({ state }) => state), ['cancelled', 'cancelled']);
  assert.equal(copy.mock.callCount(), 0);
  assert.equal(f.service.get(job.id, owner).state, 'cancelled');
});

test('concurrent cancel requests wait until the active copy closes and stop all later components', async (t) => {
  const f = fixture(t);
  const blocked = Promise.withResolvers();
  const started = Promise.withResolvers();
  const original = fs.promises.copyFile;
  const copy = t.mock.method(fs.promises, 'copyFile', async (...args) => {
    started.resolve();
    await blocked.promise;
    return original(...args);
  });
  const creation = f.service.createFromUpload({ uploadSessionId: 'upload', owner });
  await started.promise;
  const [job] = f.service.list(owner);
  const payload = path.join(f.stageRoot, job.id, 'payload');
  const first = f.service.cancel(job.id, owner);
  const second = f.service.cancel(job.id, owner);
  try {
    assert.equal(first, second);
    await settle();
    assert.equal(fs.existsSync(payload), true);
    assert.equal(f.events.some(({ state }) => state === 'cancelled'), false);
  } finally {
    blocked.resolve();
    await Promise.allSettled([first, second, creation]);
  }
  assert.equal(copy.mock.callCount(), 1);
  const results = await Promise.all([creation, first, second]);
  assert.deepEqual(results.map(({ state }) => state), ['cancelled', 'cancelled', 'cancelled']);
  assert.equal(fs.existsSync(payload), false);
  assert.equal(f.reopen().get(job.id, owner).state, 'cancelled');
  assert.equal(f.events.filter(({ state }) => state === 'cancelled').length, 1);
});

test('cancel aborts an in-progress hash before another file starts', async (t) => {
  const f = fixture(t);
  const hashing = Promise.withResolvers();
  const stream = new PassThrough();
  const reads = t.mock.method(fs, 'createReadStream', (_file, { signal } = {}) => {
    if (signal) addAbortSignal(signal, stream);
    stream.write('a');
    hashing.resolve();
    return stream;
  });
  const creation = f.service.createFromUpload({ uploadSessionId: 'upload', owner });
  await hashing.promise;
  const [job] = f.service.list(owner);
  const cancellation = f.service.cancel(job.id, owner);
  await settle();
  if (!stream.destroyed) stream.end('bc');
  assert.equal((await cancellation).state, 'cancelled');
  assert.equal((await creation).state, 'cancelled');
  assert.equal(reads.mock.callCount(), 1);
});

test('cancel between components retains the first component as history and copies no second file', async (t) => {
  const reachedSecond = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  const f = fixture(t, { beforeCopy: ({ relativePath }) => {
    if (relativePath === 'second.pkg') { reachedSecond.resolve(); return releaseSecond.promise; }
  } });
  const copy = t.mock.method(fs.promises, 'copyFile', fs.promises.copyFile);
  const creation = f.service.createFromUpload({ uploadSessionId: 'upload', owner });
  await reachedSecond.promise;
  const [job] = f.service.list(owner);
  const cancellation = f.service.cancel(job.id, owner);
  releaseSecond.resolve();
  const cancelled = await cancellation;
  assert.equal(copy.mock.callCount(), 1);
  assert.equal(cancelled.state, 'cancelled');
  assert.deepEqual(cancelled.components.map(({ relativePath }) => relativePath), ['first.pkg']);
  assert.equal((await creation).state, 'cancelled');
});

test('reopening a job with a durable cancellation intent completes cleanup', async (t) => {
  const f = fixture(t);
  const job = await f.service.createFromUpload({ uploadSessionId: 'upload', owner });
  assert.equal(job.state, 'quarantined');
  const journal = path.join(f.stageRoot, job.id, 'job.json');
  const state = JSON.parse(fs.readFileSync(journal, 'utf8'));
  fs.writeFileSync(journal, JSON.stringify({ ...state, cancellationRequestedAt: Date.now() }));
  const reopened = f.reopen();
  assert.equal(reopened.get(job.id, owner).state, 'cancelled');
  assert.equal(fs.existsSync(path.join(f.stageRoot, job.id, 'payload')), false);
  assert.equal((await reopened.cancel(job.id, owner)).state, 'cancelled');
  assert.equal(f.events.filter(({ state }) => state === 'cancelled').length, 1);
});
