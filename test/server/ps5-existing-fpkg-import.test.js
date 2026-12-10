'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createPs5NativePackageService } = require('../../src/services/ps5-native-package-service');
const { PINNED_PS5_BUILDER } = require('../../src/services/ps5-native-pkg-builder-provider');
const { validatePs5NativePackageManifest } = require('../../src/services/ps5-native-package-registration-service');

const TITLE_ID = 'PPSA12345';
const CONTENT_ID = 'UP0001-PPSA12345_00-CHIMERATEST00001';

function writeFih(filename, contentId = CONTENT_ID, imageCount = 1) {
  const fih = Buffer.alloc(0x10000);
  const pfs = Buffer.alloc(0x10000);
  const cnt = Buffer.alloc(0x2900);
  Buffer.from([0x7f, 0x46, 0x49, 0x48]).copy(fih);
  fih[4] = 1;
  fih.writeUInt16LE(3, 6);
  fih.writeUInt32LE(1, 8);
  fih.writeBigUInt64LE(0x10000n, 0x10);
  fih.writeBigUInt64LE(0x10000n, 0x18);
  fih.writeBigUInt64LE(0x20000n, 0x58);
  fih.writeUInt32LE(imageCount, 0xfc);
  const gameDigest = crypto.createHash('sha3-256').update(pfs).digest();
  for (const offset of [0x30, 0x70, 0xd0]) gameDigest.copy(fih, offset);
  Buffer.from([0x7f, 0x43, 0x4e, 0x54]).copy(cnt);
  cnt.writeUInt32BE(1, 0x10);
  cnt.writeUInt16BE(1, 0x14);
  cnt.writeUInt16BE(1, 0x16);
  cnt.writeUInt32BE(0x2000, 0x18);
  cnt.writeBigUInt64BE(0x2000n, 0x20);
  cnt.writeBigUInt64BE(0x900n, 0x28);
  Buffer.from(contentId, 'ascii').copy(cnt, 0x40, 0, 0x30);
  cnt.writeUInt32BE(0x20, 0x2000);
  cnt.writeUInt32BE(0x2100, 0x2010);
  cnt.writeUInt32BE(0x800, 0x2014);
  for (const [record, offset] of [0x000, 0x180, 0x300, 0x480, 0x600].entries())
    crypto.createHash('sha256').update(`${contentId}:${record}`).digest().copy(cnt, 0x2100 + offset);
  crypto.createHash('sha3-256').update(cnt.subarray(0, 0xfe0)).digest().copy(cnt, 0xfe0);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, Buffer.concat([fih, pfs, cnt]));
}

function semanticProbe() {
  return {
    available: true,
    pinned: true,
    clean: true,
    ...PINNED_PS5_BUILDER,
    capabilities: {
      packageInspection: true,
      packageValidation: true,
      finalizedFihOutput: true,
    },
  };
}

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-ps5-import-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const libraryRoot = path.join(root, 'library');
  const outputRoot = path.join(root, 'vault');
  fs.mkdirSync(libraryRoot, { recursive: true });
  fs.mkdirSync(outputRoot, { recursive: true });
  const registrations = [];
  const provider = overrides.provider || {
    probe: async () => semanticProbe(),
    build: async () => { throw new Error('build must not run for an existing package import'); },
    inspectPackage: async () => ({
      ok: true,
      operation: 'inspect-package',
      type: 'FullDebug',
      contentId: CONTENT_ID,
      fih: { SignedByte: 0x7f, FormatVersion: 1, PfsImageOffset: 0x10000, PfsImageSize: 0x10000, EmbeddedCntOffset: 0x20000 },
      entryCount: 1,
    }),
    validatePackage: async () => ({
      ok: true,
      operation: 'validate-package',
      accepted: true,
      hasWarnings: false,
      checks: [],
      consoleCryptographicAcceptance: { status: 'unproven' },
      consoleLaunch: { status: 'unproven' },
    }),
  };
  const service = createPs5NativePackageService({
    allowedRoots: () => [libraryRoot, outputRoot],
    outputRoot,
    stateFile: path.join(root, 'state', 'jobs.json'),
    provider,
    importProvider: overrides.importProvider,
    capacityReservations: overrides.capacityReservations,
    registrar: async manifest => {
      registrations.push(manifest);
      if (overrides.registrar) return overrides.registrar(manifest);
      return { packageSetId: 501, titleId: 77, volumeId: 9 };
    },
    idFactory: () => 'existing-fpkg-import-1',
    now: () => 1_800_000_000_000,
  });
  return { root, libraryRoot, outputRoot, registrations, provider, service };
}

