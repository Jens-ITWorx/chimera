'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPs5FolderConversionService, copyPackage } = require('../../src/services/ps5-folder-conversion-service');

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-folder-conversion-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'owned-game'); fs.mkdirSync(folder);
  fs.mkdirSync(path.join(folder, 'sce_sys')); fs.writeFileSync(path.join(folder, 'sce_sys', 'param.json'), JSON.stringify({titleId:'PPSA01234',contentId:'UP0001-PPSA01234_00-CHIMERATEST00001'}));
  fs.writeFileSync(path.join(folder, 'eboot.bin'), 'fixture');
  const copy = { id: 7, relativePath: 'owned-game', copyType: 'folder', baseVersion: '01.000.000', sizeBytes: 42, availabilityState: 'available', volume: { id: 2, mountPath: root, stableVolumeKey: 'fixture-volume' }, device: { id: 3, stableFingerprint: 'fixture-device', displayName: 'Game storage' } };
  const title = { game_id: 'PPSA01234', localCopies: [copy] }; const calls = []; const jobs = new Map();
  const packages = {
    create: async (input, sourceSelection) => { calls.push(input); const job = { id: 'job-1', titleId: input.expectedTitleId, sourcePath: input.sourcePath, status: 'package_ready', blockers: [], sourceSelection }; jobs.set(job.id, job); return job; },
    get: id => jobs.get(id), start: id => { calls.push({ start: id }); return { ...jobs.get(id), accepted: true }; },
  };
  const io = { copy: copyPackage };
  const service = createPs5FolderConversionService({ copyArtifact: (...args) => io.copy(...args), listTitles: () => ({ items: [title] }), allowedRoots: () => [root], packages, ...overrides });
  return { io, root, folder, copy, title, packages, calls, jobs, service };
}

test('registered folders can be prepared and explicitly built without a console provider', async t => {
  const f = fixture(t); const [source] = f.service.sources({ titleId: 'PPSA01234' });
  assert.equal(source.copyId, '7'); assert.equal(source.version, '01.000.000'); assert.equal(source.label.includes('Game storage'), true);
  const legacyIdentity = ['PPSA01234', 7, 2, 'fixture-volume', 3, 'fixture-device', f.folder, f.folder, '01.000.000'];
  assert.equal(source.sourceKey, require('node:crypto').createHash('sha256').update(JSON.stringify(legacyIdentity)).digest('hex'));
  const selection = { titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey };
  const job = await f.service.prepare(selection);
  assert.equal(job.status, 'package_ready'); assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].sourcePath, f.folder); assert.equal(f.calls[0].expectedTitleId, 'PPSA01234');
  const result = f.service.start({ ...selection, jobId: job.id });
  assert.equal(result.accepted, true); assert.deepEqual(f.calls[1], { start: job.id });
});

test('stale copy mapping, device identity and caller-selected paths cannot create a job', async t => {
  for (const change of [f => { f.copy.relativePath = 'elsewhere'; }, f => { f.copy.device.stableFingerprint = 'replacement'; }, f => { f.copy.volume.id = 9; }]) {
    const f = fixture(t); const [s] = f.service.sources({ titleId: 'PPSA01234' }); change(f);
    await assert.rejects(f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
    assert.equal(f.calls.length, 0);
  }
  const f = fixture(t); const [s] = f.service.sources({ titleId: 'PPSA01234' });
  await assert.rejects(f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey, sourcePath: f.folder }), { code: 'PS5_FOLDER_INPUT' });
});

test('read-only game storage is reported before scheduling an expensive build', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const original = fs.accessSync;
  fs.accessSync = () => { throw Object.assign(new Error('read only'), { code: 'EROFS' }); };
  try { await assert.rejects(f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey }), { code: 'PS5_FOLDER_READ_ONLY' }); }
  finally { fs.accessSync = original; }
  assert.equal(f.calls.length, 0);
});

test('unavailable, damaged and package-file copies are never offered as build folders', t => {
  const f = fixture(t);
  for (const patch of [{ copyType: 'pkg' }, { availabilityState: 'missing' }, { integrityState: 'failed' }]) {
    f.title.localCopies = [{ ...f.copy, ...patch }]; assert.deepEqual(f.service.sources({ titleId: 'PPSA01234' }), []);
  }
  f.title.localCopies = [f.copy]; f.copy.volume.availabilityState = 'not_mounted';
  assert.deepEqual(f.service.sources({ titleId: 'PPSA01234' }), []);
});

test('a directory with only a package or incomplete game files is not a conversion source', t => {
  const f = fixture(t);
  fs.rmSync(path.join(f.folder, 'sce_sys'), { recursive: true });
  fs.writeFileSync(path.join(f.folder, 'game.pkg'), 'package');
  assert.deepEqual(f.service.sources({ titleId: f.title.game_id }), []);
});

test('a known app0 wrapper is resolved without mutating the original folder', async t => {
  const f = fixture(t); const child = path.join(f.folder, 'PPSA01234-app0'); fs.mkdirSync(child);
  fs.renameSync(path.join(f.folder, 'sce_sys'), path.join(child, 'sce_sys'));
  fs.renameSync(path.join(f.folder, 'eboot.bin'), path.join(child, 'eboot.bin'));
  const [s] = f.service.sources({ titleId: 'PPSA01234' });
  await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  assert.equal(f.calls[0].sourcePath, child); assert.equal(fs.existsSync(path.join(child, 'sce_sys', 'param.json')), true);
  const file = path.join(f.root, 'game.pkg'); fs.writeFileSync(file, 'package');
  const job = [...f.jobs.values()][0];
  const published = await f.service.publish(job, { components: [{ absolutePath: file, size: 7, sha256: require('node:crypto').createHash('sha256').update('package').digest('hex') }] });
  assert.equal(path.dirname(published.manifest.components[0].absolutePath), f.folder);
});

