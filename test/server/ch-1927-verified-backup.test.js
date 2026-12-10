'use strict';
// CH-1927: every backup from the console is proven before it counts. Simulators only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const database = require('../../src/database');
const ftp = require('../../src/ftp');
const { scanLocalLibraries } = require('../../src/services/local-library-scanner');
const { createVerifiedBackupService } = require('../../src/services/verified-backup-service');

const GAME = 'PPSA19270';
const SOURCE = `/mnt/sandbox/pfsmnt/${GAME}-app0`;
const FOLDER = `${GAME}-app0`;

// A console in memory, driven through the real FTP directory code.
function consoleSimulator(tree = { 'eboot.bin': 'program bytes', 'sce_sys/param.json': JSON.stringify({ titleId: GAME }) }) {
  const sim = { files: { ...tree }, stamp: 'Jan 1 00:00', failAfter: null, downloaded: [], beforeSecondInventory: null };
  const raw = {
    async cd(remote) { this.cwd = remote; },
    async list(remote = this.cwd) {
      const prefix = remote === SOURCE ? '' : `${remote.slice(SOURCE.length + 1)}/`;
      const names = new Map();
      for (const [rel, body] of Object.entries(sim.files)) {
        if (!rel.startsWith(prefix)) continue;
        const [head, ...rest] = rel.slice(prefix.length).split('/');
        names.set(head, rest.length ? { name: head, type: 2, size: 0, rawModifiedAt: sim.stamp } : { name: head, type: 1, size: Buffer.byteLength(body), rawModifiedAt: sim.stamp });
      }
      return [...names.values()];
    },
    trackProgress(fn) { raw.tracker = fn; },
    // Like basic-ftp, the destination is a file path or a writable stream.
    async downloadTo(local, remote, startAt = 0) {
      const rel = remote.slice(SOURCE.length + 1);
      const toStream = bytes => new Promise((resolve, reject) => { local.once('error', reject); local.end(Buffer.from(bytes), resolve); });
      if (sim.failAfter !== null && sim.downloaded.length >= sim.failAfter) {
        if (typeof local === 'string') fs.writeFileSync(local, sim.files[rel].slice(0, 3));
        else await new Promise(resolve => local.write(Buffer.from(sim.files[rel].slice(0, 3)), resolve));
        throw new Error('connection lost');
      }
      if (startAt > 0 && sim.refuseResume) throw new Error('550 REST not supported');
      if (startAt === 0 && typeof local === 'string') fs.rmSync(local, { force: true });
      sim.downloaded.push({ rel, startAt });
      const rest = Buffer.from(sim.files[rel]).subarray(startAt);
      if (typeof local === 'string') fs.appendFileSync(local, rest); else await toStream(rest);
      raw.tracker?.({ bytes: rest.length, bytesOverall: rest.length });
    },
  };
  let inventories = 0;
  sim.client = {
    inventoryDirectory: async remote => {
      inventories += 1;
      if (inventories % 2 === 0 && sim.beforeSecondInventory) sim.beforeSecondInventory();
      return ftp.directoryTransfers.inventory(raw, remote);
    },
    downloadDirectory: (remote, local, onProgress, hooks) => ftp.directoryTransfers.download(raw, remote, local, onProgress, hooks),
  };
  return sim;
}

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-ch1927-'));
  database.configure({ dataDir: path.join(root, 'db'), logger: { info() {}, warn() {}, error() {} } });
  await database.initialize();
  t.after(() => { database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const backupRoot = path.join(root, 'backups');
  fs.mkdirSync(backupRoot);
  const service = createVerifiedBackupService({ db: database, logger: { warn() {} } });
  const capture = (sim, extra = {}) => service.capture({ client: sim.client, gameId: GAME, title: 'Fixture', source: SOURCE, backupRoot, ...extra });
  return { backupRoot, capture, destination: path.join(backupRoot, FOLDER) };
}
const backupRows = () => database.runQuery('SELECT * FROM backups');
const copyRows = () => database.runQuery('SELECT * FROM local_copies');

test('a finished backup is recorded with hash evidence and counts as verified', async t => {
  const { capture, destination, backupRoot } = await fixture(t);
  const result = await capture(consoleSimulator());
  assert.equal(fs.readFileSync(path.join(destination, 'eboot.bin'), 'utf8'), 'program bytes');
  assert.match(result.inventoryHash, /^[a-f0-9]{64}$/);
  assert.match(result.notice, /verified|gecontroleerd/i);
  assert.equal(backupRows().length, 1);
  const [copy] = copyRows();
  assert.equal(copy.integrity_state, 'verified');
  assert.equal(copy.hash_algorithm, 'sha256');
  assert.equal(copy.inventory_hash, result.inventoryHash);
  assert.ok(copy.last_verified_at > 0);
  assert.equal(database.runQuery('SELECT verified_copy_count AS n FROM v_protection_health')[0].n, 1);
  assert.equal(fs.existsSync(path.join(backupRoot, '.chimera-incoming', FOLDER)), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(backupRoot, '.chimera-manifests', `${FOLDER}.json`), 'utf8'));
  assert.equal(manifest.files.length, 2);
  assert.equal(fs.existsSync(path.join(destination, '.chimera-manifests')), false, 'a restore must not send the manifest to the console');
});

