'use strict';
// 2026-11-17 live: Guardians of the Galaxy (PPSA01750) installed fine but hung on its splash screen. Its
// eboot imports libScePlayGo and the dump carries no PlayGo stub, so the game waits for chunks that a
// fake package never reports. Destroy All Humans 2, which does boot, shipped fakelib/libScePlayGo.sprx.
// The package source now gets the pinned drakmor/pgo_stub 0.6 stub when the game needs one and lacks it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { skipWithoutPayload } = require('../payload-availability');
const { stageFpkgSource } = require('../../src/services/ps5-fpkg-source-staging');
const { PLAYGO_STUB, importsPlayGo, addPlayGoStub } = require('../../src/services/ps5-playgo-stub');
const { inspectSelfModule } = require('../../src/services/ps5-self-module-inspector');

const TITLE_ID = 'PPSA12345';
const CONTENT_ID = 'UP0001-PPSA12345_00-CHIMERAFPKG00001';
const ELF = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(32, 0x11)]);
const elfImporting = names => Buffer.concat([ELF, ...names.map(name => Buffer.from(`\0${name}\0`))]);
const tmp = (t, prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

function fixture(t, files) {
  const root = tmp(t, 'chimera-playgo-src-');
  const write = (relative, bytes) => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), bytes); };
  write('sce_sys/param.json', JSON.stringify({ titleId: TITLE_ID, contentId: CONTENT_ID }));
  write('sce_sys/icon0.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  for (const [relative, bytes] of Object.entries(files)) write(relative, bytes);
  return root;
}
async function stage(t, root) {
  const work = tmp(t, 'chimera-playgo-work-');
  return stageFpkgSource({ sourcePath: root, workPath: work, outputPath: work, titleId: TITLE_ID, contentId: CONTENT_ID });
}

test('the pinned stub is the fake-signed pgo_stub 0.6 release and passes module inspection', { skip: skipWithoutPayload(PLAYGO_STUB.path) }, async () => {
  const bytes = fs.readFileSync(PLAYGO_STUB.path);
  assert.equal(bytes.length, PLAYGO_STUB.size);
  assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), PLAYGO_STUB.sha256);
  assert.equal(bytes.subarray(0, 4).toString('hex'), '4f153d1d');
  const inspected = await inspectSelfModule({ absolutePath: PLAYGO_STUB.path, relativePath: 'fakelib/libScePlayGo.sprx', sha256: PLAYGO_STUB.sha256, format: 'SELF' });
  assert.equal(inspected.provenance, 'fake-authority-self');
  assert.equal(inspected.ready, true);
});

test('only a real libScePlayGo import counts, also across read boundaries', async t => {
  const dir = tmp(t, 'chimera-playgo-import-');
  const file = (name, bytes) => { const filename = path.join(dir, name); fs.writeFileSync(filename, bytes); return filename; };
  assert.equal(await importsPlayGo(file('a', elfImporting(['libScePlayGo']))), true);
  assert.equal(await importsPlayGo(file('b', elfImporting(['libScePlayGoDialog']))), false, 'the dialog library alone is not PlayGo');
  assert.equal(await importsPlayGo(file('c', elfImporting(['libSceNpAuth']))), false);
  const split = Buffer.concat([Buffer.alloc(64 * 1024 - 5, 0x41), Buffer.from('\0libScePlayGo\0')]);
  assert.equal(await importsPlayGo(file('d', split), { chunkSize: 64 * 1024 }), true, 'a name split over two reads is found');
});

test('a PlayGo game without a stub gets fakelib/libScePlayGo.sprx in the staged copy only', { skip: skipWithoutPayload(PLAYGO_STUB.path) }, async t => {
  const root = fixture(t, { 'eboot.bin': elfImporting(['libScePlayGo', 'libScePlayGoDialog']) });
  const staged = await stage(t, root);
  const target = path.join(staged.stagedPath, 'fakelib', 'libScePlayGo.sprx');
  assert.deepEqual(fs.readFileSync(target), fs.readFileSync(PLAYGO_STUB.path));
  assert.equal(fs.existsSync(path.join(root, 'fakelib')), false, 'the library source is never changed');
  assert.deepEqual(staged.evidence.playGoStub, { added: true, relativePath: 'fakelib/libScePlayGo.sprx', version: PLAYGO_STUB.version, commit: PLAYGO_STUB.commit, sha256: PLAYGO_STUB.sha256 });
});

test('a game that brings its own stub, or does not use PlayGo, is left alone', { skip: skipWithoutPayload(PLAYGO_STUB.path) }, async t => {
  const withStub = fixture(t, { 'eboot.bin': elfImporting(['libScePlayGo']), 'FakeLib/libsceplaygo.sprx': fs.readFileSync(PLAYGO_STUB.path) });
  const kept = await stage(t, withStub);
  assert.deepEqual(kept.evidence.playGoStub, { added: false, reason: 'source-has-stub' });
  assert.deepEqual(fs.readdirSync(path.join(kept.stagedPath, 'FakeLib')), ['libsceplaygo.sprx']);

  const plain = fixture(t, { 'eboot.bin': elfImporting(['libSceNpAuth']) });
  const untouched = await stage(t, plain);
  assert.deepEqual(untouched.evidence.playGoStub, { added: false, reason: 'not-imported' });
  assert.equal(fs.existsSync(path.join(untouched.stagedPath, 'fakelib')), false);
});

test('a nested backport is not copied as base game data', async t => {
  const root = fixture(t, { 'eboot.bin': ELF, 'Backport 5.xx/eboot.bin': Buffer.from('overlay') });
  const staged = await stage(t, root);
  assert.deepEqual(fs.readFileSync(path.join(staged.stagedPath, 'eboot.bin')), ELF);
  assert.equal(fs.existsSync(path.join(staged.stagedPath, 'Backport 5.xx')), false);
  assert.equal(fs.readFileSync(path.join(root, 'Backport 5.xx', 'eboot.bin'), 'utf8'), 'overlay');
});

test('a changed or missing pinned stub stops the build instead of packing a guess', async t => {
  const staged = tmp(t, 'chimera-playgo-tamper-');
  fs.writeFileSync(path.join(staged, 'eboot.bin'), elfImporting(['libScePlayGo']));
  const tampered = path.join(tmp(t, 'chimera-playgo-bad-'), 'libScePlayGo.sprx');
  fs.writeFileSync(tampered, Buffer.alloc(PLAYGO_STUB.size, 1));
  await assert.rejects(addPlayGoStub({ stagedPath: staged, stub: { ...PLAYGO_STUB, path: tampered } }), { code: 'PS5_FPKG_PLAYGO_STUB_UNAVAILABLE' });
  await assert.rejects(addPlayGoStub({ stagedPath: staged, stub: { ...PLAYGO_STUB, path: `${tampered}.missing` } }), { code: 'PS5_FPKG_PLAYGO_STUB_UNAVAILABLE' });
  assert.equal(fs.existsSync(path.join(staged, 'fakelib')), false);
});