test('registers an existing finalized PS5 FIH package where it is, without a store copy or install claims', async t => {
  const f = fixture(t);
  const source = path.join(f.libraryRoot, 'owned-game.pkg');
  writeFih(source);
  const sourceHash = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
  const samples = [];

  const result = await f.service.importPackage({
    filePath: source,
    expectedTitleId: TITLE_ID,
    title: 'Owned fixture',
  }, sample => samples.push(sample));

  assert.equal(result.status, 'artifact_registered');
  assert.ok(samples.some(sample => sample.phase === 'hash' && sample.bytesRead === fs.statSync(source).size && sample.totalBytes === sample.bytesRead));
  assert.equal(samples.at(-1).phase, 'register');
  assert.equal(result.registration.packageSetId, 501);
  assert.equal(result.titleId, TITLE_ID);
  assert.equal(result.contentId, CONTENT_ID);
  assert.equal(result.launchVerified, false);
  assert.equal(result.productionRestorable, false);
  assert.equal(fs.existsSync(source), true);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'), sourceHash);
  // 2026-11-19: a 108 GB copy into the store filled the server's cache pool; a library package is registered in place.
  assert.equal(fs.realpathSync(result.outputPath), fs.realpathSync(source));
  assert.deepEqual(fs.readdirSync(f.outputRoot).filter(name => name !== '.import-staging'), []);
  assert.equal(result.importInPlace, true);
  assert.equal(result.importRoot, path.dirname(fs.realpathSync(source)));

  assert.equal(f.registrations.length, 1);
  const manifest = f.registrations[0];
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.kind, 'chimera.ps5-fpkg-import.v1');
  assert.equal(manifest.title.titleId, TITLE_ID);
  assert.equal(manifest.packageFormat.container, 'FIH');
  assert.equal(manifest.packageFormat.licenseFree, 'unknown');
  assert.equal(manifest.source.kind, 'user-imported-finalized-fih');
  assert.equal(manifest.source.sha256, sourceHash);
  assert.equal(manifest.evidence.consoleInstall.status, 'unproven');
  assert.equal(manifest.evidence.consoleLaunch.status, 'unproven');
  assert.equal(manifest.launchVerified, false);
  assert.equal(manifest.productionRestorable, false);
  assert.equal(validatePs5NativePackageManifest(manifest, { outputRoot: f.libraryRoot, verifyArtifacts: true }), manifest);
});

test('imports a finalized base with a different FIH header count and rejects an invalid CNT seal', async t => {
  const f = fixture(t);
  const source = path.join(f.libraryRoot, 'another-owned-game.pkg');
  writeFih(source, CONTENT_ID, 9);
  const damaged = path.join(f.libraryRoot, 'damaged.pkg');
  const bytes = fs.readFileSync(source);
  bytes[0x20fe0] ^= 1;
  fs.writeFileSync(damaged, bytes);

  await assert.rejects(f.service.importPackage({ filePath: damaged, expectedTitleId: TITLE_ID }), error => {
    assert.equal(error.code, 'PS5_FPKG_IMPORT_NOT_INSTALLABLE');
    assert.ok(error.details.validation.errors.some(issue => issue.code === 'CNT_HEADER_SEAL'));
    return true;
  });
  assert.equal(f.registrations.length, 0);

  const result = await f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID });
  assert.equal(result.status, 'artifact_registered');
  assert.equal(result.launchVerified, false);
  assert.equal(f.service.inspectPackage(source).validation.imageCount, 9);
});

test('an existing package remains active while its registrar is still working', async t => {
  let entered;
  const registering = new Promise(resolve => { entered = resolve; });
  let finish;
  const complete = new Promise(resolve => { finish = resolve; });
  const f = fixture(t, { registrar: () => { entered(); return complete; } });
  const source = path.join(f.libraryRoot, 'owned-game.pkg');
  writeFih(source);
  const importing = f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID });
  try {
    await Promise.race([registering, importing]);
    assert.equal(f.service.list()[0].status, 'registration_pending');
    assert.equal(f.service.list()[0].registrationRunning, true);
  } finally {
    finish({ packageSetId: 501 });
    await importing;
  }
  assert.equal(f.service.list()[0].status, 'artifact_registered');
});

test('a package already inside the store is still copied, and only when the store has room for it', async t => {
  const f = fixture(t);
  const inbox = path.join(f.outputRoot, 'inbox'); fs.mkdirSync(inbox, { recursive: true });
  const source = path.join(inbox, 'store-game.pkg');
  writeFih(source);
  const realStatfs = fs.statfsSync;
  fs.statfsSync = () => ({ bavail: 1, bsize: 4096 });
  t.after(() => { fs.statfsSync = realStatfs; });
  await assert.rejects(f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID }), error => error.code === 'PS5_FPKG_IMPORT_NO_SPACE');
  assert.equal(f.registrations.length, 0);
  fs.statfsSync = () => ({ bavail: 5_000_000, bsize: 4096 });
  const result = await f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID });
  assert.equal(result.importInPlace, undefined);
  assert.notEqual(fs.realpathSync(result.outputPath), fs.realpathSync(source));
  assert.equal(path.relative(f.outputRoot, result.outputPath).startsWith('..'), false);
});

