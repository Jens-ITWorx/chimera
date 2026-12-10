'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const vm = require('vm');
const { createShadps4LibraryService } = require('../../src/services/shadps4-library-service');
const { createShadps4LaunchAdapterService } = require('../../src/services/shadps4-launch-adapter-service');
const { parseSfo, inspectZarchive } = require('../../src/services/shadps4-artifact-inspection');

function sfo(fields) {
  const entries = Object.entries(fields), keys = [], values = [];
  const header = Buffer.alloc(20 + entries.length * 16);
  let keyOffset = 0, valueOffset = 0;
  header.writeUInt32LE(0x46535000, 0); header.writeUInt32LE(0x101, 4);
  header.writeUInt32LE(header.length, 8); header.writeUInt32LE(entries.length, 16);
  entries.forEach(([key, value], index) => {
    const keyBytes = Buffer.from(key + '\0'), valueBytes = Buffer.from(value + '\0'), offset = 20 + 16 * index;
    header.writeUInt16LE(keyOffset, offset); header.writeUInt16LE(0x204, offset + 2);
    header.writeUInt32LE(valueBytes.length, offset + 4); header.writeUInt32LE(valueBytes.length, offset + 8); header.writeUInt32LE(valueOffset, offset + 12);
    keys.push(keyBytes); values.push(valueBytes); keyOffset += keyBytes.length; valueOffset += valueBytes.length;
  });
  header.writeUInt32LE(header.length + keyOffset, 12);
  return Buffer.concat([header, ...keys, ...values]);
}
function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-shad-'));
  const libraryRoot = path.join(root, 'library'), secondRoot = path.join(root, 'second'), executableRoot = path.join(root, 'tools');
  for (const directory of [libraryRoot, secondRoot, executableRoot]) fs.mkdirSync(directory);
  const settings = { values: {}, get(key, fallback) { return this.values[key] ?? fallback; }, set(key, value) { this.values[key] = value; } };
  const library = createShadps4LibraryService({ settings, allowedRoots: [libraryRoot, secondRoot], cacheFile: path.join(root, 'index.json'), ...options });
  library.select({ rootId: library.roots().roots[0].id });
  function game(name = 'My Game') {
    const directory = path.join(libraryRoot, name);
    fs.mkdirSync(path.join(directory, 'sce_sys'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'eboot.bin'), 'ELF fixture');
    fs.writeFileSync(path.join(directory, 'sce_sys', 'param.sfo'), sfo({ TITLE_ID: 'CUSA12345', TITLE: 'Actual Game', APP_VER: '01.02' }));
    return directory;
  }
  return { root, libraryRoot, secondRoot, executableRoot, settings, library, game };
}

test('bounded SFO parser validates table bounds and string terminators', () => {
  const bytes = sfo({ TITLE: 'Game', TITLE_ID: 'CUSA12345' });
  assert.equal(parseSfo(bytes).TITLE, 'Game');
  assert.throws(() => parseSfo(bytes.subarray(0, 18)), /SFO/i);
  const corrupt = Buffer.from(bytes); corrupt.writeUInt32LE(0xffffffff, 12);
  assert.throws(() => parseSfo(corrupt), /bounds|SFO/i);
  bytes[bytes.length - 1] = 1;
  assert.throws(() => parseSfo(bytes), /terminator|SFO/i);
});

