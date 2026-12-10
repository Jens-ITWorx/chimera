'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createImportStagingService } = require('../../src/services/import-staging-service');
const { createStorageReservationService } = require('../../src/services/storage-reservation-service');

function fixture(t, { freeBytes = 3, hooks } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-import-idempotency-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stageRoot = path.join(root, 'staging');
  const input = path.join(root, 'uploaded.part');
  const managed = path.join(root, 'managed');
  const observations = [];
  const capacityFile = path.join(root, 'reservations.json');
  fs.mkdirSync(managed);
  fs.writeFileSync(input, 'abc');
  const reserve = () => createStorageReservationService({
    stateFile: capacityFile,
    observePath: (target) => {
      observations.push(target);
      const publication = target.startsWith(managed + path.sep) || target === managed;
      return { poolKey: publication ? 'fixture-publication-pool' : 'fixture-staging-pool', canonicalPath: target, anchorPath: root,
        freeBytes: typeof freeBytes === 'function' ? freeBytes(publication) : freeBytes,
        observedAt: Date.now(), source: 'fixture', anchorDev: 1, anchorIno: 2 };
    },
  });
  const open = (reservationService = reserve()) => createImportStagingService({
    root: stageRoot, hooks, reservationService, managedRoots: () => [{ id: 'primary', path: managed }],
    uploadStore: { openUploaded: (id, owner) => {
      if (!fs.existsSync(input)) throw new Error('Fixture upload expired');
      return { id, files: [{ path: input, relativePath: 'game.pkg', size: 3 }], owner };
    } },
  });
  return { stageRoot, observations, reserve, open, input, managed };
}

const request = { owner: 'first-user', uploadSessionId: 'upload-1', idempotencyKey: 'request-1' };

test('parallel retries use one job and one copy and keep the result after reopening', async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let copies = 0;
  const f = fixture(t, { hooks: { beforeCopy: () => { copies++; started.resolve(); return release.promise; } } });
  const service = f.open();
  const first = service.createFromUpload(request);
  await started.promise;
  const second = service.createFromUpload(request);
  assert.equal(service.list(request.owner).length, 1);
  release.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b);
  assert.equal(copies, 1);
  assert.equal(fs.readFileSync(path.join(f.stageRoot, a.id, 'payload', 'game.pkg'), 'utf8'), 'abc');
  fs.rmSync(f.input);
  assert.equal((await f.open().createFromUpload(request)).id, a.id);
  assert.equal(f.reserve().list({ outstandingOnly: true }).outstandingCount, 0);
});

test('a retry resumes the same interrupted job and replaces its durable reservation', async (t) => {
  const f = fixture(t);
  const created = await f.open().createFromUpload(request);
  const directory = path.join(f.stageRoot, created.id);
  const journal = path.join(directory, 'job.json');
  const previous = JSON.parse(fs.readFileSync(journal, 'utf8'));
  previous.state = 'staging';
  fs.writeFileSync(journal, JSON.stringify(previous));
  fs.writeFileSync(path.join(directory, 'payload', 'game.pkg'), 'part');
  const priorProcess = f.reserve();
  priorProcess.acquireForPath({ ownerId: 'import-staging:' + created.id, path: directory, requiredBytes: 3 });
  const resumed = await f.open().createFromUpload(request);
  assert.equal(resumed.id, created.id);
  assert.equal(resumed.quarantine.code, 'awaiting-validation');
  assert.equal(fs.readFileSync(path.join(directory, 'payload', 'game.pkg'), 'utf8'), 'abc');
  assert.equal(f.reserve().list({ outstandingOnly: true }).outstandingCount, 0);
  assert.ok(f.reserve().list().items.some(({ outcome }) => outcome === 'superseded-after-restart'));
});

test('cancelling a recovered job releases its abandoned capacity after cleanup', async (t) => {
  const f = fixture(t);
  const created = await f.open().createFromUpload(request);
  const directory = path.join(f.stageRoot, created.id);
  f.reserve().acquireForPath({ ownerId: 'import-staging:' + created.id, path: directory, requiredBytes: 3 });
  const reopened = f.open();
  assert.equal((await reopened.cancel(created.id, request.owner)).state, 'cancelled');
  assert.equal(fs.existsSync(path.join(directory, 'payload')), false);
  assert.equal(f.reserve().list({ outstandingOnly: true }).outstandingCount, 0);
});