test('a same-size edit at publication keeps the previous backup and its original proof', async t => {
  const { capture, destination, backupRoot } = await fixture(t);
  const old = await capture(consoleSimulator());
  const rename = fs.promises.rename;
  const incoming = path.join(backupRoot, '.chimera-incoming', FOLDER);
  const patch = t.mock.method(fs.promises, 'rename', async (from, to) => {
    await rename(from, to);
    if (from === incoming && to === destination) fs.writeFileSync(path.join(destination, 'eboot.bin'), 'modified byte');
  });
  try {
    await assert.rejects(capture(consoleSimulator()), { code: 'BACKUP_LOCAL_CHANGED' });
  } finally {
    patch.mock.restore();
  }
  assert.equal(fs.readFileSync(path.join(destination, 'eboot.bin'), 'utf8'), 'program bytes');
  assert.equal(copyRows()[0].inventory_hash, old.inventoryHash);
  await scanLocalLibraries({ roots: [backupRoot], db: database });
  assert.equal(database.runQuery('SELECT verified_copy_count AS n FROM v_protection_health')[0].n, 1);
});

test('a library scan keeps the evidence and finds one copy, not two', async t => {
  const { capture, backupRoot } = await fixture(t);
  await capture(consoleSimulator());
  await scanLocalLibraries({ roots: [backupRoot], db: database });
  const rows = copyRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].integrity_state, 'verified');
});

test('an interrupted copy is never recorded, keeps the old copy, and resumes safely', async t => {
  const { capture, destination } = await fixture(t);
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(destination, 'old.bin'), 'older backup');
  const sim = consoleSimulator();
  sim.failAfter = 1;
  await assert.rejects(() => capture(sim), error => error.code === 'FTP_TRANSFER_INCOMPLETE');
  assert.equal(backupRows().length, 0);
  assert.equal(copyRows().length, 0);
  assert.equal(fs.readFileSync(path.join(destination, 'old.bin'), 'utf8'), 'older backup');

  sim.failAfter = null;
  sim.downloaded.length = 0;
  await capture(sim);
  assert.deepEqual(sim.downloaded.map(item => item.startAt), [3], 'the finished file is kept and the broken one continues');
  assert.equal(fs.existsSync(path.join(destination, 'old.bin')), false, 'the proven copy replaced the old one');
  assert.equal(fs.readFileSync(path.join(destination, 'sce_sys', 'param.json'), 'utf8').length > 0, true);
  assert.equal(copyRows()[0].integrity_state, 'verified');
});

test('a console that changed between attempts throws the partial bytes away', async t => {
  const { capture, destination } = await fixture(t);
  const sim = consoleSimulator();
  sim.failAfter = 1;
  await assert.rejects(() => capture(sim));
  sim.failAfter = null;
  sim.files['eboot.bin'] = 'other program, different';
  sim.stamp = 'Feb 2 00:00';
  sim.downloaded.length = 0;
  await capture(sim);
  assert.ok(sim.downloaded.every(item => item.startAt === 0));
  assert.equal(fs.readFileSync(path.join(destination, 'eboot.bin'), 'utf8'), 'other program, different');
});

