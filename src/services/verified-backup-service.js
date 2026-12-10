'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { L } = require('../core/localized-message');
const { observeLocalCopy } = require('../core/local-copy-fingerprint');
const { BACKUP_INCOMING_DIRECTORY, BACKUP_MANIFEST_DIRECTORY, recordVerifiedCopy } = require('./local-library-scanner');

const SCHEMA = 'chimera.verified-backup.v1';

function backupError(message, code) {
  return Object.assign(new Error(message), { code });
}

function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, filename);
}

function readJournal(filename) {
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function hashFile(filename, throwIfCancelled) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(filename, { highWaterMark: 4 * 1024 * 1024 });
    input.on('data', chunk => {
      try { throwIfCancelled?.(); hash.update(chunk); } catch (error) { input.destroy(error); }
    });
    input.once('error', reject);
    input.once('end', () => resolve(hash.digest('hex')));
  });
}

// On Windows a virus scanner or the search indexer can hold a just-written file for a moment, so a
// folder rename fails with EPERM, EACCES or EBUSY. Try a few times; any other error, or any other
// system, reports at once.
const LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
async function renameWithRetry(from, to, { rename = fs.promises.rename, platform = process.platform, attempts = 5, delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await rename(from, to); } catch (error) {
      if (platform !== 'win32' || !LOCK_CODES.has(error.code) || attempt >= attempts) throw error;
      await delay(100 * attempt);
    }
  }
}

const localPathOf = (root, relativePath) => path.join(root, ...relativePath.split('/'));

function assertSafeInventory(files) {
  for (const { rel } of files) {
    if (rel.split('/').some(part => !part || part === '.' || part === '..' || /[\\\0-\x1f\x7f]/.test(part))) {
      throw backupError(L('The PS5 reported an unsafe file name, so this backup was stopped.', 'De PS5 meldde een onveilige bestandsnaam, dus deze back-up is gestopt.'), 'BACKUP_UNSAFE_NAME');
    }
  }
}