test('normalized publication reserves only its extra copy on the destination pool', async (t) => {
  let destinationSpace = 0;
  const f = fixture(t, { freeBytes: publication => publication ? destinationSpace : 3 });
  const service = f.open();
  const staged = await service.createFromUpload(request);
  const { createImportClassifierService } = require('../../src/services/import-classifier-service');
  const { createPortableManifestService } = require('../../src/services/portable-manifest-service');
  const field = value => ({ value, source: 'fixture', confidence: 'high', observedAt: 1 });
  const classifier = createImportClassifierService({ stagingStore: service, packageInspector: () => ({
    titleId: field('PPSA12345'), contentId: field('UP0001-PPSA12345_00-CHIMERATEST00001'),
    version: field('01.000.000'), componentType: field('base'),
  }) });
  assert.equal((await classifier.classify(staged.id, request.owner)).status, 'classified');
  const { manifest } = createPortableManifestService({ stagingStore: service }).create(staged.id, request.owner);
  service.markReady(staged.id, request.owner, { inspectionPassed: true, userValidated: true });
  const destination = { managedRootId: 'primary', relativePath: manifest.destination.relativePath };
  await assert.rejects(service.finalize(staged.id, request.owner, destination), {
    code: 'STORAGE_CAPACITY_RESERVED', statusCode: 507,
  });
  assert.equal(fs.existsSync(path.join(f.managed, destination.relativePath)), false);
  assert.equal(fs.readFileSync(path.join(f.stageRoot, staged.id, 'payload', 'game.pkg'), 'utf8'), 'abc');
  destinationSpace = 64 * 1024;
  assert.equal((await service.finalize(staged.id, request.owner, destination)).state, 'finalized');
  const { items } = f.reserve().list();
  assert.ok(items.some(item => item.purpose === 'import-publication' && item.poolKey === 'fixture-publication-pool'));
  assert.ok(items.some(item => item.purpose === 'import-staging' && item.requiredBytes === 3));
  assert.equal(f.reserve().list({ outstandingOnly: true }).outstandingCount, 0);
});

test('a distinct filesystem still refuses atomic publication before copying', async (t) => {
  const f = fixture(t);
  const service = f.open();
  const staged = await service.createFromUpload(request);
  service.markReady(staged.id, request.owner, { inspectionPassed: true, userValidated: true });
  const parent = path.join(f.managed, 'Games');
  const original = fs.statSync;
  const fsBoundary = t.mock.method(fs, 'statSync', (filename, options) => {
    const stat = original(filename, options);
    if (filename === parent) stat.dev++;
    return stat;
  });
  try {
    await assert.rejects(service.finalize(staged.id, request.owner, { managedRootId: 'primary', relativePath: 'Games/Example' }));
  } finally {
    fsBoundary.mock.restore();
  }
  assert.equal(service.get(staged.id, request.owner).quarantine.code, 'atomic-unavailable');
  assert.equal(fs.existsSync(path.join(parent, 'Example')), false);
  assert.equal(fs.readFileSync(path.join(f.stageRoot, staged.id, 'payload', 'game.pkg'), 'utf8'), 'abc');
  assert.ok(!f.reserve().list().items.some(({ purpose }) => purpose === 'import-publication'));
});

test('reused keys are owner-scoped and incompatible uploads are rejected', async (t) => {
  const f = fixture(t);
  const service = f.open();
  const first = await service.createFromUpload(request);
  await assert.rejects(service.createFromUpload({ ...request, uploadSessionId: 'upload-2' }), { code: 'IMPORT_REQUEST_CONFLICT' });
  const second = await service.createFromUpload({ ...request, owner: 'second-user' });
  const third = await service.createFromUpload({ ...request, idempotencyKey: 'explicit-new-request' });
  assert.equal(new Set([first.id, second.id, third.id]).size, 3);
});

test('capacity is reserved before copy and outstanding space prevents a separate request', async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let copies = 0;
  const f = fixture(t, { hooks: { beforeCopy: () => { copies++; started.resolve(); return release.promise; } } });
  const leaseStore = f.reserve();
  const service = f.open(leaseStore);
  const first = service.createFromUpload(request);
  await started.promise;
  try {
    assert.equal(leaseStore.list({ outstandingOnly: true }).outstandingCount, 1);
    const second = await service.createFromUpload({ ...request, idempotencyKey: 'different-request' });
    assert.equal(second.quarantine.code, 'STORAGE_CAPACITY_RESERVED');
    assert.equal(copies, 1);
  } finally {
    release.resolve();
    await first;
  }
  assert.equal(leaseStore.list({ outstandingOnly: true }).outstandingCount, 0);
});