test('a registered nested app0 publishes beside the release directory, never in the shared library root', async t => {
  const f = fixture(t), child = path.join(f.folder, 'PPSA01234-app0'); fs.mkdirSync(child);
  fs.renameSync(path.join(f.folder, 'sce_sys'), path.join(child, 'sce_sys')); f.copy.relativePath = path.join('owned-game', 'PPSA01234-app0');
  fs.renameSync(path.join(f.folder, 'eboot.bin'), path.join(child, 'eboot.bin'));
  const [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const file = path.join(f.root, 'game.pkg'); fs.writeFileSync(file, 'package');
  const output = await f.service.publish(job, { components: [{ absolutePath: file, size: 7, sha256: require('node:crypto').createHash('sha256').update('package').digest('hex') }] });
  assert.equal(path.dirname(output.manifest.components[0].absolutePath), f.folder);
  assert.notEqual(output.root, f.root);
});

test('a direct app0 under a volume stays inside its own game folder', async t => {
  const f = fixture(t), folder = path.join(f.root, 'PPSA01234-app0'); fs.renameSync(f.folder, folder); f.copy.relativePath = 'PPSA01234-app0';
  const [s] = f.service.sources({ titleId: 'PPSA01234' }); const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const file = path.join(f.root, 'game.pkg'); fs.writeFileSync(file, 'package');
  const output = await f.service.publish(job, { components: [{ absolutePath: file, size: 7, sha256: require('node:crypto').createHash('sha256').update('package').digest('hex') }] });
  assert.equal(output.root, folder); assert.notEqual(output.root, f.root);
});

test('an unrelated root file with the generated name is never overwritten', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const file = path.join(f.root, 'built.pkg'); fs.writeFileSync(file, 'package');
  const sha256 = require('node:crypto').createHash('sha256').update('package').digest('hex');
  const existing = path.join(f.folder, 'built.pkg'); fs.writeFileSync(existing, 'my data');
  await assert.rejects(f.service.publish(job, { components: [{ absolutePath: file, size: 7, sha256 }] }), { code: 'PS5_FOLDER_OUTPUT_HASH' });
  assert.equal(fs.readFileSync(existing, 'utf8'), 'my data');
});

test('a reviewed job cannot start after source mapping changes or under another title', async t => {
  const f = fixture(t); const [s] = f.service.sources({ titleId: 'PPSA01234' });
  const selection = { titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey };
  const job = await f.service.prepare(selection); f.jobs.get(job.id).titleId = 'PPSA99999';
  assert.throws(() => f.service.start({ ...selection, jobId: job.id }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  assert.equal(f.calls.length, 1);
});

test('verified output is saved inside the selected game folder, is idempotent and never overwrites an existing package', async t => {
  const { configureHashStore } = require('../../src/hashing');
  const f = fixture(t), [source] = f.service.sources({ titleId: 'PPSA01234' });
  const hashStore = path.join(f.root, 'file-digests.json');
  configureHashStore({ stateFile: hashStore });
  t.after(() => configureHashStore());
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'verified package fixture');
  const component = { absolutePath: artifact, size: fs.statSync(artifact).size, sha256: require('node:crypto').createHash('sha256').update(fs.readFileSync(artifact)).digest('hex') };
  const manifest = { components: [component] };
  const first = await f.service.publish(job, manifest);
  const file = first.manifest.components[0].absolutePath;
  assert.equal(path.dirname(file), f.folder);
  assert.equal(path.basename(file), 'built.pkg');
  assert.equal(fs.readFileSync(file, 'utf8'), 'verified package fixture');
  assert.ok(JSON.parse(fs.readFileSync(hashStore, 'utf8')).entries.some(([identity, digest]) => identity.startsWith(`${file}|`) && digest === manifest.components[0].sha256));
  assert.equal(fs.readFileSync(path.join(f.folder, 'sce_sys/param.json'), 'utf8'), JSON.stringify({titleId:'PPSA01234',contentId:'UP0001-PPSA01234_00-CHIMERATEST00001'}));
  assert.deepEqual((await f.service.publish(job, manifest)).manifest, first.manifest);
  fs.writeFileSync(file, 'unrelated existing content');
  await assert.rejects(f.service.publish(job, manifest), { code: 'PS5_FOLDER_OUTPUT_HASH' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'unrelated existing content');
});

test('successful registration removes only its verified workspace and the empty owned output folder', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'package');
  const manifest = { components: [{ absolutePath: artifact, size: 7, sha256: require('node:crypto').createHash('sha256').update('package').digest('hex') }] };
  const published = await f.service.publish(job, manifest);
  assert.equal(fs.existsSync(path.join(f.folder, 'Chimera Packages')), true);
  assert.equal((await f.service.finalize(job, manifest, published)).state, 'complete');
  job.manifest = manifest;
  fs.mkdirSync(path.join(f.folder, 'Chimera Packages')); // Crash after removing the outer marker.
  const outerRecovered = await f.service.publish(job, manifest);
  assert.equal((await f.service.finalize(job, manifest, outerRecovered)).state, 'complete');
  await f.service.publish(job, manifest);
  fs.unlinkSync(path.join(f.folder, 'Chimera Packages', job.id, 'built.pkg'));
  const recovered = await f.service.publish(job, manifest);
  assert.equal((await f.service.finalize(job, manifest, recovered)).state, 'complete');
  assert.equal(fs.existsSync(path.join(f.folder, 'Chimera Packages')), false);
  assert.equal(fs.readFileSync(published.manifest.components[0].absolutePath, 'utf8'), 'package');
  assert.equal(fs.readFileSync(artifact, 'utf8'), 'package');
  assert.equal(fs.existsSync(path.join(f.folder, 'sce_sys', 'param.json')), true);
  assert.equal((await f.service.finalize(job, manifest, published)).state, 'complete');
});

test('workspace cleanup preserves other jobs and unknown files', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'package');
  const manifest = { components: [{ absolutePath: artifact, size: 7, sha256: require('node:crypto').createHash('sha256').update('package').digest('hex') }] };
  const published = await f.service.publish(job, manifest), workspace = path.join(f.folder, 'Chimera Packages');
  fs.writeFileSync(path.join(workspace, job.id, 'user-data'), 'keep');
  assert.equal((await f.service.finalize(job, manifest, published)).state, 'retained');
  assert.equal(fs.readFileSync(path.join(workspace, job.id, 'user-data'), 'utf8'), 'keep');
  fs.unlinkSync(path.join(workspace, job.id, 'user-data'));
  fs.mkdirSync(path.join(workspace, 'another-job'));
  assert.equal((await f.service.finalize(job, manifest, published)).state, 'retained');
  assert.equal(fs.existsSync(path.join(workspace, job.id)), false);
  assert.equal(fs.existsSync(path.join(workspace, 'another-job')), true);
});