const inventoryKey = files => JSON.stringify(
  files.map(({ rel, size, modifiedAt }) => [rel, size, modifiedAt ?? null]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
);

// Every backup from the console takes this path: copy into a hidden work folder, prove the copy,
// then publish it in one rename. FTP offers no hash of the console's side, so "verified" means: all
// files are there at the size the console reports, the console did not change during the copy, and
// two separate reads of the copy give the same SHA-256.
function createVerifiedBackupService({ db, logger, now = () => Date.now() }) {
  async function capture({ client, gameId, title = '', source, backupRoot, assertSpace, onProgress, throwIfCancelled, downloadHooks = {} }) {
    const folder = path.posix.basename(source);
    const destination = path.join(backupRoot, folder);
    const incomingRoot = path.join(backupRoot, BACKUP_INCOMING_DIRECTORY);
    const incoming = path.join(incomingRoot, folder);
    const journal = `${incoming}.inventory.json`;

    // A crash around the publish step leaves the previous copy here: bring it back or finish the job.
    if (fs.existsSync(incomingRoot)) {
      for (const name of fs.readdirSync(incomingRoot).filter(item => item.startsWith(`${folder}.replaced-`))) {
        const leftover = path.join(incomingRoot, name);
        if (fs.existsSync(destination)) await fs.promises.rm(leftover, { recursive: true, force: true });
        else fs.renameSync(leftover, destination);
      }
    }
    const files = await client.inventoryDirectory(source);
    if (!files.length) {
      throw backupError(L('The PS5 reported no files for this game, so nothing was backed up.', 'De PS5 meldde geen bestanden voor dit spel, dus er is niets geback-upt.'), 'BACKUP_EMPTY_SOURCE');
    }
    assertSafeInventory(files);
    const identity = inventoryKey(files);
    const previous = readJournal(journal);
    if (previous?.identity !== identity) {
      // Bytes from another state of the console can never be resumed.
      await fs.promises.rm(incoming, { recursive: true, force: true });
    }
    fs.mkdirSync(incoming, { recursive: true });
    atomicJson(journal, { schema: SCHEMA, gameId, source, identity });

    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    // Files received whole are hashed on the way in; each file is still read back from disk once below.
    const received = new Map();
    await client.downloadDirectory(source, incoming, info => {
      throwIfCancelled?.();
      onProgress?.(info);
    }, { ...downloadHooks, files, onPlan: assertSpace, onFileDigest: (rel, sha256) => received.set(rel, sha256) });

    if (inventoryKey(await client.inventoryDirectory(source)) !== identity) {
      throw backupError(L('The game changed on the PS5 during the backup. The copy was not kept as a backup and will start again.', 'Het spel veranderde op de PS5 tijdens de back-up. De kopie is niet als back-up bewaard en begint opnieuw.'), 'BACKUP_SOURCE_CHANGED');
    }

    const report = (done, step) => onProgress?.({
      file: step, filesDone: done, filesTotal: files.length, bytes: 0, bytesOverall: totalBytes, totalBytes,
    });
    const checked = [];
    for (const [index, file] of files.entries()) {
      throwIfCancelled?.();
      report(index + 1, L('Checking the copy', 'Kopie controleren'));
      const localPath = localPathOf(incoming, file.rel);
      if (fs.statSync(localPath).size !== file.size) {
        throw backupError(L(`A file does not match the size on the PS5: ${file.rel}.`, `Een bestand wijkt af van de grootte op de PS5: ${file.rel}.`), 'BACKUP_SIZE_MISMATCH');
      }
      checked.push({ relativePath: file.rel, size: file.size, sha256: received.get(file.rel) || await hashFile(localPath, throwIfCancelled) });
    }
    function changedAfterVerification() {
      return backupError(L('The local copy changed during verification or publication.', 'De lokale kopie veranderde tijdens verificatie of publicatie.'), 'BACKUP_LOCAL_CHANGED');
    }
    const before = await observeLocalCopy(incoming);
    if (before?.sizeBytes !== totalBytes || before?.fileCount !== files.length) throw changedAfterVerification();
    for (const [index, file] of checked.entries()) {
      report(index + 1, L('Checking the copy again', 'Kopie opnieuw controleren'));
      if (await hashFile(localPathOf(incoming, file.relativePath), throwIfCancelled) !== file.sha256) {
        await fs.promises.rm(incoming, { recursive: true, force: true });
        throw backupError(L(`A file could not be read back correctly: ${file.relativePath}. Check the backup disk.`, `Een bestand kon niet correct worden teruggelezen: ${file.relativePath}. Controleer de back-upschijf.`), 'BACKUP_HASH_MISMATCH');
      }
    }
    const after = await observeLocalCopy(incoming);
    if (after?.contentFingerprint !== before.contentFingerprint) throw changedAfterVerification();

    const inventoryHash = crypto.createHash('sha256').update(JSON.stringify(checked)).digest('hex');
    const verifiedAt = now();

    const replaced = fs.existsSync(destination) ? path.join(incomingRoot, `${folder}.replaced-${verifiedAt}`) : null;
    if (replaced) await renameWithRetry(destination, replaced);
    let published;
    try {
      await renameWithRetry(incoming, destination);
      published = await observeLocalCopy(destination);
      if (published?.contentFingerprint !== after.contentFingerprint) throw changedAfterVerification();
    } catch (error) {
      try {
        const current = fs.lstatSync(destination, { throwIfNoEntry: false });
        if (current?.isDirectory() && after.rootIdentity.device === current.dev && after.rootIdentity.inode === current.ino
          && !fs.existsSync(incoming)) await renameWithRetry(destination, incoming);
        if (replaced && !fs.existsSync(destination)) await renameWithRetry(replaced, destination);
      } catch (recoveryError) { error.recoveryError = recoveryError; }
      throw error;
    }
    fs.rmSync(journal, { force: true });
    // The proof is written only after the copy is published, so a failed publish that brings the old copy
    // back never leaves it with the new copy's manifest.
    atomicJson(path.join(backupRoot, BACKUP_MANIFEST_DIRECTORY, `${folder}.json`), {
      schema: SCHEMA, gameId, source, verifiedAt, inventoryHash, hashAlgorithm: 'sha256', files: checked,
    });

    db.upsertGameMinimal(gameId);
    db.upsertBackup({ game_id: gameId, backup_path: destination, size: totalBytes, backup_type: 'folder' });
    await recordVerifiedCopy(db, {
      root: backupRoot, fullPath: destination, gameId, title, sizeBytes: totalBytes, inventoryHash, manifestId: `${SCHEMA}:${folder}`, verifiedAt,
      contentObservation: published,
    });
    if (replaced) {
      await fs.promises.rm(replaced, { recursive: true, force: true }).catch(error => {
        logger?.warn?.(`[Backup] Vorige kopie ${replaced} kon niet worden opgeruimd: ${error.message}`);
      });
    }
    return {
      localPath: destination,
      inventoryHash,
      notice: L('Backup verified: complete and unchanged during the copy.', 'Back-up gecontroleerd: compleet en onveranderd tijdens het kopiëren.'),
    };
  }

  return { capture };
}

module.exports = { SCHEMA, createVerifiedBackupService, renameWithRetry };
