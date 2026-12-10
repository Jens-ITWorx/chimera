'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { prepareImportLayout } = require('../../src/services/import-layout-service');
const { buildManifest, inventoryFromManifest } = require('../../src/services/portable-manifest-service');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source'), outputRoot = path.join(root, 'output');
  fs.mkdirSync(sourceRoot); fs.mkdirSync(outputRoot);
  const field = value => ({ value, source: 'fixture', confidence: 'high', observedAt: 1 });
  const components = ['one/Thing.pkg', 'two/thing.pkg'].map((relativePath, index) => {
    const bytes = Buffer.from(`payload-${index}`);
    const filename = path.join(sourceRoot, relativePath); fs.mkdirSync(path.dirname(filename)); fs.writeFileSync(filename, bytes);
    return { id: `${index}`.repeat(24), relativePath, size: bytes.length, sha256: hash(bytes), type: field('base'),
      platform: 'ps5', titleId: field('PPSA12345'), contentId: field('UP0001-PPSA12345_00-CHIMERATEST00001'), version: field('01.000.000'), provenance: [{ source: 'fixture-hash', confidence: 'verified', observedAt: 1 }] };
  });
  const manifest = buildManifest({ status: 'classified', jobId: 'fixture', title: { id: field('PPSA12345'), platform: 'ps5' }, components, notes: [],
    recipeProposal: { installOrder: components.map(item => ({ componentId: item.id, componentType: 'base', action: 'proposal-only' })) } });
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  fs.mkdirSync(path.join(sourceRoot, '.chimera')); fs.writeFileSync(path.join(sourceRoot, '.chimera', 'manifest.json'), manifestBytes);
  return { root, sourceRoot, outputRoot, components, manifest, manifestBytes };
}

test('normalization publishes the actual portable inventory paths and resumes case-collision copies', async t => {
  const f = fixture(t);
  await assert.rejects(prepareImportLayout({ ...f, afterFile: () => { throw Error('interrupted'); } }), /interrupted/);
  assert.equal((await prepareImportLayout(f)).state, 'applied');
  const packages = inventoryFromManifest(f.manifest).packages;
  assert.equal(new Set(packages.map(item => item.relativePath.toLowerCase())).size, 2);
  for (const item of packages) assert.equal(hash(fs.readFileSync(path.join(f.outputRoot, item.relativePath))), item.sha256);
  for (const item of f.components) assert.equal(hash(fs.readFileSync(path.join(f.sourceRoot, item.relativePath))), item.sha256);
});

test('unproven folders, conflicting targets and source drift fail before publication', async t => {
  const f = fixture(t);
  f.manifest.components[0].type = 'dump_folder';
  await assert.rejects(prepareImportLayout(f), error => error.code === 'IMPORT_LAYOUT_UNSUPPORTED');
  f.manifest.components[0].type = 'base';
  f.manifest.components[1].normalizedRelativePath = f.manifest.components[0].normalizedRelativePath.toUpperCase();
  await assert.rejects(prepareImportLayout(f), error => ['IMPORT_LAYOUT_MANIFEST', 'IMPORT_LAYOUT_COLLISION'].includes(error.code));
  assert.deepEqual(fs.readdirSync(f.outputRoot), []);
});

test('source hash drift and an escaping source ancestor never enter the normalized library', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.sourceRoot, f.components[0].relativePath), 'changed');
  await assert.rejects(prepareImportLayout(f), error => error.code === 'IMPORT_LAYOUT_HASH');
  assert.deepEqual(fs.readdirSync(f.outputRoot), []);
  fs.rmSync(path.join(f.sourceRoot, 'one'), { recursive: true });
  const outside = path.join(f.root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'Thing.pkg'), 'payload-0');
  fs.symlinkSync(outside, path.join(f.sourceRoot, 'one'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(prepareImportLayout(f), error => error.code === 'IMPORT_LAYOUT_PATH');
  assert.deepEqual(fs.readdirSync(f.outputRoot), []);
});

test('normalized copies require sufficient real filesystem capacity', async t => {
  const f = fixture(t);
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
  await assert.rejects(prepareImportLayout(f), error => error.code === 'IMPORT_LAYOUT_SPACE');
  assert.deepEqual(fs.readdirSync(f.outputRoot), []);
});

test('the final boundary rejects earlier output drift, source drift and unreviewed extra files', async t => {
  for (const variant of ['output-drift', 'source-drift', 'extra-output', 'extra-source']) {
    const f = fixture(t);
    let changed = false;
    await assert.rejects(prepareImportLayout({ ...f, afterFile: () => {
      if (changed) return; changed = true;
      if (variant === 'output-drift') fs.writeFileSync(path.join(f.outputRoot, f.manifest.components[0].normalizedRelativePath), 'foreign');
      if (variant === 'source-drift') fs.writeFileSync(path.join(f.sourceRoot, f.components[0].relativePath), 'foreign');
      if (variant === 'extra-output') fs.writeFileSync(path.join(f.outputRoot, 'unreviewed.bin'), 'retain');
      if (variant === 'extra-source') fs.writeFileSync(path.join(f.sourceRoot, 'unreviewed.bin'), 'retain');
    } }), error => ['IMPORT_LAYOUT_HASH', 'IMPORT_LAYOUT_EXTRA'].includes(error.code), variant);
  }
});

test('a PS5 game folder keeps its playable tree when published from an archive', async t => {
  const { createImportClassifierService } = require('../../src/services/import-classifier-service');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-dump-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source'), outputRoot = path.join(root, 'out');
  fs.mkdirSync(outputRoot);
  const contents = { 'sce_sys/param.json': JSON.stringify({ titleId: 'PPSA12345', titleName: 'Example', contentVersion: '01.000.000' }),
    'eboot.bin': 'boot', 'assets/extraction.json': '{}', 'data/a/item.dat': 'first', 'data/b/item.dat': 'second' };
  const components = Object.entries(contents).map(([name, bytes]) => {
    const relativePath = 'release/game/' + name, filename = path.join(sourceRoot, relativePath);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, bytes);
    return { relativePath, size: Buffer.byteLength(bytes), sha256: hash(bytes) };
  });
  const classifier = createImportClassifierService({ stagingStore: {
    openForInspection: () => ({ payloadPath: sourceRoot, components }), saveClassification: (_id, _owner, result) => result
  } });
  const classified = await classifier.classify('fixture', 'owner');
  assert.equal(classified.status, 'classified');
  const manifest = buildManifest(classified);
  assert.equal(manifest.title.name, 'Example');
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  fs.mkdirSync(path.join(sourceRoot, '.chimera')); fs.writeFileSync(path.join(sourceRoot, '.chimera/manifest.json'), manifestBytes);
  await prepareImportLayout({ sourceRoot, outputRoot, components, manifest, manifestBytes });
  for (const [name, bytes] of Object.entries(contents)) assert.equal(fs.readFileSync(path.join(outputRoot, 'base', name), 'utf8'), bytes);
});