test('publication rejects a replaced device and an unrelated output directory before copying a package', async t => {
  const f = fixture(t), [source] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey });
  fs.mkdirSync(path.join(f.folder, 'Chimera Packages'));
  await assert.rejects(f.service.publish(job, { components: [] }), { code: 'PS5_FOLDER_OUTPUT_EXISTS' });
  f.copy.device.stableFingerprint = 'replacement';
  await assert.rejects(f.service.publish(job, { components: [] }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
});

test('a failed copy stays unregistered and can retry without overwriting originals', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'complete package');
  const manifest = { components: [{ absolutePath: artifact, size: 16, sha256: require('node:crypto').createHash('sha256').update('complete package').digest('hex') }] };
  const original = f.io.copy;
  f.io.copy = async () => { throw new Error('Interrupted copy'); };
  try { await assert.rejects(f.service.publish(job, manifest), /Interrupted copy/); }
  finally { f.io.copy = original; }
  assert.deepEqual(fs.readdirSync(path.join(f.folder, 'Chimera Packages')), ['.chimera-output.json']);
  const output = await f.service.publish(job, manifest);
  assert.equal(fs.readFileSync(output.manifest.components[0].absolutePath, 'utf8'), 'complete package');
});

test('an output-root replacement during copy never publishes or cleans through the new ancestor', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'complete package');
  const manifest = { components: [{ absolutePath: artifact, size: 16, sha256: require('node:crypto').createHash('sha256').update('complete package').digest('hex') }] };
  const outside = path.join(f.root, 'outside'); fs.mkdirSync(outside);
  const original = f.io.copy; let sentinel;
  f.io.copy = async (from, to, flags) => {
    await original(from, to, flags);
    const output = path.join(f.folder, 'Chimera Packages');
    fs.renameSync(output, path.join(f.folder, 'old-output'));
    fs.symlinkSync(outside, output, process.platform === 'win32' ? 'junction' : 'dir');
    const other = path.join(outside, path.basename(path.dirname(to))); fs.mkdirSync(other);
    sentinel = path.join(other, 'user-data.txt'); fs.writeFileSync(sentinel, 'keep');
  };
  try { await assert.rejects(f.service.publish(job, manifest), { code: 'PS5_FOLDER_SOURCE_CHANGED' }); }
  finally { f.io.copy = original; }
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep');
  assert.equal(fs.existsSync(path.join(outside, job.id)), false);
});

test('a replaced private workspace is never promoted or cleaned and publication stays bound through registration', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'complete package');
  const manifest = { components: [{ absolutePath: artifact, size: 16, sha256: require('node:crypto').createHash('sha256').update('complete package').digest('hex') }] };
  const original = f.io.copy; let sentinel;
  f.io.copy = async (...args) => {
    await original(...args); const temporary = path.dirname(args[1]);
    fs.renameSync(temporary, `${temporary}-retired`); fs.mkdirSync(temporary);
    sentinel = path.join(temporary, 'user-data.txt'); fs.writeFileSync(sentinel, 'keep');
  };
  await assert.rejects(f.service.publish(job, manifest), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep');
  f.io.copy = original;
  const published = await f.service.publish(job, manifest);
  published.assertCurrent();
  fs.renameSync(f.folder, path.join(f.root, 'moved-game'));
  fs.mkdirSync(f.folder); fs.mkdirSync(path.join(f.folder, 'sce_sys')); fs.writeFileSync(path.join(f.folder, 'sce_sys/param.json'), JSON.stringify({titleId:'PPSA01234',contentId:'UP0001-PPSA01234_00-CHIMERATEST00001'}));
  assert.throws(published.assertCurrent, { code: 'PS5_FOLDER_SOURCE_CHANGED' });
});

test('registration retry reclaims only its exact marked partial copy after an interrupted process', async t => {
  const f = fixture(t), [s] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: s.copyId, sourceKey: s.sourceKey });
  const artifact = path.join(f.root, 'built.pkg'); fs.writeFileSync(artifact, 'complete package');
  const manifest = { components: [{ absolutePath: artifact, size: 16, sha256: require('node:crypto').createHash('sha256').update('complete package').digest('hex') }] };
  const { DIRECTORY, MARKER, SCHEMA } = require('../../src/services/ps5-folder-output');
  const root = path.join(f.folder, DIRECTORY); fs.mkdirSync(root); fs.writeFileSync(path.join(root, MARKER), JSON.stringify({ schema: SCHEMA }));
  const stale = path.join(root, `.pending-${job.id}-old`); fs.mkdirSync(stale);
  fs.writeFileSync(path.join(stale, '.chimera-job.json'), JSON.stringify({ schema: SCHEMA, jobId: job.id, sourceKey: s.sourceKey }));
  fs.writeFileSync(path.join(stale, 'built.pkg'), 'partial');
  const unknown = path.join(root, `.pending-${job.id}-unknown`); fs.mkdirSync(unknown); fs.writeFileSync(path.join(unknown, 'owned.txt'), 'keep');
  const nested = path.join(root, `.pending-${job.id}-nested`); fs.mkdirSync(nested);
  fs.copyFileSync(path.join(stale, '.chimera-job.json'), path.join(nested, '.chimera-job.json'));
  fs.mkdirSync(path.join(nested, 'built.pkg')); fs.writeFileSync(path.join(nested, 'built.pkg', 'user-data.txt'), 'keep nested');
  const published = await f.service.publish(job, manifest);
  assert.equal(fs.existsSync(stale), false); assert.equal(fs.readFileSync(path.join(unknown, 'owned.txt'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(path.join(nested, 'built.pkg', 'user-data.txt'), 'utf8'), 'keep nested');
  assert.equal(fs.readFileSync(published.manifest.components[0].absolutePath, 'utf8'), 'complete package');
});