test('one real game folder produces one item with SFO metadata', () => {
  const f = fixture();
  try {
    f.game('CUSA12345');
    const index = f.library.scan();
    assert.equal(index.copies.length, 1);
    assert.equal(index.copies[0].name, 'Actual Game');
    assert.equal(index.copies[0].titleId, 'CUSA12345');
    assert.equal(index.copies[0].version, '01.02');
    assert.equal(index.coverage.complete, true);
    assert.equal(index.copies[0].consoleInstallState, 'unobserved');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('adding PS5 metadata invalidates a previously indexed PS4 candidate', () => {
  const f = fixture();
  try {
    const directory = f.game(), item = f.library.scan().copies[0];
    assert.equal(item.launchable, true);
    fs.writeFileSync(path.join(directory, 'sce_sys', 'param.json'), JSON.stringify({ titleId: 'PPSA12345' }));
    assert.equal(f.library.resolveItem(item.id), null);
    assert.equal(f.library.scan().copies[0].launchable, false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('shadPS4 renderer honors launch eligibility for archives and exposes incomplete coverage', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../../renderer/modules/ecosystem.js'), 'utf8');
  const start = renderer.indexOf('function renderShadps4Scan(data) {'), end = renderer.indexOf('\nfunction renderArtifactRoots', start), element = {};
  assert.ok(start > 0 && end > start);
  const context = vm.createContext({ $: () => element, escHtml: value => String(value), platformLabText: (key, fallback) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../build/lang/en.json'), 'utf8')).strings[`platformLab.${key}`] ?? fallback });
  vm.runInContext(renderer.slice(start, end), context);
  context.renderShadps4Scan({ status: 'partial', coverage: { complete: false, capped: true }, copies: [{ id: 'ps5', name: 'PS5 folder', format: 'directory', launchable: false }], archives: [{ id: 'zar', name: 'game.zar', format: 'zarchive-candidate', launchable: true }] });
  assert.match(element.innerHTML, /Scan incomplete/);
  assert.match(element.innerHTML, /data-id="zar"/);
  assert.doesNotMatch(element.innerHTML, /data-id="ps5"/);
  assert.match(element.innerHTML, /game boot remain unverified/);
});

test('unlabelled game folders are found; invalid archive extensions cannot launch', () => {
  const f = fixture();
  try {
    f.game();
    fs.writeFileSync(path.join(f.libraryRoot, 'fake.ZAR'), 'invalid');
    fs.writeFileSync(path.join(f.libraryRoot, 'fake.zaf'), 'invalid');
    const index = f.library.scan();
    assert.equal(index.copies.length, 1);
    assert.equal(index.archives.length, 2);
    assert.ok(index.archives.every(item => item.launchable === false));
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('depth and entry limits report incomplete coverage', () => {
  for (const options of [{ maxDepth: 0 }, { maxEntries: 1 }]) {
    const f = fixture(options);
    try { f.game(); assert.equal(f.library.scan().coverage.complete, false); }
    finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('ZArchive footer uses the reviewed big-endian section layout', () => {
  const f = fixture();
  try {
    const bytes = Buffer.alloc(256), footer = bytes.subarray(bytes.length - 144);
    footer.writeBigUInt64BE(0n, 16); footer.writeBigUInt64BE(40n, 24);
    footer.writeBigUInt64BE(40n, 48); footer.writeBigUInt64BE(16n, 56);
    footer.writeBigUInt64BE(256n, 128); footer.writeUInt32BE(0x61bf3a01, 136); footer.writeUInt32BE(0x169f52d6, 140);
    const file = path.join(f.libraryRoot, 'fixture.zar'); fs.writeFileSync(file, bytes);
    assert.equal(inspectZarchive(file).valid, true);
    assert.equal(inspectZarchive(file).archiveContentsVerified, false);
    footer.writeBigUInt64BE(255n, 128); fs.writeFileSync(file, bytes);
    assert.equal(inspectZarchive(file).valid, false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('invalid SFO and native PS5 metadata cannot become shadPS4 launch targets', () => {
  const f = fixture();
  try {
    const game = f.game();
    const invalid = sfo({ TITLE: 'Game' }); invalid.writeUInt16LE(0x404, 22);
    fs.writeFileSync(path.join(game, 'sce_sys', 'param.sfo'), invalid);
    assert.equal(f.library.scan().copies[0].launchable, false);
    fs.rmSync(path.join(game, 'sce_sys', 'param.sfo'));
    fs.writeFileSync(path.join(game, 'sce_sys', 'param.json'), JSON.stringify({ titleId: 'PPSA12345' }));
    assert.equal(f.library.scan().copies[0].launchable, false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('root switches and replaced ancestor symlinks invalidate cached items', () => {
  const f = fixture();
  try {
    const game = f.game(), item = f.library.scan().copies[0];
    f.library.select({ rootId: f.library.roots().roots[1].id });
    assert.equal(f.library.resolveItem(item.id), null);
    f.library.select({ rootId: f.library.roots().roots[0].id });
    fs.renameSync(game, path.join(f.secondRoot, 'moved'));
    fs.symlinkSync(path.join(f.secondRoot, 'moved'), game, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(f.library.resolveItem(item.id), null);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('launch revalidates executable identity and reports process spawn without game boot proof', async () => {
  const f = fixture(), calls = [];
  try {
    f.game(); const item = f.library.scan().copies[0];
    const executableName = process.platform === 'win32' ? 'shadps4.exe' : 'shadps4';
    const executable = path.join(f.executableRoot, executableName); fs.writeFileSync(executable, 'inert fixture');
    const adapter = createShadps4LaunchAdapterService({ settings: f.settings, allowedRoots: [f.executableRoot], library: f.library, spawnImpl: (...args) => {
      calls.push(args); const child = new EventEmitter(); child.pid = 123; child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child;
    } });
    adapter.configure({ rootId: adapter.roots().roots[0].id, relativePath: executableName });
    const stale = adapter.plan({ itemId: item.id }); fs.appendFileSync(executable, 'changed');
    assert.throws(() => adapter.launch({ token: stale.token, confirmation: stale.confirmation }), /changed/i);
    assert.equal(calls.length, 0);
    const plan = adapter.plan({ itemId: item.id });
    const result = await adapter.launch({ token: plan.token, confirmation: plan.confirmation });
    assert.equal(result.stage, 'process-spawned');
    assert.equal(result.gameBootVerified, false);
    assert.equal(calls[0][2].shell, false);
    assert.deepEqual(calls[0][1], [path.join(f.libraryRoot, 'My Game')]);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