test('a console that changes during the copy gives no backup', async t => {
  const { capture, destination } = await fixture(t);
  const sim = consoleSimulator();
  sim.beforeSecondInventory = () => { sim.stamp = 'Mar 3 00:00'; };
  await assert.rejects(() => capture(sim), error => error.code === 'BACKUP_SOURCE_CHANGED');
  assert.equal(fs.existsSync(destination), false);
  assert.equal(backupRows().length, 0);
});

test('nothing to copy, an unsafe name or no room gives no backup', async t => {
  const { capture, destination } = await fixture(t);
  await assert.rejects(() => capture(consoleSimulator({})), error => error.code === 'BACKUP_EMPTY_SOURCE');
  const unsafe = consoleSimulator();
  unsafe.client.inventoryDirectory = async () => [{ rel: '../../escape.bin', size: 1, modifiedAt: 'x' }];
  await assert.rejects(() => capture(unsafe), error => error.code === 'BACKUP_UNSAFE_NAME');
  const sim = consoleSimulator();
  let needed = null;
  await assert.rejects(() => capture(sim, { assertSpace: ({ neededBytes }) => { needed = neededBytes; throw Object.assign(new Error('no room'), { code: 'NOT_ENOUGH_SPACE' }); } }), /no room/);
  assert.ok(needed > 0);
  assert.deepEqual(sim.downloaded, []);
  assert.equal(fs.existsSync(destination), false);
});

test('a scan while a backup is being copied does not register the partial copy', async t => {
  const { capture, backupRoot } = await fixture(t);
  const sim = consoleSimulator();
  sim.failAfter = 1;
  await assert.rejects(() => capture(sim));
  assert.ok(fs.existsSync(path.join(backupRoot, '.chimera-incoming', FOLDER, 'eboot.bin')));
  await scanLocalLibraries({ roots: [backupRoot], db: database });
  assert.equal(copyRows().length, 0);
  assert.equal(backupRows().length, 0);
});

test('a server that refuses to continue a file makes that file start over', async t => {
  const { capture, destination } = await fixture(t);
  const sim = consoleSimulator();
  sim.failAfter = 1;
  await assert.rejects(() => capture(sim));
  sim.failAfter = null;
  sim.refuseResume = true;
  sim.downloaded.length = 0;
  await capture(sim);
  assert.deepEqual(sim.downloaded.map(item => item.startAt), [0]);
  assert.equal(fs.readFileSync(path.join(destination, 'sce_sys', 'param.json'), 'utf8'), JSON.stringify({ titleId: GAME }));
});

test('a crash around the publish step restores the previous copy', async t => {
  const { capture, destination, backupRoot } = await fixture(t);
  const leftover = path.join(backupRoot, '.chimera-incoming', `${FOLDER}.replaced-1`);
  fs.mkdirSync(leftover, { recursive: true });
  fs.writeFileSync(path.join(leftover, 'old.bin'), 'older backup');
  await assert.rejects(() => capture(consoleSimulator({})), error => error.code === 'BACKUP_EMPTY_SOURCE');
  assert.equal(fs.readFileSync(path.join(destination, 'old.bin'), 'utf8'), 'older backup');
  assert.equal(fs.existsSync(leftover), false);
});

test('the game folder wins over patch and other sibling folders, and other consoles do not count', () => {
  const { resolveConsoleLocation: pick } = require('../../src/services/console-location');
  const row = (key, extra = {}) => ({ key: `legacy:${key}`, state: 'observed', lastSeenAt: 5, id: 1, profileId: 'a', ...extra });
  const main = `/mnt/sandbox/pfsmnt/${GAME}-app0`;
  const patch = `/mnt/sandbox/pfsmnt/${GAME}-app0-patch0`;
  assert.equal(pick({ gameId: GAME, installs: [row(main, { id: 1 }), row(patch, { id: 2, lastSeenAt: 9 })] }), main);
  assert.equal(pick({ gameId: GAME, installs: [row(patch)] }), null, 'a patch alone is not the game');
  assert.equal(pick({ gameId: GAME, activeProfileId: 'b', installs: [row(main)] }), null);
  assert.equal(pick({ gameId: GAME, activeProfileId: 'b', installs: [row(main)], saved: '/saved' }), null, 'a saved path may be from the other console');
  assert.equal(pick({ gameId: GAME, activeProfileId: 'b', installs: [row(main, { profileId: 'legacy-console' })] }), main);
  assert.equal(pick({ gameId: GAME, installs: [], saved: '/saved' }), '/saved');
  assert.equal(pick({ gameId: GAME, installs: [row('/saved/', { state: 'absent' })], saved: '/saved' }), null);
});