test('new library titles become convertible without per-game configuration or source crossover', async t => {
  const f = fixture(t); const titles = [f.title];
  const service = createPs5FolderConversionService({ listTitles: () => ({ items: titles }), allowedRoots: () => [f.root], packages: f.packages });
  const [original] = service.sources({ titleId: f.title.game_id });
  assert.deepEqual(service.sources({ titleId: 'PPSB56789' }), []);
  const future = path.join(f.root, 'future-release', 'PPSB56789-app0');
  fs.mkdirSync(path.join(future, 'sce_sys'), { recursive: true }); fs.writeFileSync(path.join(future, 'sce_sys', 'param.json'), JSON.stringify({titleId:'PPSB56789',contentId:'UP0001-PPSB56789_00-CHIMERATEST00001'}));
  fs.writeFileSync(path.join(future, 'eboot.bin'), 'fixture');
  titles.push({ game_id: 'PPSB56789', localCopies: [{ ...f.copy, id: 8, relativePath: path.relative(f.root, future), baseVersion: '02.000.000' }] });
  const [added] = service.sources({ titleId: 'PPSB56789' });
  assert.equal(added.version, '02.000.000'); assert.equal(added.copyId, '8');
  await assert.rejects(service.prepare({ titleId: 'PPSB56789', copyId: original.copyId, sourceKey: original.sourceKey }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  const job = await service.prepare({ titleId: 'PPSB56789', copyId: added.copyId, sourceKey: added.sourceKey });
  assert.equal(job.titleId, 'PPSB56789'); assert.equal(job.sourcePath, future);
});


test('storage without hardlinks uses exclusive atomic publication and preserves stage for registration retry', async t => {
  const calls = [];
  const f = fixture(t, { publishAtomically: async input => {
    calls.push(input); input.assertCurrent();
    if (!fs.existsSync(input.target)) await copyPackage(input.source, input.target);
    input.assertCurrent();
  } });
  const [choice] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: choice.copyId, sourceKey: choice.sourceKey });
  const artifact = path.join(f.root, 'PPSA01234-base-01.pkg'); fs.writeFileSync(artifact, 'verified package');
  const manifest = { components: [{ absolutePath: artifact, size: 16, sha256: require('node:crypto').createHash('sha256').update('verified package').digest('hex') }] };
  const link = fs.linkSync; fs.linkSync = () => { throw Object.assign(new Error('no hardlinks'), { code: 'EOPNOTSUPP' }); };
  try {
    const first = await f.service.publish(job, manifest);
    assert.equal(path.dirname(first.manifest.components[0].absolutePath), f.folder);
    assert.equal(fs.readFileSync(calls[0].source, 'utf8'), 'verified package');
    const retry = await f.service.publish(job, manifest);
    assert.equal(retry.manifest.components[0].absolutePath, first.manifest.components[0].absolutePath);
    assert.equal(fs.existsSync(calls[0].source), true);
  } finally { fs.linkSync = link; }
});


test('source diagnostics explain unavailable and incomplete copies without making them buildable', async t=>{
 const f=fixture(t);
 fs.rmSync(path.join(f.folder,'eboot.bin'));
 const rows=f.service.sources({titleId:f.title.game_id,includeUnavailable:true});
 assert.equal(rows.length,1);assert.equal(rows[0].eligible,false);assert.equal(rows[0].reason,'layout');
 assert.equal(rows[0].sourcePath,undefined);assert.equal(rows[0].sourceKey,undefined);
 assert.deepEqual(f.service.sources({titleId:f.title.game_id}),[]);
 f.copy.availabilityState='offline';
 assert.equal(f.service.sources({titleId:f.title.game_id,includeUnavailable:true})[0].reason,'offline');
 await assert.rejects(f.service.prepare({titleId:f.title.game_id,copyId:'7'}));assert.equal(f.calls.length,0);
});


test('nested release versions bind the application path but publish in the registered game root', async t => {
 const f=fixture(t), nested=path.join(f.folder,'release','version','app0');fs.mkdirSync(nested,{recursive:true});
 fs.renameSync(path.join(f.folder,'sce_sys'),path.join(nested,'sce_sys'));fs.renameSync(path.join(f.folder,'eboot.bin'),path.join(nested,'eboot.bin'));
 const [source]=f.service.sources({titleId:f.title.game_id});assert.ok(source);
 const selection={titleId:f.title.game_id,copyId:source.copyId,sourceKey:source.sourceKey};
 const job=await f.service.prepare(selection);assert.equal(job.sourcePath,nested);
 const file=path.join(f.root,'built.pkg');fs.writeFileSync(file,'package');
 const published=await f.service.publish(job,{components:[{absolutePath:file,size:7,sha256:require('node:crypto').createHash('sha256').update('package').digest('hex')}]});
 assert.equal(path.dirname(published.manifest.components[0].absolutePath),f.folder);assert.ok(fs.existsSync(path.join(nested,'eboot.bin')));
 fs.renameSync(path.dirname(nested),path.join(f.folder,'release','changed-version'));
 await assert.rejects(f.service.prepare(selection),{code:'PS5_FOLDER_SOURCE_CHANGED'});
 assert.notEqual(f.service.sources({titleId:f.title.game_id})[0].sourceKey,source.sourceKey);
});

test('historical copies do not contradict a healthy source and repeated stale diagnostics are summarized',t=>{
 const f=fixture(t);f.title.localCopies.push({...f.copy,id:8,availabilityState:'stale'},{...f.copy,id:9,availabilityState:'stale'});
 assert.equal(f.service.sources({titleId:f.title.game_id,includeUnavailable:true}).length,1);
 fs.unlinkSync(path.join(f.folder,'eboot.bin'));
 const reasons=f.service.sources({titleId:f.title.game_id,includeUnavailable:true}).map(source=>source.reason).sort();
 assert.deepEqual(reasons,['layout','stale']);assert.equal(f.title.localCopies.length,3);
});

