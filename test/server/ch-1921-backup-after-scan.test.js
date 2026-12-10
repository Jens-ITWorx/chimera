'use strict';
// CH-1921: a scan is enough to back up or remove a game. No legacy games row, and no opened window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const database = require('../../src/database');
const { reconcileConsoleScan } = require('../../src/services/console-scan-reconciler');
const { createRegistry } = require('../../src/server/create-registry');

const repo = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');
const GAME = 'PPSA19210';
const LOCATION = `/mnt/sandbox/pfsmnt/${GAME}-app0`;

function ps5Simulator() {
  const calls = { downloaded: [], removed: [] };
  let finishDownload;
  const downloadFinished = new Promise(resolve => { finishDownload = resolve; });
  return {
    calls, downloadFinished,
    isConnected: () => true, hasCredentials: () => true,
    listDir: async () => [],
    removeDir: async remote => { calls.removed.push(remote); },
    inventoryDirectory: async () => [{ rel: 'eboot.bin', size: 7, modifiedAt: 'Jan 1 00:00' }],
    downloadDirectory: async (remote, local) => {
      fs.mkdirSync(local, { recursive: true });
      fs.writeFileSync(path.join(local, 'eboot.bin'), 'fixture');
      calls.downloaded.push(remote);
      finishDownload();
    },
  };
}

function scanOnePs5Game(generation = 1, games = [{ game_id: GAME, title: 'Scan only', ftp_path: LOCATION, scan_root: '/mnt/sandbox/pfsmnt/', version: '1.00' }]) {
  return reconcileConsoleScan(database, {
    provider: 'ftp', generation, games, count: games.length,
    root_coverage: [{ root: '/mnt/sandbox/pfsmnt/', coverage_state: 'complete' }],
    started_at: Date.now(), completed_at: Date.now(),
  }, { consoleProfileId: 'legacy-console' });
}

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-ch1921-'));
  database.configure({ dataDir: path.join(root, 'db'), logger: { info() {}, warn() {}, error() {} } });
  await database.initialize();
  const ftp = ps5Simulator();
  const values = new Map();
  const dirs = { root, cache: path.join(root, 'cache'), backups: path.join(root, 'backups'), tmp: path.join(root, 'tmp'), config: path.join(root, 'config'), logs: path.join(root, 'logs') };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  const registry = createRegistry({
    db: database, ftp,
    settings: { get: (key, fallback) => (values.has(key) ? values.get(key) : fallback), set: (key, value) => values.set(key, value) },
    secrets: { get: () => '', has: () => false, set() {}, delete() {} },
    paths: dirs,
    logger: { info() {}, warn() {}, error() {}, audit() {}, file: path.join(dirs.logs, 'chimera.log') },
    capabilities: { features: {} }, broadcast() {}, appRoot: repo,
  });
  t.after(() => { registry.dispose?.(); database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { registry, ftp, run: (name, input) => registry.commands.get(name).handler(input) };
}

const legacyRow = () => database.runQuery(`SELECT game_id FROM games WHERE game_id = '${GAME}'`)[0];

test('Back up from PS5 works straight after a scan, with no legacy row and no opened window', async t => {
  const { run, ftp } = await fixture(t);
  assert.equal(scanOnePs5Game().applied, true);
  assert.equal(legacyRow(), undefined, 'the scan alone must not need a legacy games row');
  const result = await run('ftp:download-folder', { game_id: GAME });
  assert.equal(result.success, true);
  await ftp.downloadFinished;
  assert.deepEqual(ftp.calls.downloaded, [LOCATION]);
});

test('Remove from PS5 works straight after a scan and records the title as absent', async t => {
  const { run, ftp } = await fixture(t);
  scanOnePs5Game(2);
  assert.equal((await run('ftp:delete-game', { game_id: GAME })).success, true);
  assert.deepEqual(ftp.calls.removed, [LOCATION]);
  const states = database.runQuery('SELECT install_state FROM console_installs').map(row => row.install_state);
  assert.deepEqual(states, ['absent']);
  await assert.rejects(() => run('ftp:delete-game', { game_id: GAME }), /path|pad/i, 'a removed game has no location left');
  assert.equal(ftp.calls.removed.length, 1);
});

test('the location follows the newest scan instead of an older saved path', async t => {
  const { run, ftp } = await fixture(t);
  scanOnePs5Game(3);
  database.ensureMetadataGame(GAME);
  database.updateGame(GAME, { ftp_path: '/mnt/ext1/old-location' });
  assert.equal(await run('ftp:find-game', { game_id: GAME }), LOCATION);
  await run('ftp:download-folder', { game_id: GAME });
  await ftp.downloadFinished;
  assert.deepEqual(ftp.calls.downloaded, [LOCATION]);
});

test('a saved path still works for a game that no scan has seen, but not once a scan marked it absent', async t => {
  await fixture(t);
  database.upsertGame({ title: 'Older', game_id: 'PPSA19211', content_id: '', size: 0, ftp_path: '/mnt/ext1/PPSA19211-app0', last_scanned: Date.now() });
  assert.equal(database.getConsoleLocation('PPSA19211'), '/mnt/ext1/PPSA19211-app0');
  scanOnePs5Game(4);
  database.updateGame(GAME, { ftp_path: LOCATION });
  assert.equal(database.getConsoleLocation(GAME), LOCATION);
  database.markConsoleInstallAbsent(GAME, LOCATION);
  assert.equal(database.getConsoleLocation(GAME), null);
});

test('the library rows carry the scanned location, so buttons do not wait for a window', async t => {
  await fixture(t);
  scanOnePs5Game(5);
  const title = database.listLibraryTitles({ search: GAME }).items[0];
  assert.equal(title.ftp_path, LOCATION);
});

test('updating a game that does not exist fails visibly; a catalogued title gets its row', async t => {
  await fixture(t);
  assert.throws(() => database.updateGame('PPSA00000', { ftp_path: '/x' }), /PPSA00000/);
  scanOnePs5Game(6);
  database.updateGame(GAME, { metadata_last_error: 'kept' });
  assert.equal(database.getGame(GAME).metadata_last_error, 'kept');
});

test('opening a game window no longer writes the location', () => {
  const source = read('src/renderer/modal.js');
  const start = source.indexOf('window.pork.ftpFindGame(game_id).then');
  assert.ok(start > 0);
  assert.doesNotMatch(source.slice(start, start + 500), /updateGame/);
});

test('a status raised while a dialog is open appears inside that dialog', () => {
  const source = read('renderer/modules/state.js');
  const body = source.slice(source.indexOf('function setStatus('), source.indexOf('function titleHue('));
  assert.match(body, /activeDialog\(\)/);
  assert.match(body, /chimera-dialog-status/);
  assert.match(read('src/styles/components.css'), /\.chimera-dialog-status/);
});

test('My games refreshes after a scan', () => {
  const source = read('src/renderer/connection.js');
  const body = source.slice(source.indexOf("$('btn-scan').addEventListener"), source.indexOf("$('btn-scan').disabled = false"));
  assert.match(body, /loadGames\(\)/);
});

test('the fake database in ch-0003 no longer creates rows on update', () => {
  const source = read('test/server/ch-0003-registry-queue-completion.test.js');
  assert.doesNotMatch(source, /games\.get\(String\(gameId\)\) \|\| \{ game_id: String\(gameId\), ftp_path: '' \}/);
});
