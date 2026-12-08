'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { hashFile } = require('../hashing');

const SNAPSHOT_ID = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const MAX_FILES = 250_000;

function snapshotId() {
  return `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}-${crypto.randomBytes(4).toString('hex')}`;
}

function isInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function safeLabel(value) {
  const label = String(value || 'Handmatige replicatie').trim().replace(/[\0\r\n]/g, ' ');
  return label.slice(0, 160) || 'Handmatige replicatie';
}

async function listFiles(root, sourceId) {
  const files = [];
  const queue = [''];
  while (queue.length) {
    const relativeDirectory = queue.shift();
    const directory = path.join(root, relativeDirectory);
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw new Error(`Symlink geweigerd in back-upbron: ${path.join(sourceId, relativeDirectory, entry.name)}`);
      const relative = path.join(relativeDirectory, entry.name);
      if (entry.isDirectory()) queue.push(relative);
      else if (entry.isFile()) {
        const fullPath = path.join(root, relative);
        const stat = await fs.promises.stat(fullPath);
        files.push({ sourceId, relative: relative.split(path.sep).join('/'), fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
        if (files.length > MAX_FILES) throw new Error(`Back-upbron bevat meer dan ${MAX_FILES.toLocaleString('nl-BE')} bestanden.`);
      }
    }
  }
  return files;
}

function createBackupReplicationService({ paths, settings = null, logger = console, broadcast = () => {}, targetRoot = process.env.CHIMERA_REPLICATION_DIR || '/replication', gameBackupsRoot = '/game-backups' }) {
  const root = path.resolve(targetRoot);
  let inFlight = null;
  let lastProgress = null;

  function retentionPolicy() {
    return {
      enabled: settings ? settings.get('backup.replicationRetentionEnabled', true) !== false : true,
      maxSnapshots: Math.max(2, Math.min(365, Number(settings?.get?.('backup.replicationRetention', 14)) || 14)),
      maxAgeDays: Math.max(7, Math.min(3_650, Number(settings?.get?.('backup.replicationMaxAgeDays', 180)) || 180)),
    };
  }

  function sourceDefinitions(includeGameBackups = false) {
    const sources = [{ id: 'chimera-core', label: 'Chimera recovery en Save Vault', root: path.resolve(paths.backups) }];
    if (includeGameBackups) sources.push({ id: 'game-backups', label: 'Gameback-ups', root: path.resolve(gameBackupsRoot) });
    return sources;
  }

  function assertSafeTarget({ requireWritable = false } = {}) {
    if (!fs.existsSync(root)) throw new Error('The secondary backup target is not mounted. Attach a separate volume at /replication.');
    const stat = fs.statSync(root);
    if (!stat.isDirectory()) throw new Error('Het replicatiedoel is geen map.');
    const targetReal = fs.realpathSync.native(root);
    for (const source of sourceDefinitions(true)) {
      if (!fs.existsSync(source.root)) continue;
      const sourceReal = fs.realpathSync.native(source.root);
      if (isInside(targetReal, sourceReal) || isInside(sourceReal, targetReal)) throw new Error('Replicatiedoel en bron mogen niet in elkaar liggen.');
    }
    if (requireWritable) fs.accessSync(targetReal, fs.constants.R_OK | fs.constants.W_OK);
    return targetReal;
  }

  function snapshotDirectories() {
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && SNAPSHOT_ID.test(entry.name))
      .map(entry => entry.name)
      .sort().reverse();
  }

  function readManifest(id) {
    if (!SNAPSHOT_ID.test(String(id || ''))) throw new Error('Ongeldige replicatiesnapshot-ID.');
    const manifestPath = path.join(root, id, 'manifest.json');
    if (!fs.existsSync(manifestPath)) throw new Error('Replicatiemanifest ontbreekt.');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.schema !== 1 || manifest.id !== id || !Array.isArray(manifest.files)) throw new Error('Ongeldig replicatiemanifest.');
    return manifest;
  }

  function list() {
    if (!fs.existsSync(root)) return [];
    return snapshotDirectories().map(id => {
      try {
        const manifest = readManifest(id);
        return {
          id,
          label: manifest.label,
          createdAt: manifest.createdAt,
          completedAt: manifest.completedAt,
          files: manifest.files.length,
          bytes: manifest.totalBytes,
          sourceIds: manifest.sourceIds,
          verifiedAt: manifest.verifiedAt || null,
          lastRestoreDrillAt: manifest.lastRestoreDrillAt || null,
          lastRestoreDrillDurationMs: manifest.lastRestoreDrillDurationMs == null
            ? null
            : (Number.isFinite(Number(manifest.lastRestoreDrillDurationMs)) ? Math.max(0, Number(manifest.lastRestoreDrillDurationMs)) : null),
        };
      } catch (error) {
        return { id, invalid: true, error: error.message };
      }
    });
  }

  function status() {
    let available = false;
    let writable = false;
    let error = null;
    let storage = null;
    try {
      const target = assertSafeTarget();
      available = true;
      try { fs.accessSync(target, fs.constants.R_OK | fs.constants.W_OK); writable = true; } catch (_) { writable = false; }
      if (typeof fs.statfsSync === 'function') {
        const stat = fs.statfsSync(target);
        storage = { totalBytes: Number(stat.blocks) * Number(stat.bsize), availableBytes: Number(stat.bavail) * Number(stat.bsize) };
      }
    } catch (caught) { error = caught.message; }
    const targetContract = { schema: 1, type: 'filesystem-snapshot', atomicPublish: true, hashVerified: true, offHost: 'unknown', immutable: false, immutableReason: 'Filesystem permissions, physical location or NAS snapshots must be enforced outside Chimera.' };
    const snapshots = list();
    const latest = snapshots.find(item => !item.invalid) || null;
    const latestVerified = snapshots.find(item => !item.invalid && item.verifiedAt) || null;
    const latestDrill = snapshots.find(item => !item.invalid && item.lastRestoreDrillAt) || null;
    const protection = {
      schema: 1,
      threeTwoOneSatisfied: false,
      copiesObserved: latest ? 2 : 1,
      mediaTypesObserved: 'unknown',
      offsiteObserved: false,
      immutableObserved: targetContract.immutable,
      effectiveRpoSeconds: latest?.completedAt ? Math.max(0, Math.round((Date.now() - Date.parse(latest.completedAt)) / 1000)) : null,
      lastVerifiedAt: latestVerified?.verifiedAt || null,
      lastRestoreDrillAt: latestDrill?.lastRestoreDrillAt || null,
      lastRestoreDrillDurationMs: Number.isFinite(latestDrill?.lastRestoreDrillDurationMs)
        ? latestDrill.lastRestoreDrillDurationMs
        : null,
      blockers: [
        latest ? 'A third independently managed copy is not attested.' : 'No replication snapshot exists.',
        'A second storage medium is not attested.',
        'An off-site copy is not attested.',
        'Immutability is not enforced by Chimera.',
      ],
    };
    return { target: root, available, writable, running: Boolean(inFlight), progress: lastProgress, storage, snapshots, retention: retentionPolicy(), targetContract, protection, error };
  }

  function retentionPreview() {
    const policy = retentionPolicy();
    const snapshots = list().filter(item => !item.invalid);
    const cutoff = Date.now() - policy.maxAgeDays * 86_400_000;
    const removable = policy.enabled ? snapshots.filter((item, index) => index >= 2 && (index >= policy.maxSnapshots || Date.parse(item.completedAt || item.createdAt) < cutoff)) : [];
    return { policy, retainedMinimum: 2, total: snapshots.length, removable: removable.map(item => ({ id: item.id, completedAt: item.completedAt, label: item.label })) };
  }

  function configureRetention(input = {}) {
    if (!settings) throw new Error('Retentie-instellingen zijn niet beschikbaar.');
    if (input.enabled !== undefined) settings.set('backup.replicationRetentionEnabled', input.enabled === true);
    if (input.maxSnapshots !== undefined) settings.set('backup.replicationRetention', Math.max(2, Math.min(365, Number(input.maxSnapshots) || 14)));
    if (input.maxAgeDays !== undefined) settings.set('backup.replicationMaxAgeDays', Math.max(7, Math.min(3_650, Number(input.maxAgeDays) || 180)));
    return retentionPreview();
  }

  function enforceRetention() {
    const preview = retentionPreview();
    for (const item of preview.removable) {
      if (!SNAPSHOT_ID.test(item.id)) continue;
      const target = path.resolve(root, item.id);
      if (!isInside(target, root) || target === root) throw new Error('Onveilig retentiedoel geweigerd.');
      fs.rmSync(target, { recursive: true, force: false });
      logger.audit?.('backup-replication-retention-removed', { id: item.id, policy: preview.policy });
    }
    return { ...preview, removed: preview.removable.length };
  }

  async function replicate({ includeGameBackups = false, label = '' } = {}) {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const target = assertSafeTarget({ requireWritable: true });
      const id = snapshotId();
      const temporary = path.join(target, `.incoming-${id}`);
      const destination = path.join(target, id);
      if (fs.existsSync(temporary) || fs.existsSync(destination)) throw new Error('Replicatiesnapshot bestaat al.');
      const sources = sourceDefinitions(Boolean(includeGameBackups)).filter(source => fs.existsSync(source.root));
      if (!sources.length) throw new Error('Geen back-upbronnen beschikbaar.');
      fs.mkdirSync(temporary, { recursive: false, mode: 0o750 });
      let completed = false;
      try {
        const discovered = [];
        for (const source of sources) discovered.push(...await listFiles(source.root, source.id));
        const totalBytes = discovered.reduce((total, file) => total + file.size, 0);
        const stat = typeof fs.statfsSync === 'function' ? fs.statfsSync(target) : null;
        const availableBytes = stat ? Number(stat.bavail) * Number(stat.bsize) : null;
        if (availableBytes != null && totalBytes > Math.max(0, availableBytes - 64 * 1024 * 1024)) throw new Error('Onvoldoende vrije ruimte op het replicatiedoel.');
        const manifest = {
          schema: 1,
          id,
          label: safeLabel(label),
          createdAt: new Date().toISOString(),
          completedAt: null,
          sourceIds: sources.map(source => source.id),
          totalBytes,
          files: [],
        };
        let copiedBytes = 0;
        let copiedFiles = 0;
        for (const file of discovered) {
          const relative = file.relative.split('/');
          const output = path.join(temporary, 'data', file.sourceId, ...relative);
          if (!isInside(path.resolve(output), path.resolve(temporary))) throw new Error('Ongeldig relatief bronpad.');
          fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o750 });
          const before = await fs.promises.stat(file.fullPath);
          const sourceSha256 = await hashFile(file.fullPath);
          const afterHash = await fs.promises.stat(file.fullPath);
          if (before.size !== afterHash.size || before.mtimeMs !== afterHash.mtimeMs) throw new Error(`Bronbestand wijzigde tijdens replicatie: ${file.sourceId}/${file.relative}`);
          await fs.promises.copyFile(file.fullPath, output, fs.constants.COPYFILE_FICLONE);
          const destinationSha256 = await hashFile(output);
          if (sourceSha256 !== destinationSha256) throw new Error(`Hashcontrole mislukt voor ${file.sourceId}/${file.relative}`);
          const afterCopy = await fs.promises.stat(file.fullPath);
          if (before.size !== afterCopy.size || before.mtimeMs !== afterCopy.mtimeMs) throw new Error(`Source file changed while it was being copied: ${file.sourceId}/${file.relative}`);
          manifest.files.push({ sourceId: file.sourceId, path: file.relative, size: file.size, mtimeMs: file.mtimeMs, sha256: sourceSha256 });
          copiedBytes += file.size;
          copiedFiles += 1;
          lastProgress = { id, phase: 'copy', copiedFiles, totalFiles: discovered.length, copiedBytes, totalBytes };
          broadcast('backup-replication:progress', lastProgress);
        }
        manifest.completedAt = new Date().toISOString();
        fs.writeFileSync(path.join(temporary, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o640, flag: 'wx' });
        fs.renameSync(temporary, destination);
        completed = true;
        lastProgress = { id, phase: 'complete', copiedFiles, totalFiles: discovered.length, copiedBytes, totalBytes };
        logger.audit?.('backup-replication-completed', { id, files: copiedFiles, bytes: copiedBytes, sourceIds: manifest.sourceIds });
        broadcast('backup-replication:complete', lastProgress);
        const retention = enforceRetention();
        return { ...lastProgress, label: manifest.label, target: destination, retention };
      } finally {
        if (!completed && fs.existsSync(temporary)) {
          fs.rmSync(temporary, { recursive: true, force: true });
        }
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  async function verify({ id } = {}) {
    assertSafeTarget();
    const manifest = readManifest(String(id || ''));
    const base = path.join(root, manifest.id, 'data');
    let verifiedBytes = 0;
    for (let index = 0; index < manifest.files.length; index += 1) {
      const file = manifest.files[index];
      if (!/^[a-z0-9-]+$/.test(file.sourceId) || typeof file.path !== 'string' || !file.path || file.path.includes('\\')) throw new Error('Ongeldig bestandspad in manifest.');
      const candidate = path.resolve(base, file.sourceId, ...file.path.split('/'));
      if (!isInside(candidate, path.resolve(base))) throw new Error('Manifestpad verlaat de snapshot.');
      const stat = await fs.promises.lstat(candidate);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== Number(file.size)) throw new Error(`Bestandsgrootte of type wijkt af: ${file.sourceId}/${file.path}`);
      const sha256 = await hashFile(candidate);
      if (sha256 !== file.sha256) throw new Error(`Hash wijkt af: ${file.sourceId}/${file.path}`);
      verifiedBytes += stat.size;
      lastProgress = { id: manifest.id, phase: 'verify', verifiedFiles: index + 1, totalFiles: manifest.files.length, verifiedBytes, totalBytes: manifest.totalBytes };
      broadcast('backup-replication:progress', lastProgress);
    }
    const verifiedAt = new Date().toISOString();
    const updated = { ...manifest, verifiedAt };
    fs.writeFileSync(path.join(root, manifest.id, 'manifest.json'), `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o640 });
    logger.audit?.('backup-replication-verified', { id: manifest.id, files: manifest.files.length, bytes: verifiedBytes });
    return { ok: true, id: manifest.id, verifiedAt, files: manifest.files.length, bytes: verifiedBytes };
  }

  async function restoreDrill({ id } = {}) {
    assertSafeTarget();
    const manifest = readManifest(String(id || ''));
    const drillStartedAt = Date.now();
    const base = path.resolve(root, manifest.id, 'data');
    const drillRoot = path.resolve(paths.tmp, 'restore-drills', `${manifest.id}-${crypto.randomBytes(4).toString('hex')}`);
    const allowedTemp = path.resolve(paths.tmp, 'restore-drills');
    if (!isInside(drillRoot, allowedTemp) || drillRoot === allowedTemp) throw new Error('Onveilig restore-drillpad geweigerd.');
    fs.mkdirSync(drillRoot, { recursive: true, mode: 0o700 });
    let restoredBytes = 0;
    try {
      for (let index = 0; index < manifest.files.length; index += 1) {
        const file = manifest.files[index];
        if (!/^[a-z0-9-]+$/.test(file.sourceId) || typeof file.path !== 'string' || !file.path || file.path.includes('\\')) throw new Error('Ongeldig bestandspad in manifest.');
        const source = path.resolve(base, file.sourceId, ...file.path.split('/'));
        if (!isInside(source, base)) throw new Error('Manifestpad verlaat de snapshot.');
        const probe = path.join(drillRoot, `probe-${index}.bin`);
        await fs.promises.copyFile(source, probe, fs.constants.COPYFILE_FICLONE);
        const stat = await fs.promises.lstat(probe);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== Number(file.size)) throw new Error(`Restore-drillgrootte wijkt af: ${file.sourceId}/${file.path}`);
        const sha256 = await hashFile(probe);
        if (sha256 !== file.sha256) throw new Error(`Restore-drillhash wijkt af: ${file.sourceId}/${file.path}`);
        restoredBytes += stat.size;
        await fs.promises.rm(probe, { force: true });
        lastProgress = { id: manifest.id, phase: 'restore-drill', verifiedFiles: index + 1, totalFiles: manifest.files.length, verifiedBytes: restoredBytes, totalBytes: manifest.totalBytes };
        broadcast('backup-replication:progress', lastProgress);
      }
      const completedAt = new Date().toISOString();
      const lastRestoreDrillDurationMs = Math.max(0, Date.now() - drillStartedAt);
      fs.writeFileSync(path.join(root, manifest.id, 'manifest.json'), `${JSON.stringify({
        ...manifest,
        lastRestoreDrillAt: completedAt,
        lastRestoreDrillDurationMs,
      }, null, 2)}\n`, { mode: 0o640 });
      logger.audit?.('backup-replication-restore-drill', { id: manifest.id, files: manifest.files.length, bytes: restoredBytes, ps5Modified: false });
      return { ok: true, id: manifest.id, completedAt, durationMs: lastRestoreDrillDurationMs, files: manifest.files.length, bytes: restoredBytes, temporaryTargetRemoved: true, ps5Modified: false };
    } finally {
      if (fs.existsSync(drillRoot) && isInside(drillRoot, allowedTemp)) fs.rmSync(drillRoot, { recursive: true, force: true });
    }
  }

  return { status, list, replicate, verify, restoreDrill, retentionPreview, configureRetention };
}

module.exports = { createBackupReplicationService, SNAPSHOT_ID };