test('multiple matching applications preserve copy provenance and require the exact selected variant', async t => {
  const f = fixture(t), variants = ['release-one/app0', 'release-two/app0'];
  for (const [index, relative] of variants.entries()) {
    const folder = path.join(f.folder, relative);
    fs.mkdirSync(path.join(folder, 'sce_sys'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'sce_sys/param.json'), JSON.stringify({ titleId: f.title.game_id, contentId: 'UP0001-PPSA01234_00-CHIMERATEST00001', contentVersion: `0${index + 1}.000.000` }));
    fs.writeFileSync(path.join(folder, 'eboot.bin'), 'fixture');
  }
  fs.rmSync(path.join(f.folder, 'sce_sys'), { recursive: true }); fs.unlinkSync(path.join(f.folder, 'eboot.bin'));
  const choices = f.service.sources({ titleId: f.title.game_id });
  assert.equal(choices.length, 2); assert.deepEqual(choices.map(item => item.copyId), ['7', '7']);
  assert.notEqual(choices[0].sourceKey, choices[1].sourceKey);
  assert.deepEqual(choices.map(item => item.version).sort(), ['01.000.000', '02.000.000']);
  assert.ok(choices.every(item => !item.label.includes(f.root) && /release-(one|two)/.test(item.label)));
  const selected = choices.find(item => item.version === '02.000.000');
  const selection = { titleId: f.title.game_id, copyId: selected.copyId, sourceKey: selected.sourceKey };
  await assert.rejects(f.service.prepare({ titleId: f.title.game_id, copyId: '7' }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  const job = await f.service.prepare(selection);
  assert.equal(job.sourcePath, path.join(f.folder, variants[1]));
  assert.throws(() => f.service.start({ ...selection, sourceKey: choices[0].sourceKey, jobId: job.id }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  assert.equal(f.service.start({ ...selection, jobId: job.id }).accepted, true);
  fs.rmSync(path.join(job.sourcePath, 'eboot.bin'));
  await assert.rejects(f.service.prepare(selection), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  assert.equal(f.service.sources({ titleId: f.title.game_id }).length, 1);
});
test('a matching backport is an optional overlay, never another complete game source', async t => {
  const f = fixture(t), base = path.join(f.folder, 'PPSA01234-app0'), overlay = path.join(f.folder, 'FW v6.xx Backport Files');
  fs.mkdirSync(base); fs.renameSync(path.join(f.folder, 'eboot.bin'), path.join(base, 'eboot.bin')); fs.renameSync(path.join(f.folder, 'sce_sys'), path.join(base, 'sce_sys'));
  const param = { titleId: f.title.game_id, contentId: 'UP0001-PPSA01234_00-CHIMERATEST00001', contentVersion: '01.120.000' };
  fs.writeFileSync(path.join(base, 'sce_sys/param.json'), JSON.stringify(param));
  fs.mkdirSync(path.join(overlay, 'sce_sys'), { recursive: true }); fs.writeFileSync(path.join(overlay, 'sce_sys/param.json'), JSON.stringify(param)); fs.writeFileSync(path.join(overlay, 'eboot.bin'), 'backported');
  f.packages.scheduleAnalysis = async (request, selection, prepare) => f.packages.create(await prepare(() => {}, new AbortController().signal), selection);
  const choices = f.service.sources({ titleId: f.title.game_id }); assert.equal(choices.length, 1);
  const [source] = choices; assert.equal(source.backports.length, 1); assert.equal(JSON.stringify(source).includes(f.root), false);
  const selection = { titleId: f.title.game_id, copyId: source.copyId, sourceKey: source.sourceKey, backportKey: source.backports[0].key };
  const job = await f.service.prepare(selection);
  assert.equal(f.calls[0].backport.version, '01.120.000'); assert.equal(f.calls[0].backport.files.length, 2);
  assert.throws(() => f.service.start({ ...selection, backportKey: '', jobId: job.id }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  assert.equal(f.service.start({ ...selection, jobId: job.id }).accepted, true);
  assert.equal(fs.readFileSync(path.join(base, 'eboot.bin'), 'utf8'), 'fixture');
});

test('publication reserves copy capacity and verifies an existing root package without reserving it again',async t=>{
 const calls=[];const reservations={withReservationForPath:async(input,action)=>{calls.push(input);return action({assertCurrent:budget=>{assert.ok(!budget||budget.requiredBytes>0);calls.push(budget||{});}});}};
 const f=fixture(t,{capacityReservations:reservations}),[source]=f.service.sources({titleId:'PPSA01234'}),job=await f.service.prepare({titleId:'PPSA01234',copyId:source.copyId,sourceKey:source.sourceKey});
 const artifact=path.join(f.root,'reserved.pkg');fs.writeFileSync(artifact,'owned package');const manifest={components:[{absolutePath:artifact,size:13,sha256:require('node:crypto').createHash('sha256').update('owned package').digest('hex')}]};
 const first=await f.service.publish(job,manifest);assert.equal(calls[0].ownerId,'native-publication:'+job.id);assert.ok(calls.length>=3);const count=calls.length;
 const second=await f.service.publish(job,manifest);assert.deepEqual(second.manifest,first.manifest);assert.equal(calls.length,count);assert.equal(second.storage.volumeId,f.copy.volume.id);
});
test('publication lets the running package job vouch for its own interrupted reservation',async t=>{
 let offered;const asked=[];const reservations={withReservationForPath:async(input,action)=>{offered=input.supersedeInterrupted({id:'stale',ownerId:input.ownerId});return action({assertCurrent:()=>{}});}};
 const f=fixture(t,{capacityReservations:reservations}),[source]=f.service.sources({titleId:'PPSA01234'}),job=await f.service.prepare({titleId:'PPSA01234',copyId:source.copyId,sourceKey:source.sourceKey});
 const artifact=path.join(f.root,'resumed.pkg');fs.writeFileSync(artifact,'owned package');const manifest={components:[{absolutePath:artifact,size:13,sha256:require('node:crypto').createHash('sha256').update('owned package').digest('hex')}]};
 // A package service that cannot prove anything keeps the existing gate.
 await f.service.publish(job,manifest);assert.equal(offered,null);
 fs.rmSync(path.join(f.folder,'resumed.pkg'),{force:true});
 f.packages.proveInterruptedOwner=(record,jobId)=>{asked.push([record.ownerId,jobId]);return {terminal:true};};
 await f.service.publish(job,manifest);assert.deepEqual(offered,{terminal:true});assert.deepEqual(asked.at(-1),['native-publication:'+job.id,job.id]);
});
test('publication denial leaves both original source and root namespace unchanged',async t=>{
 const f=fixture(t,{capacityReservations:{withReservationForPath:async()=>{throw Object.assign(new Error('reserved'),{code:'STORAGE_CAPACITY_RESERVED'});}}}),[source]=f.service.sources({titleId:'PPSA01234'}),job=await f.service.prepare({titleId:'PPSA01234',copyId:source.copyId,sourceKey:source.sourceKey});
 const artifact=path.join(f.root,'blocked.pkg');fs.writeFileSync(artifact,'fixture');const before=fs.readdirSync(f.folder);
 await assert.rejects(f.service.publish(job,{components:[{absolutePath:artifact,size:7,sha256:require('node:crypto').createHash('sha256').update('fixture').digest('hex')}]}),{code:'STORAGE_CAPACITY_RESERVED'});assert.deepEqual(fs.readdirSync(f.folder),before);assert.equal(fs.readFileSync(artifact,'utf8'),'fixture');
});

test('a backport without its own param.json is recognised, checked against the console firmware and recommended', async t => {
  const { sdkSelf, encrypted } = require('./helpers/ps5-sdk-elf');
  const write = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  const setup = (overlayFiles, target = '9.60') => {
    const f = fixture(t, { targetFirmware: () => ({ value: target, source: 'manual', usableForGates: Boolean(target) }) });
    const base = path.join(f.folder, 'PPSA01234-app0'); fs.mkdirSync(base);
    fs.rmSync(path.join(f.folder, 'eboot.bin')); fs.rmSync(path.join(f.folder, 'sce_sys'), { recursive: true });
    const param = { titleId: 'PPSA01234', contentId: 'UP0001-PPSA01234_00-CHIMERATEST00001', contentVersion: '01.000.000', requiredSystemSoftwareVersion: '0x1160000000000000', sdkVersion: '0x1100000000000000' };
    write(path.join(base, 'sce_sys/param.json'), JSON.stringify(param));
    write(path.join(base, 'eboot.bin'), sdkSelf()); write(path.join(base, 'sce_module/libc.prx'), sdkSelf({ module: true }));
    const overlay = path.join(f.folder, 'backports', 'FW 9.60');
    for (const [relative, content] of Object.entries(overlayFiles)) write(path.join(overlay, ...relative.split('/')), content);
    f.packages.scheduleAnalysis = async (request, selection, prepare) => f.packages.create(await prepare(() => {}, new AbortController().signal), selection);
    return { f, base, overlay };
  };
  const good = { 'eboot.bin': sdkSelf({ ps5: 0x09000040, ps4: 0x11590001 }), 'sce_module/libc.prx': sdkSelf({ module: true, ps5: 0x09000040, ps4: 0x11590001 }), 'fakelib/libSceAgc.sprx': sdkSelf({ module: true }) };
  const { f, base } = setup(good);
  const [source] = f.service.sources({ titleId: 'PPSA01234' });
  assert.deepEqual(source.firmware, { required: '11.60', console: '9.60', needsBackport: true });
  assert.equal(source.backports.length, 1);
  const [patch] = source.backports;
  assert.deepEqual({ label: patch.label, version: patch.version, firmware: patch.firmware, trust: patch.trust, recommended: patch.recommended },
    { label: 'backports/FW 9.60', version: '01.000.000', firmware: '9.00', trust: 'fits', recommended: true });
  await f.service.prepare({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey, backportKey: patch.key });
  const manifest = f.calls[0].backport;
  assert.equal(manifest.identity, 'inherited');
  assert.deepEqual(manifest.files.map(file => file.relativePath), ['eboot.bin', 'fakelib/libSceAgc.sprx', 'sce_module/libc.prx']);
  assert.equal(fs.readFileSync(path.join(base, 'eboot.bin')).equals(sdkSelf()), true);

  const unproven = setup({ ...good, 'eboot.bin': encrypted(sdkSelf({ ps5: 0x09000040, ps4: 0x11590001 })) }).f.service.sources({ titleId: 'PPSA01234' })[0].backports[0];
  assert.deepEqual([unproven.trust, unproven.recommended, unproven.firmware], ['unproven', false, null]);
  const tooNew = setup({ ...good, 'eboot.bin': sdkSelf({ ps5: 0x10000040, ps4: 0x12090001 }) }).f.service.sources({ titleId: 'PPSA01234' })[0].backports[0];
  assert.deepEqual([tooNew.trust, tooNew.recommended], ['too-new', false]);
  const unknownConsole = setup(good, null).f.service.sources({ titleId: 'PPSA01234' })[0];
  assert.deepEqual([unknownConsole.firmware.needsBackport, unknownConsole.backports[0].trust, unknownConsole.backports[0].recommended], [null, 'unproven', false]);
});

test('a metadata-free sibling backport is not assigned to a directly registered app0 with ambiguous neighbors', t => {
  const f = fixture(t);
  const param = { titleId: 'PPSA01234', contentId: 'UP0001-PPSA01234_00-CHIMERATEST00001', contentVersion: '01.000.001' };
  fs.unlinkSync(path.join(f.folder, 'eboot.bin'));
  for (const name of ['PPSA01234-app0', 'other-version']) {
    const variant = path.join(f.folder, name);
    fs.mkdirSync(path.join(variant, 'sce_sys'), { recursive: true });
    fs.writeFileSync(path.join(variant, 'sce_sys/param.json'), JSON.stringify({ ...param, contentVersion: name === 'other-version' ? '01.000.002' : param.contentVersion }));
    fs.writeFileSync(path.join(variant, 'eboot.bin'), 'base fixture');
  }
  fs.mkdirSync(path.join(f.folder, 'Backport 5.xx'));
  fs.writeFileSync(path.join(f.folder, 'Backport 5.xx', 'eboot.bin'), 'overlay fixture');
  f.copy.relativePath = path.join('owned-game', 'PPSA01234-app0');
  const [source] = f.service.sources({ titleId: 'PPSA01234' });
  assert.equal(source.version, '01.000.001');
  assert.deepEqual(source.backports, []);
});

test('making a backport writes a verified overlay into the game folder, never touches the base, and is then recommended', async t => {
  const { sdkElf, sdkSelf } = require('./helpers/ps5-sdk-elf');
  const { readExecutableSdk } = require('../../src/services/ps5-executable-sdk');
  const crypto = require('node:crypto'), hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const write = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  const fakelib = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-fakelib-')); t.after(() => fs.rmSync(fakelib, { recursive: true, force: true }));
  write(path.join(fakelib, 'libSceAgc.sprx'), sdkSelf({ module: true }));
  let target = '9.60';
  const f = fixture(t, { targetFirmware: () => ({ value: target, usableForGates: Boolean(target) }), fakelibSource: () => fakelib });
  const base = path.join(f.folder, 'PPSA01234-app0'); fs.mkdirSync(base);
  fs.rmSync(path.join(f.folder, 'eboot.bin')); fs.rmSync(path.join(f.folder, 'sce_sys'), { recursive: true });
  write(path.join(base, 'sce_sys/param.json'), JSON.stringify({ titleId: 'PPSA01234', contentId: 'UP0001-PPSA01234_00-CHIMERATEST00001', contentVersion: '01.000.000', requiredSystemSoftwareVersion: '0x1160000000000000' }));
  write(path.join(base, 'eboot.bin'), sdkElf()); write(path.join(base, 'sce_module/libc.prx'), sdkElf({ module: true }));
  const before = [hash(path.join(base, 'eboot.bin')), hash(path.join(base, 'sce_module/libc.prx'))];
  const [source] = f.service.sources({ titleId: 'PPSA01234' });
  assert.equal(source.backports.length, 0);
  const made = await f.service.makeBackport({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey });
  assert.deepEqual({ label: made.label, sdkFirmware: made.sdkFirmware, fakelib: made.fakelib, trust: made.trust, launchVerified: made.launchVerified },
    { label: 'backports/FW 9.00 (Chimera)', sdkFirmware: '9.00', fakelib: true, trust: 'created-untested', launchVerified: false });
  const output = path.join(f.folder, 'backports', 'FW 9.00 (Chimera)');
  assert.equal(readExecutableSdk(path.join(output, 'eboot.bin')).firmware, '9.00');
  assert.equal(readExecutableSdk(path.join(output, 'sce_module/libc.prx')).firmware, '9.00');
  assert.equal(fs.existsSync(path.join(output, 'fakelib/libSceAgc.sprx')), true);
  const record = JSON.parse(fs.readFileSync(path.join(output, '.chimera-backport.json'), 'utf8'));
  assert.equal(record.schema, 'chimera.ps5-backport.v1'); assert.equal(record.sdkPair, 9); assert.equal(record.trust, 'created-untested');
  assert.equal(record.tool.reference.revision, 'dab6fad2ffb429289108203f680f1eb9fa990e50');
  assert.deepEqual(record.files.find(file => file.relativePath === 'eboot.bin').originalSha256, before[0]);
  assert.deepEqual([hash(path.join(base, 'eboot.bin')), hash(path.join(base, 'sce_module/libc.prx'))], before);
  const [after] = f.service.sources({ titleId: 'PPSA01234' });
  assert.deepEqual(after.backports.map(item => [item.label, item.trust, item.recommended]), [['backports/FW 9.00 (Chimera)', 'fits', true]]);
  // Making it again keeps the earlier result outside the backport list.
  await f.service.makeBackport({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: after.sourceKey });
  assert.equal(f.service.sources({ titleId: 'PPSA01234' })[0].backports.length, 1);
  assert.equal(fs.readdirSync(path.join(f.folder, '.chimera-backport-previous')).length, 1);
  target = '11.60';
  await assert.rejects(f.service.makeBackport({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: after.sourceKey }), { code: 'PS5_BACKPORT_NOT_NEEDED' });
  target = null;
  await assert.rejects(f.service.makeBackport({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: after.sourceKey }), { code: 'PS5_BACKPORT_TARGET_UNKNOWN' });
});

test('a blocked install can make a backport and rebuild the package in one step, reusing a fitting backport next time', async t => {
  const { sdkElf, sdkSelf } = require('./helpers/ps5-sdk-elf');
  const write = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  const fakelib = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-fakelib-')); t.after(() => fs.rmSync(fakelib, { recursive: true, force: true }));
  write(path.join(fakelib, 'libSceAgc.sprx'), sdkSelf({ module: true }));
  const f = fixture(t, { targetFirmware: () => ({ value: '9.60', usableForGates: true }), fakelibSource: () => fakelib });
  const base = path.join(f.folder, 'PPSA01234-app0'); fs.mkdirSync(base);
  fs.rmSync(path.join(f.folder, 'eboot.bin')); fs.rmSync(path.join(f.folder, 'sce_sys'), { recursive: true });
  write(path.join(base, 'sce_sys/param.json'), JSON.stringify({ titleId: 'PPSA01234', contentId: 'UP0001-PPSA01234_00-CHIMERATEST00001', contentVersion: '01.000.000', requiredSystemSoftwareVersion: '0x1160000000000000' }));
  write(path.join(base, 'eboot.bin'), sdkElf()); write(path.join(base, 'sce_module/libc.prx'), sdkElf({ module: true }));
  f.packages.scheduleAnalysis = async (request, selection, prepare) => f.packages.create(await prepare(() => {}, new AbortController().signal), selection);
  await assert.rejects(f.service.backportBuild({ titleId: 'PPSA01234', version: '99.000.000' }), { code: 'PS5_BACKPORT_SOURCE_CHOICE' });
  const result = await f.service.backportBuild({ titleId: 'PPSA01234', version: '01.000.000' });
  assert.equal(result.made.label, 'backports/FW 9.00 (Chimera)');
  assert.equal(result.backport.label, 'backports/FW 9.00 (Chimera)');
  assert.equal(result.job.autoStart, true);
  assert.equal(f.calls[0].backport.identity, 'inherited');
  assert.equal(f.calls[0].backport.files.some(file => file.relativePath === 'fakelib/libSceAgc.sprx'), true);
  assert.equal(result.selection.backportKey, result.sources[0].backports[0].key);
  const again = await f.service.backportBuild({ titleId: 'PPSA01234' });
  assert.equal(again.made, null); assert.equal(again.backport.label, 'backports/FW 9.00 (Chimera)');
  await assert.rejects(f.service.backportBuild({ titleId: 'PPSA01234', copyId: '99', sourceKey: 'a'.repeat(64) }), { code: 'PS5_BACKPORT_SOURCE_CHOICE' });
  // 2026-11-11 live: PPSA30490 was registered twice, once as the release folder and once as the
  // app folder inside it. That is one game folder, so Chimera still picks it; a second, different
  // folder is a real choice.
  f.title.localCopies.push({ ...f.copy, id: 8, relativePath: 'owned-game/PPSA01234-app0' });
  assert.equal(f.service.sources({ titleId: 'PPSA01234' }).length, 2);
  const twice = await f.service.backportBuild({ titleId: 'PPSA01234' });
  assert.equal(twice.made, null); assert.equal(twice.selection.copyId, '7');
  const other = path.join(f.root, 'other-game', 'PPSA01234-app0');
  fs.cpSync(base, other, { recursive: true });
  f.title.localCopies.push({ ...f.copy, id: 9, relativePath: 'other-game' });
  await assert.rejects(f.service.backportBuild({ titleId: 'PPSA01234' }), { code: 'PS5_BACKPORT_SOURCE_CHOICE' });
});

// 2026-11-11 live: TMNT was built and saved in its game folder, then the server restarted before
// registration. The folder then held that package, so it no longer resolved as a conversion
// source and every registration retry failed with PS5_FOLDER_SOURCE_CHANGED.
test('a package already saved in the game folder stays registrable after its source stops resolving', async t => {
  for (const reservations of [null, { withReservationForPath: async (_input, action) => action({ assertCurrent: () => {} }) }]) {
    const f = fixture(t, reservations ? { capacityReservations: reservations } : {}), [source] = f.service.sources({ titleId: 'PPSA01234' });
    const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey });
    const artifact = path.join(f.root, 'PPSA01234-base.pkg'); fs.writeFileSync(artifact, 'built package');
    const manifest = { components: [{ absolutePath: artifact, size: 13, sha256: require('node:crypto').createHash('sha256').update('built package').digest('hex') }] };
    const first = await f.service.publish(job, manifest);
    // The library now reports another identity for this copy, so the old selection no longer resolves.
    f.copy.baseVersion = '01.000.001';
    assert.throws(() => f.service.start({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey, jobId: job.id }), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
    const retried = await f.service.publish(job, manifest);
    assert.deepEqual(retried.manifest, first.manifest);
    assert.equal(retried.root, f.folder); assert.equal(retried.storage.volumeId, f.copy.volume.id);
    assert.equal(fs.readFileSync(path.join(f.folder, 'PPSA01234-base.pkg'), 'utf8'), 'built package');
    await f.service.finalize(job, manifest, retried);
    assert.equal(fs.readFileSync(path.join(f.folder, 'PPSA01234-base.pkg'), 'utf8'), 'built package', 'finishing after registration keeps the package');
  }
});
// 2026-11-12 live: LEGO 2K Drive (an archive source) stopped resolving the moment its own package
// landed in the game folder, so the checks right after publishing failed and it never registered.
test('saving the package in the game folder does not stop the same publication', async t => {
  for (const reservations of [null, { withReservationForPath: async (_input, action) => action({ assertCurrent: () => {} }) }]) {
    const f = fixture(t, reservations ? { capacityReservations: reservations } : {}), [source] = f.service.sources({ titleId: 'PPSA01234' });
    const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey });
    const artifact = path.join(f.root, 'PPSA01234-base.pkg'); fs.writeFileSync(artifact, 'built package');
    const manifest = { components: [{ absolutePath: artifact, size: 13, sha256: require('node:crypto').createHash('sha256').update('built package').digest('hex') }] };
    const saved = path.join(f.folder, 'PPSA01234-base.pkg');
    Object.defineProperty(f.copy, 'baseVersion', { get: () => fs.existsSync(saved) ? '01.000.001' : '01.000.000', configurable: true });
    const published = await f.service.publish(job, manifest);
    assert.equal(published.root, f.folder);
    assert.equal(published.manifest.components[0].absolutePath, saved);
    published.assertCurrent();
    await f.service.finalize(job, manifest, published);
    assert.equal(fs.readFileSync(saved, 'utf8'), 'built package');
    // The library copy now points at another folder: the publication is no longer current.
    fs.mkdirSync(path.join(f.root, 'moved-game')); f.copy.relativePath = 'moved-game';
    assert.throws(published.assertCurrent, { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  }
});
test('a source that stops resolving never registers a package that is missing, different or outside its game folder', async t => {
  const f = fixture(t), [source] = f.service.sources({ titleId: 'PPSA01234' });
  const job = await f.service.prepare({ titleId: 'PPSA01234', copyId: source.copyId, sourceKey: source.sourceKey });
  const artifact = path.join(f.root, 'PPSA01234-base.pkg'); fs.writeFileSync(artifact, 'built package');
  const manifest = { components: [{ absolutePath: artifact, size: 13, sha256: require('node:crypto').createHash('sha256').update('built package').digest('hex') }] };
  f.copy.baseVersion = '01.000.001';
  await assert.rejects(f.service.publish(job, manifest), { code: 'PS5_FOLDER_SOURCE_CHANGED' }, 'nothing published yet: no new copy without a resolvable source');
  assert.equal(fs.existsSync(path.join(f.folder, 'PPSA01234-base.pkg')), false);
  fs.writeFileSync(path.join(f.folder, 'PPSA01234-base.pkg'), 'other package');
  await assert.rejects(f.service.publish(job, manifest), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  assert.equal(fs.readFileSync(path.join(f.folder, 'PPSA01234-base.pkg'), 'utf8'), 'other package');
  fs.writeFileSync(path.join(f.folder, 'PPSA01234-base.pkg'), 'built package');
  await assert.rejects(f.service.publish({ ...job, sourcePath: path.join(f.root, 'elsewhere') }, manifest), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
  await assert.rejects(f.service.publish({ ...job, sourceSelection: { ...job.sourceSelection, copyId: '99' } }, manifest), { code: 'PS5_FOLDER_SOURCE_CHANGED' });
});