test('byte progress with a total reaches the queue', async t => {
  const { capture } = await fixture(t);
  const events = [];
  await capture(consoleSimulator(), { onProgress: info => events.push(info) });
  const download = events.find(event => event.bytes > 0);
  assert.ok(download.bytesOverall > 0);
  assert.ok(download.totalBytes > 0);
  assert.ok(download.currentFileSize > 0);
  assert.ok(events.some(event => /Checking|controleren/i.test(event.file)));
});

test('an existing backup stays usable and shows as not yet verified', async t => {
  const { backupRoot } = await fixture(t);
  const existing = path.join(backupRoot, FOLDER);
  fs.mkdirSync(path.join(existing, 'sce_sys'), { recursive: true });
  fs.writeFileSync(path.join(existing, 'sce_sys', 'param.json'), JSON.stringify({ titleId: GAME }));
  fs.writeFileSync(path.join(existing, 'eboot.bin'), 'older');
  await scanLocalLibraries({ roots: [backupRoot], db: database });
  const [title] = database.listLibraryTitles({ search: GAME }).items;
  assert.equal(title.localCopies.length, 1);
  assert.notEqual(title.localCopies[0].integrityState, 'verified');
  assert.equal(title.protection.localCopyCount, 1);
  assert.match(fs.readFileSync(path.join(__dirname, '../../renderer/modules/backups.js'), 'utf8'), /protection\.copy\.notVerified/);
});

test('both backup routes in the server use the verified path', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.equal(source.split('return captureBackup({').length - 1, 2);
  assert.doesNotMatch(source, /client\.downloadDirectory\(/);
});

test('publishing retries a briefly locked folder on Windows and nothing else', async () => {
  const { renameWithRetry } = require('../../src/services/verified-backup-service');
  const locked = code => Object.assign(new Error(code), { code });
  const flaky = failures => { let calls = 0; const rename = async () => { calls += 1; if (calls <= failures) throw locked('EPERM'); }; return { rename, calls: () => calls }; };
  const quick = { platform: 'win32', delay: async () => {} };
  const twice = flaky(2);
  await renameWithRetry('a', 'b', { ...quick, rename: twice.rename });
  assert.equal(twice.calls(), 3, 'a scanner lock clears, so the publish goes through');
  const always = flaky(99);
  await assert.rejects(() => renameWithRetry('a', 'b', { ...quick, rename: always.rename }), error => error.code === 'EPERM');
  assert.equal(always.calls(), 5, 'gives up after a bounded number of tries');
  const linux = flaky(1);
  await assert.rejects(() => renameWithRetry('a', 'b', { platform: 'linux', delay: async () => {}, rename: linux.rename }), error => error.code === 'EPERM');
  assert.equal(linux.calls(), 1, 'other systems report the error at once');
  let missing = 0;
  await assert.rejects(() => renameWithRetry('a', 'b', { ...quick, rename: async () => { missing += 1; throw locked('ENOENT'); } }), error => error.code === 'ENOENT');
  assert.equal(missing, 1, 'only lock errors are retried');
});

test('a failed publish keeps the previous proof with the previous copy', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/services/verified-backup-service.js'), 'utf8');
  const publish = source.indexOf('await renameWithRetry(incoming, destination)');
  const manifest = source.indexOf('atomicJson(path.join(backupRoot, BACKUP_MANIFEST_DIRECTORY');
  assert.ok(publish > 0 && manifest > publish, 'the manifest is written after the copy is published');
});

test('a backup hands its first listing to the download instead of walking the console again', async t => {
  const { capture } = await fixture(t);
  const sim = consoleSimulator({ 'eboot.bin': 'program bytes', 'sce_sys/param.json': JSON.stringify({ titleId: GAME }), 'sce_sys/about/right.sprx': 'module' });
  let handed = null;
  const original = sim.client.downloadDirectory;
  sim.client.downloadDirectory = (remote, local, onProgress, hooks) => { handed = hooks.files; return original(remote, local, onProgress, hooks); };
  await capture(sim);
  assert.deepEqual(handed.map(file => file.rel).sort(), ['eboot.bin', 'sce_sys/about/right.sprx', 'sce_sys/param.json']);
});