test('existing package import refuses a changed hash-bound managed source', async t => {
  const f = fixture(t);
  const source = path.join(f.libraryRoot, 'bound.pkg');
  writeFih(source);
  await assert.rejects(f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID, expectedSha256: 'f'.repeat(64) }),
    error => error.code === 'PS5_FPKG_IMPORT_HASH_MISMATCH');
  assert.equal(f.registrations.length, 0);
  assert.deepEqual(fs.readdirSync(f.outputRoot), []);
});

test('binds an imported package to the exact title encoded in its content ID', async t => {
  const f = fixture(t);
  const source = path.join(f.libraryRoot, 'wrong-title.pkg');
  writeFih(source);

  await assert.rejects(
    f.service.importPackage({ filePath: source, expectedTitleId: 'PPSA54321' }),
    error => error.code === 'PS5_FPKG_TITLE_MISMATCH',
  );
  assert.equal(f.registrations.length, 0);
});

test('rejects .ffpkg, CNT/unknown package files, paths outside managed roots and upstream validation failure', async t => {
  const f = fixture(t);
  const disguised = path.join(f.libraryRoot, 'mount.ffpkg');
  writeFih(disguised);
  await assert.rejects(
    f.service.importPackage({ filePath: disguised, expectedTitleId: TITLE_ID }),
    error => error.code === 'PS5_FPKG_IMPORT_NOT_INSTALLABLE',
  );

  const unknown = path.join(f.libraryRoot, 'unknown.pkg');
  fs.writeFileSync(unknown, Buffer.from('not a FIH package'));
  await assert.rejects(
    f.service.importPackage({ filePath: unknown, expectedTitleId: TITLE_ID }),
    error => error.code === 'PS5_FPKG_IMPORT_NOT_INSTALLABLE',
  );

  const lih = path.join(f.libraryRoot, 'original-component.pkg');
  fs.writeFileSync(lih, Buffer.from([0x7f, 0x4c, 0x49, 0x48]));
  await assert.rejects(
    f.service.importPackage({ filePath: lih, expectedTitleId: TITLE_ID }),
    error => error.code === 'PS5_FPKG_IMPORT_NOT_INSTALLABLE' && /LIH.*FIH/.test(error.message),
  );

  const outside = path.join(f.root, 'outside.pkg');
  writeFih(outside);
  await assert.rejects(
    f.service.importPackage({ filePath: outside, expectedTitleId: TITLE_ID }),
    error => error.code === 'PS5_BACKUP_CONTAINMENT',
  );

  const rejected = fixture(t, {
    provider: {
      probe: async () => semanticProbe(),
      build: async () => { throw new Error('build must not run'); },
      inspectPackage: async () => ({ ok: true, type: 'FullDebug', contentId: CONTENT_ID, fih: {}, entryCount: 1 }),
      validatePackage: async () => ({ ok: false, accepted: false, checks: [{ name: 'fixture', accepted: false }] }),
    },
  });
  const rejectedSource = path.join(rejected.libraryRoot, 'rejected.pkg');
  writeFih(rejectedSource);
  await assert.rejects(
    rejected.service.importPackage({ filePath: rejectedSource, expectedTitleId: TITLE_ID }),
    error => error.code === 'PS5_FPKG_VALIDATION_FAILED',
  );
  assert.equal(rejected.registrations.length, 0);
});

test('rejects symlink package sources before semantic inspection', async t => {
  const f = fixture(t);
  const target = path.join(f.libraryRoot, 'target.pkg');
  const link = path.join(f.libraryRoot, 'linked.pkg');
  writeFih(target);
  try {
    fs.symlinkSync(target, link);
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) return;
    throw error;
  }
  await assert.rejects(
    f.service.importPackage({ filePath: link, expectedTitleId: TITLE_ID }),
    error => error.code === 'PS5_FPKG_IMPORT_SYMLINK',
  );
  assert.equal(f.registrations.length, 0);
});

