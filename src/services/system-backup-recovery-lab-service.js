'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const OFFICIAL_RESTORE_SOURCE = 'https://www.playstation.com/en-us/support/hardware/back-up-ps5-data-USB/';
const EXPERIMENTAL_CAPABILITIES = Object.freeze(['read-header', 'compare-sha256']);

function recoveryError(code, message, details = {}) { return Object.assign(new Error(message), { code, ...details }); }
function cleanText(value, label, max = 200) { const result = String(value ?? '').trim(); if (result.length > max || /[\u0000-\u001f]/.test(result)) throw recoveryError('RECOVERY_LAB_INPUT', `${label} is invalid.`); return result; }
function rows(db, sql, params = {}) { const statement = db.prepare(sql); try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; } finally { statement.free(); } }
function within(root, candidate) { const relative = path.relative(path.resolve(root), path.resolve(candidate)); return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)); }
function parseVersion(value) { const text = String(value || '').trim(); if (!/^\d+(?:\.\d+)*$/.test(text)) return null; return text.split('.').map(Number); }
function compareVersions(left, right) { const a = parseVersion(left); const b = parseVersion(right); if (!a || !b) return null; for (let index = 0; index < Math.max(a.length, b.length); index += 1) { const delta = (a[index] || 0) - (b[index] || 0); if (delta) return Math.sign(delta); } return 0; }

function createSqliteSystemBackupRepository({ db, now = Date.now, idFactory = crypto.randomUUID } = {}) {
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrate = row => row ? {
    id: row.id, sourcePath: row.source_path, sourcePathSha256: row.source_path_sha256, displayName: row.display_name, sizeBytes: row.size_bytes,
    sha256: row.sha256, format: row.format, integrityStatus: row.integrity_status, duplicateOf: row.duplicate_of || null, readOnlyVerified: true,
    modifiedAt: row.modified_at, registeredAt: row.registered_at, metadata: JSON.parse(row.metadata_json), officialChecklist: JSON.parse(row.checklist_json), claims: JSON.parse(row.claims_json), immutable: true,
  } : null;
  return Object.freeze({
    findFirstByHash(sha256) { return hydrate(rows(db, 'SELECT * FROM ps5_system_backup_artifacts WHERE sha256 = @hash ORDER BY registered_at, id LIMIT 1', { '@hash': sha256 })[0]); },
    save(record) {
      const id = `ps5-backup-${cleanText(idFactory(), 'artifact id', 80)}`;
      db.run(`INSERT INTO ps5_system_backup_artifacts (id, source_path, source_path_sha256, display_name, size_bytes, sha256, format, integrity_status, duplicate_of, read_only_verified, modified_at, registered_at, metadata_json, checklist_json, claims_json)
        VALUES (@id,@path,@pathHash,@name,@size,@hash,@format,@integrity,@duplicate,1,@modified,@registered,@metadata,@checklist,@claims)`, {
        '@id': id, '@path': record.sourcePath, '@pathHash': record.sourcePathSha256, '@name': record.displayName, '@size': record.sizeBytes, '@hash': record.sha256,
        '@format': record.format, '@integrity': record.integrityStatus, '@duplicate': record.duplicateOf, '@modified': record.modifiedAt, '@registered': Number(now()),
        '@metadata': JSON.stringify(record.metadata), '@checklist': JSON.stringify(record.officialChecklist), '@claims': JSON.stringify(record.claims),
      });
      return hydrate(rows(db, 'SELECT * FROM ps5_system_backup_artifacts WHERE id = @id', { '@id': id })[0]);
    },
    list() { return rows(db, 'SELECT * FROM ps5_system_backup_artifacts ORDER BY registered_at, id').map(hydrate); },
  });
}

function classifyArtifact(filePath, sizeBytes) {
  if (sizeBytes < 16) return { format: 'opaque-ps5-backup-candidate', integrityStatus: 'corrupt', reason: 'Artifact is empty or too small to be a recoverable container.' };
  if (!/\.(?:bar|backup|dat|bin)$/i.test(path.extname(filePath))) return { format: 'unsupported', integrityStatus: 'unsupported', reason: 'File extension is not registered as an opaque PS5 backup candidate.' };
  return { format: 'opaque-ps5-backup-candidate', integrityStatus: 'candidate', reason: 'Hashable opaque candidate; contents are not inferred or executed.' };
}

function officialRestoreChecklist({ artifact, metadata = {} }) {
  const versionOrder = compareVersions(metadata.targetSystemSoftwareVersion, metadata.backupSystemSoftwareVersion);
  const accountRequired = metadata.accountBound !== false;
  const checks = [
    { id: 'artifact-readable', required: true, state: artifact.readOnlyVerified ? 'met' : 'blocked', detail: 'Original artifact was opened read-only and remained unchanged.' },
    { id: 'checksum-recorded', required: true, state: /^[a-f0-9]{64}$/.test(artifact.sha256) ? 'met' : 'blocked', detail: 'A full-file SHA-256 and byte size are recorded.' },
    { id: 'supported-candidate', required: true, state: artifact.integrityStatus === 'candidate' ? 'met' : 'blocked', detail: artifact.classificationReason },
    { id: 'usb-filesystem', required: true, state: /^(?:fat32|exfat)$/i.test(String(metadata.usbFilesystem || '')) ? 'met' : metadata.usbFilesystem ? 'blocked' : 'unknown', detail: 'Sony documents FAT32 or exFAT USB media for console backup and restore.' },
    { id: 'system-software', required: true, state: versionOrder == null ? 'unknown' : versionOrder >= 0 ? 'met' : 'blocked', detail: 'Target PS5 system software must be the same version or newer than the backup source.' },
    { id: 'account-binding', required: true, state: !accountRequired || metadata.targetAccountConfirmed === true ? 'met' : metadata.targetAccountConfirmed === false ? 'blocked' : 'unknown', detail: 'Account-linked data may require the same PlayStation account; same-console restrictions can also apply.' },
    { id: 'destructive-restore-warning', required: true, state: metadata.destructiveRestoreAcknowledged === true ? 'met' : 'unknown', detail: 'Official restore erases the data currently stored on the target PS5.' },
  ];
  const required = checks.filter(check => check.required);
  const status = required.some(check => check.state === 'blocked') ? 'blocked' : required.every(check => check.state === 'met') ? 'ready' : 'incomplete';
  return { status, source: OFFICIAL_RESTORE_SOURCE, officialRoute: 'Settings > System > System Software > Back Up and Restore > Restore Your PS5', checks };
}

