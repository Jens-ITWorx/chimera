'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const database = require('../../src/database');
const { recordVerifiedCopy, scanLocalLibraries } = require('../../src/services/local-library-scanner');
const { createV3Repositories } = require('../../src/services/v3-repositories');
const protection = require('../../renderer/modules/protection-model');

const gameId = 'PPSA22006';
const originalHash = 'a'.repeat(64);
const otherHash = 'b'.repeat(64);

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-verification-invalidation-'));
  database.configure({ dataDir: path.join(root, 'db'), logger: { info() {}, warn() {}, error() {} } });
  await database.initialize();
  t.after(async () => {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const library = path.join(root, 'library');
  fs.mkdirSync(library);
  const scan = async () => {
    await delay(2);
    return scanLocalLibraries({ roots: [library], db: database });
  };
  const row = (copyType) => database.runQuery(`SELECT * FROM local_copies WHERE copy_type='${copyType}'`)[0];
  const title = () => database.listLibraryTitles({ search: gameId }).items[0];
  const counts = () => protection.evaluate(title().localCopies.map((copy, i) => protection.normalizeCopy({}, copy, i)));
  return { library, scan, row, title, counts };
}

test('nested changes invalidate folder proof and a new verification restores it', async (t) => {
  const f = await fixture(t);
  const folder = path.join(f.library, gameId + '-app0');
  const nested = path.join(folder, 'sce_sys');
  const metadataFile = path.join(nested, 'param.json');
  const child = path.join(nested, 'content.bin');
  const metadata = (version) => JSON.stringify({ titleId: gameId, contentVersion: version });
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(child, Buffer.alloc(100, 1));
  fs.writeFileSync(metadataFile, metadata('01.000.000'));
  await f.scan();
  const verify = (inventoryHash) => recordVerifiedCopy(database, {
    root: f.library, fullPath: folder, gameId, sizeBytes: fs.statSync(child).size + fs.statSync(metadataFile).size
      + (fs.existsSync(path.join(nested, 'extra.bin')) ? 5 : 0),
    inventoryHash, manifestId: 'fixture-manifest', verifiedAt: Date.now(),
  });
  await verify(originalHash);
  await f.scan();
  assert.equal(f.counts().healthyCopyCount, 1);
  const sameLength = fs.statSync(child).size;
  fs.writeFileSync(child, Buffer.alloc(sameLength, 2));
  fs.utimesSync(child, new Date('2024-01-01'), new Date('2024-01-01'));
  await f.scan();
  assert.equal(f.counts().healthyCopyCount, 0);
  assert.equal(f.title().protection.verifiedCopyCount, 0);
  assert.equal(f.row('folder').inventory_hash, originalHash);
  assert.ok(f.row('folder').last_verified_at);
  await verify(otherHash);
  assert.equal(f.title().protection.verifiedCopyCount, 1);
  fs.writeFileSync(child, Buffer.alloc(200, 3));
  fs.writeFileSync(metadataFile, metadata('02.000.000'));
  await f.scan();
  assert.equal(f.title().protection.verifiedCopyCount, 0);
  assert.equal(f.row('folder').size_bytes, 200 + fs.statSync(metadataFile).size);
  assert.match(f.row('folder').base_version, /2/);
  const extra = path.join(nested, 'extra.bin');
  fs.writeFileSync(extra, 'extra');
  await verify(otherHash);
  fs.rmSync(extra);
  await f.scan();
  assert.equal(f.title().protection.verifiedCopyCount, 0);
});

test('images, archives and registered packages lose current proof on same-size rewrites', async (t) => {
  const f = await fixture(t);
  const fileNames = [gameId + '.img', gameId + '.zip', gameId + '.pkg'];
  for (const file of fileNames) fs.writeFileSync(path.join(f.library, file), 'first');
  await f.scan();
  database.runMutatingSqlWithParams("UPDATE local_copies SET copy_type='package-set' WHERE relative_path=@path", { path: fileNames[2] });
  database.runMutatingSqlWithParams(
    "UPDATE local_copies SET integrity_state='verified', hash_state='recorded', hash_algorithm='sha256', inventory_hash=@hash, last_verified_at=@at",
    { hash: originalHash, at: Date.now() },
  );
  await f.scan();
  assert.equal(f.title().protection.verifiedCopyCount, 3);
  await delay(2);
  for (const file of fileNames) fs.writeFileSync(path.join(f.library, file), 'other');
  await f.scan();
  assert.equal(f.title().protection.verifiedCopyCount, 0);
  for (const type of ['image', 'archive', 'package-set']) {
    assert.equal(f.row(type).inventory_hash, originalHash);
    assert.equal(f.row(type).size_bytes, 5);
  }
});

test('older observations and unavailable roots preserve newer verification and console isolation', async (t) => {
  const f = await fixture(t);
  const file = path.join(f.library, gameId + '.img');
  fs.writeFileSync(file, 'fixture');
  await f.scan();
  const copy = f.row('image');
  const verifiedAt = copy.last_seen_at + 100;
  database.runMutatingSqlWithParams(
    "UPDATE local_copies SET integrity_state='verified', hash_state='recorded', hash_algorithm='sha256', inventory_hash=@hash, last_verified_at=@at",
    { hash: crypto.createHash('sha256').update('fixture').digest('hex'), at: verifiedAt },
  );
  const stale = createV3Repositories(database).localCopies.upsertLocalCopy({
    titleId: copy.title_id, volumeId: copy.volume_id, relativePath: copy.relative_path,
    copyType: 'image', sizeBytes: 200, generation: verifiedAt - 1, availabilityState: 'available',
  });
  assert.equal(stale.reason, 'outdated-evidence');
  fs.renameSync(f.library, f.library + '-offline');
  const report = await f.scan();
  assert.notEqual(report.coverage, 'complete');
  assert.equal(f.row('image').integrity_state, 'verified');
  assert.equal(database.runQuery('SELECT COUNT(*) AS n FROM console_installs')[0].n, 0);
});

test('an observed copy without readable identity retains only historical evidence', async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.library, gameId + '.img'), 'fixture');
  await f.scan();
  const copy = f.row('image');
  database.runMutatingSqlWithParams(
    "UPDATE local_copies SET integrity_state='verified', hash_state='recorded', hash_algorithm='sha256', inventory_hash=@hash, last_verified_at=@at",
    { hash: originalHash, at: copy.last_seen_at },
  );
  createV3Repositories(database).localCopies.upsertLocalCopy({
    titleId: copy.title_id, volumeId: copy.volume_id, relativePath: copy.relative_path, copyType: 'image',
    generation: copy.last_seen_at + 1, availabilityState: 'available', observationMissing: true,
  });
  assert.equal(f.title().protection.verifiedCopyCount, 0);
  assert.equal(f.row('image').inventory_hash, originalHash);
});