test('schema v3 import provenance cannot claim builder-generated license-free evidence or mismatched title identity', async t => {
  const f = fixture(t);
  const source = path.join(f.libraryRoot, 'manifest.pkg');
  writeFih(source);
  await f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID });
  const manifest = f.registrations[0];

  const fakeLicense = structuredClone(manifest);
  fakeLicense.packageFormat.licenseFree = true;
  assert.throws(() => validatePs5NativePackageManifest(fakeLicense), error => error.code === 'PS5_PACKAGE_MANIFEST');

  const mismatch = structuredClone(manifest);
  mismatch.title.titleId = 'PPSA54321';
  assert.throws(() => validatePs5NativePackageManifest(mismatch), error => error.code === 'PS5_PACKAGE_MANIFEST');

  const fakeInstall = structuredClone(manifest);
  fakeInstall.evidence.consoleInstall.status = 'installed';
  assert.throws(() => validatePs5NativePackageManifest(fakeInstall), error => error.code === 'PS5_PACKAGE_MANIFEST');
});


test('existing package import uses its fixed semantic inspector independently of plaintext build selection', async t => {
  const semantic = fixture(t).provider;
  const builder = { probe: async () => ({available:true,capabilities:{packageInspection:false}}), build: async () => { throw new Error('no conversion'); } };
  const f = fixture(t, { provider: builder, importProvider: semantic });
  const source = path.join(f.libraryRoot, 'existing.pkg'); writeFih(source);
  const job = await f.service.importPackage({filePath:source,expectedTitleId:TITLE_ID});
  assert.equal(job.status, 'artifact_registered');
  assert.equal(job.manifest.inspector.product, PINNED_PS5_BUILDER.product);
});

test('a same-volume import copy competes for the shared capacity budget', async t => {
  const calls = [];
  const f = fixture(t, { capacityReservations: {
    async withReservationForPath(request) {
      calls.push(request);
      throw Object.assign(new Error('Capacity is reserved by a builder'), { code: 'STORAGE_CAPACITY_RESERVED' });
    },
  } });
  const source = path.join(f.outputRoot, 'inbox', 'sample.pkg');
  writeFih(source);
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 5_000_000, bsize: 4096 }));
  await assert.rejects(f.service.importPackage({ filePath: source, expectedTitleId: TITLE_ID }), { code: 'STORAGE_CAPACITY_RESERVED' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].purpose, 'native-package-import');
  assert.equal(calls[0].path, f.outputRoot);
  assert.ok(calls[0].requiredBytes > 10 * 1024 ** 3);
  assert.equal(f.registrations.length, 0);
  assert.equal(fs.existsSync(path.join(f.outputRoot, '.import-staging')), false);
});

test('a crashed native import can release its expired capacity without deleting partial bytes', { timeout: 10000 }, async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { createStorageReservationService } = require('../../src/services/storage-reservation-service');
  const f = fixture(t);
  const stateFile = path.join(f.root, 'state', 'jobs.json');
  const reservationFile = path.join(f.root, 'capacity.json');
  const stage = path.join(f.outputRoot, '.import-staging', 'existing-fpkg-import-1', 'partial.pkg');
  let now = 1_800_000_000_000;
  const child = spawn(process.execPath, ['-e', `
    const [leaseModule, storageModule, stateFile, reservationFile, root, stage] = process.argv.slice(1);
    const fs = require('node:fs');
    const path = require('node:path');
    const now = () => 1_800_000_000_000;
    const lease = require(leaseModule).createJobExecutionLease(stateFile, { now, lockSuffix: '.native-import-existing-fpkg-import-1.execution.lock' });
    lease.acquire();
    const reservations = require(storageModule).createStorageReservationService({ stateFile: reservationFile, now });
    const reservation = reservations.acquireForPath({ ownerId: 'native-import:existing-fpkg-import-1', path: root,
      requiredBytes: 16, ttlMs: 1000, purpose: 'native-package-import' });
    fs.mkdirSync(path.dirname(stage), { recursive: true });
    fs.writeFileSync(stage, 'partial');
    process.send(reservation.id);
    process.on('message', () => process.exit(0));
  `, require.resolve('../../src/services/job-execution-lease'), require.resolve('../../src/services/storage-reservation-service'),
    stateFile, reservationFile, fs.realpathSync(f.outputRoot), stage], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = once(child, 'exit');
  t.after(() => child.kill());
  const id = await Promise.race([once(child, 'message').then(([value]) => value), exited.then(() => assert.fail('import worker stopped early'))]);
  now += 1001;
  const reservations = createStorageReservationService({
    stateFile: reservationFile, reconcileOwner: f.service.inspectCapacityOwner, now: () => now,
  });
  await assert.rejects(reservations.planReconciliation({ id }), { code: 'PS5_PACKAGE_STATE_OWNED' });
  child.kill();
  await exited;
  const plan = await reservations.planReconciliation({ id });
  const result = await reservations.applyReconciliation({ id, planToken: plan.planToken, confirmation: 'RECONCILE STORAGE ' + id });
  assert.equal(result.released, true);
  assert.equal(reservations.list().outstandingCount, 0);
  assert.equal(fs.readFileSync(stage, 'utf8'), 'partial');
});
