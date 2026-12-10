'use strict';
// The night scrub finds a library copy whose bytes changed after it was verified. Simulators only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const database = require('../../src/database');
const ftp = require('../../src/ftp');
const { hashFile } = require('../../src/hashing');
const { createVerifiedBackupService } = require('../../src/services/verified-backup-service');
const { createLibraryScrubService } = require('../../src/services/library-scrub-service');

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


test('a verified copy passes the scrub, a changed byte marks it and notifies', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-scrub-service-'));
  database.configure({ dataDir: path.join(root, 'db'), logger: { info() {}, warn() {}, error() {} } });
  await database.initialize();
  t.after(() => { database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const backupRoot = path.join(root, 'backups'); fs.mkdirSync(backupRoot);
  await createVerifiedBackupService({ db: database, logger: { warn() {} } }).capture({ client: consoleSimulator().client, gameId: GAME, title: 'Fixture', source: SOURCE, backupRoot });
  const notices = [];
  const scrub = createLibraryScrubService({ db: database, settings: { get: (key, fallback) => fallback }, hashFile, notify: async input => notices.push(input), now: () => 4242 });
  assert.deepEqual(await scrub.run(), { checked: 1, damaged: 0, bytesRead: 13 + JSON.stringify({ titleId: GAME }).length });
  assert.equal(database.runQuery('SELECT last_verified_at AS at FROM local_copies')[0].at, 4242);
  fs.writeFileSync(path.join(backupRoot, FOLDER, 'eboot.bin'), 'program bytez');
  const damaged = await scrub.run();
  assert.equal(damaged.damaged, 1);
  assert.equal(database.runQuery('SELECT integrity_state AS state FROM local_copies')[0].state, 'needs_attention');
  assert.equal(notices.length, 1);
  assert.equal(fs.readFileSync(path.join(backupRoot, FOLDER, 'eboot.bin'), 'utf8'), 'program bytez', 'nothing is repaired or deleted');
  fs.writeFileSync(path.join(backupRoot, FOLDER, 'eboot.bin'), 'program bytes');
  const extra = path.join(backupRoot, FOLDER, 'extra.bin');
  fs.writeFileSync(extra, '');
  assert.equal((await scrub.run()).damaged, 1, 'a zero-byte extra file changes the inventory');
  fs.rmSync(extra);
  assert.equal((await scrub.run()).damaged, 0);
  const [copy] = database.runQuery('SELECT integrity_state, hash_state, content_fingerprint FROM local_copies');
  assert.equal(copy.integrity_state, 'verified');
  assert.equal(copy.hash_state, 'recorded');
  assert.match(copy.content_fingerprint, /^[a-f0-9]{64}$/);
});