async function hashReadOnly(filePath) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw recoveryError('RECOVERY_LAB_UNSUPPORTED', 'Only a regular backup artifact can be registered.');
    const digest = crypto.createHash('sha256'); const buffer = Buffer.allocUnsafe(1024 * 1024); let position = 0;
    while (position < before.size) { const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - position), position); if (!bytesRead) break; digest.update(buffer.subarray(0, bytesRead)); position += bytesRead; }
    const after = await handle.stat();
    if (position !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw recoveryError('RECOVERY_LAB_CHANGED', 'Backup artifact changed during read-only hashing.');
    return { sha256: digest.digest('hex'), sizeBytes: before.size, modifiedAt: Math.trunc(before.mtimeMs), readOnlyVerified: true };
  } finally { await handle.close(); }
}

function createSystemBackupInventoryService({ repository, allowedRoots = [] } = {}) {
  if (!repository?.save || !repository?.findFirstByHash) throw new TypeError('A system backup repository is required.');
  const roots = allowedRoots.map(root => path.resolve(root)); if (!roots.length) throw new TypeError('At least one managed backup root is required.');
  return Object.freeze({
    async register({ filePath, metadata = {} } = {}) {
      const selected = path.resolve(cleanText(filePath, 'backup path', 2048));
      const selectedRoots = roots.filter(root => within(root, selected));
      if (!selectedRoots.length) throw recoveryError('RECOVERY_LAB_PATH', 'Backup path is outside managed roots.');
      const link = await fs.promises.lstat(selected); if (link.isSymbolicLink()) throw recoveryError('RECOVERY_LAB_PATH', 'Symbolic-link backup artifacts are not accepted.');
      // Windows can expand a configured short path or directory junction here.
      // Compare canonical paths on both sides, retaining the selected-root boundary.
      const realRoots = await Promise.all(selectedRoots.map(root => fs.promises.realpath(root)));
      const realPath = await fs.promises.realpath(selected); if (!realRoots.some(root => within(root, realPath))) throw recoveryError('RECOVERY_LAB_PATH', 'Resolved backup path escaped managed roots.');
      const evidence = await hashReadOnly(realPath); const classification = classifyArtifact(realPath, evidence.sizeBytes); const duplicate = repository.findFirstByHash(evidence.sha256);
      const sanitizedMetadata = {
        label: cleanText(metadata.label, 'backup label'), backupSystemSoftwareVersion: cleanText(metadata.backupSystemSoftwareVersion, 'backup system software', 40),
        targetSystemSoftwareVersion: cleanText(metadata.targetSystemSoftwareVersion, 'target system software', 40), usbFilesystem: cleanText(metadata.usbFilesystem, 'USB filesystem', 20),
        accountBound: metadata.accountBound !== false, targetAccountConfirmed: metadata.targetAccountConfirmed === true ? true : metadata.targetAccountConfirmed === false ? false : null,
        destructiveRestoreAcknowledged: metadata.destructiveRestoreAcknowledged === true,
      };
      const artifact = { ...evidence, integrityStatus: classification.integrityStatus, classificationReason: classification.reason };
      const officialChecklist = officialRestoreChecklist({ artifact, metadata: sanitizedMetadata });
      const claims = { trophyContents: 'excluded-by-official-guidance', directTrophyRecovery: false, saveContents: 'not-inferred-from-container', directSaveRecovery: false, contentInspectionPerformed: false };
      return repository.save({ sourcePath: realPath, sourcePathSha256: crypto.createHash('sha256').update(realPath).digest('hex'), displayName: path.basename(realPath), ...evidence,
        format: classification.format, integrityStatus: classification.integrityStatus, duplicateOf: duplicate?.id || null, metadata: sanitizedMetadata, officialChecklist, claims });
    },
    list: () => repository.list(),
  });
}

function createExperimentalBarAdapter() {
  const status = Object.freeze({ id: 'experimental-bar-lab', version: 'wip-unbound', state: 'wip', available: false, capabilities: EXPERIMENTAL_CAPABILITIES, limitations: ['no-extract', 'no-restore', 'no-content-claims', 'no-trophy-recovery'] });
  return Object.freeze({ status: () => status, assess: artifact => ({ candidate: artifact?.integrityStatus === 'candidate', capabilities: status.capabilities, limitations: status.limitations }), extract: async () => { throw recoveryError('RECOVERY_LAB_WIP', 'Experimental BAR extraction is unavailable.'); }, restore: async () => { throw recoveryError('RECOVERY_LAB_WIP', 'Experimental BAR restore is unavailable.'); } });
}

module.exports = { OFFICIAL_RESTORE_SOURCE, EXPERIMENTAL_CAPABILITIES, classifyArtifact, createExperimentalBarAdapter, createSqliteSystemBackupRepository, createSystemBackupInventoryService, officialRestoreChecklist };
