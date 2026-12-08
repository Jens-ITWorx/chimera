'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUTOLOADER_DIR = '/data/ps5_autoloader';
const AUTOLOADER_FILE = `${AUTOLOADER_DIR}/autoload.txt`;
const MANAGER_FILE = `${AUTOLOADER_DIR}/pldmgr.elf`;
const ETAHEN_FILE = `${AUTOLOADER_DIR}/etaHEN-2.6B.elf`;
const PINNED_MANAGER = Object.freeze({
  source: 'PS5 Payload Manager',
  version: 'v0.5.1',
  asset: 'pldmgr_v0.5.1.elf',
  confirmation: 'PERSIST PS5 PAYLOAD MANAGER 0.5.1',
  startConfirmation: 'START VERIFIED PS5 PAYLOAD MANAGER 0.5.1',
  rollbackConfirmation: 'HERSTEL ORIGINELE BOOTKETEN',
});
const PINNED_ETAHEN = Object.freeze({
  source: 'user-supplied/extracted-direct-payload',
  version: '2.6B',
  asset: 'etaHEN-2.6B-direct.elf',
  remoteAsset: 'etaHEN-2.6B.elf',
  sha256: '0287a1612c554d1442ea1d4715ff0abc8b41288fe134501b30fe9aeb3d895d9a',
  size: 17_691_776,
  confirmation: 'PERSIST DIRECT ETAHEN 2.6B',
  startConfirmation: 'START DIRECT ETAHEN 2.6B',
  rollbackConfirmation: 'HERSTEL VOOR ETAHEN 2.6B',
});

function fail(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function sha256Buffer(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function sha256File(filename) { return sha256Buffer(fs.readFileSync(filename)); }
function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
function safeRemoteName(value) {
  const name = path.posix.basename(String(value || ''));
  if (!name || name !== value || /[\0\r\n]/.test(name)) throw fail('Ongeldige remote bestandsnaam.', 'PLDMGR_AUTOLOAD_PATH');
  return name;
}
function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o750 });
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, filename);
}

function createPayloadManagerAutoloadRepairService({
  ftp,
  catalogProvider,
  payloadRoot,
  recoveryRoot,
  temporaryRoot,
  managerProbe = null,
  managerStarter = null,
  etaHenStarter = null,
  etaHenSpec = PINNED_ETAHEN,
  now = () => Date.now(),
  nonce = () => Math.random().toString(36).slice(2, 8),
} = {}) {
  const allowedPayloadRoot = path.resolve(String(payloadRoot || ''));
  const snapshotsRoot = path.resolve(String(recoveryRoot || ''));
  const tempRoot = path.resolve(String(temporaryRoot || ''));
  const etaHenRemoteAsset = safeRemoteName(etaHenSpec.remoteAsset || etaHenSpec.asset);
  const etaHenFile = `${AUTOLOADER_DIR}/${etaHenRemoteAsset}`;
  fs.mkdirSync(snapshotsRoot, { recursive: true, mode: 0o750 });
  fs.mkdirSync(tempRoot, { recursive: true, mode: 0o750 });

  function requireFtp() {
    if (!ftp?.isConnected?.() && !ftp?.hasCredentials?.()) throw fail('Verbind Chimera eerst met de PS5 via FTP.', 'PLDMGR_AUTOLOAD_FTP');
    for (const method of ['listDir', 'downloadFile', 'uploadFile', 'renameRemote', 'deleteRemote']) {
      if (typeof ftp?.[method] !== 'function') throw fail(`De FTP-adapter mist ${method}.`, 'PLDMGR_AUTOLOAD_FTP');
    }
  }

  function requireRollbackFtp() {
    requireFtp();
    if (typeof ftp?.removeDir !== 'function') throw fail('De FTP-adapter mist removeDir.', 'PLDMGR_AUTOLOAD_FTP');
  }

  function verifiedArtifact() {
    const files = catalogProvider?.()?.files || [];
    const row = files.find(item => item.source_name === PINNED_MANAGER.source
      && item.trust === 'official'
      && item.asset_name === PINNED_MANAGER.asset
      && item.version === PINNED_MANAGER.version);
    if (!row?.local_path || !row.remote_hash || !row.local_hash) throw fail('Download eerst de officiële checksum-gecontroleerde Payload Manager v0.5.1.', 'PLDMGR_AUTOLOAD_ARTIFACT');
    const localPath = fs.realpathSync(path.resolve(String(row.local_path)));
    if (!isInside(fs.realpathSync(allowedPayloadRoot), localPath)) throw fail('Het Payload Manager-artifact valt buiten de beheerde payloadmap.', 'PLDMGR_AUTOLOAD_ARTIFACT');
    const actualHash = sha256File(localPath);
    const expectedHash = String(row.remote_hash).toLowerCase();
    if (actualHash !== expectedHash || String(row.local_hash).toLowerCase() !== expectedHash) throw fail('Het lokale Payload Manager-artifact wijkt af van de gepubliceerde SHA-256.', 'PLDMGR_AUTOLOAD_ARTIFACT');
    if (row.local_size != null && fs.statSync(localPath).size !== Number(row.local_size)) throw fail('De lokale Payload Manager-grootte is gewijzigd.', 'PLDMGR_AUTOLOAD_ARTIFACT');
    return { localPath, sha256: actualHash, size: fs.statSync(localPath).size, version: PINNED_MANAGER.version, asset: PINNED_MANAGER.asset };
  }

  function verifiedEtaHenArtifact() {
    const filename = path.resolve(allowedPayloadRoot, String(etaHenSpec.asset || ''));
    if (!isInside(allowedPayloadRoot, filename) || !fs.existsSync(filename)) {
      throw fail(`Plaats eerst ${etaHenSpec.asset} in de beheerde payloadmap.`, 'ETAHEN_AUTOLOAD_ARTIFACT');
    }
    const localPath = fs.realpathSync(filename);
    const realRoot = fs.realpathSync(allowedPayloadRoot);
    if (!isInside(realRoot, localPath) || !fs.statSync(localPath).isFile()) throw fail('Het etaHEN-artifact valt buiten de beheerde payloadmap.', 'ETAHEN_AUTOLOAD_ARTIFACT');
    const bytes = fs.readFileSync(localPath);
    const actualHash = sha256Buffer(bytes);
    if (actualHash !== String(etaHenSpec.sha256 || '').toLowerCase() || bytes.length !== Number(etaHenSpec.size)) {
      throw fail('Het lokale etaHEN 2.6B-artifact wijkt af van de vastgelegde SHA-256 of grootte.', 'ETAHEN_AUTOLOAD_ARTIFACT');
    }
    if (bytes.length < 20 || bytes.subarray(0, 7).toString('hex') !== '7f454c46020101' || bytes.readUInt16LE(18) !== 0x3e) {
      throw fail('Het etaHEN-artifact is geen ELF64 little-endian x86-64-bestand.', 'ETAHEN_AUTOLOAD_FORMAT');
    }
    return { localPath, sha256: actualHash, size: bytes.length, version: etaHenSpec.version, asset: etaHenSpec.asset, provenance: etaHenSpec.source };
  }

  async function downloadOptional(remotePath, label, exists) {
    if (!exists) return { exists: false, bytes: null, sha256: null, size: 0 };
    const localPath = path.join(tempRoot, `${label}-${now()}-${nonce()}`);
    try {
      await ftp.downloadFile(remotePath, localPath);
      const bytes = fs.readFileSync(localPath);
      return { exists: true, bytes, sha256: sha256Buffer(bytes), size: bytes.length };
    } finally {
      fs.rmSync(localPath, { force: true });
    }
  }

  function activeAutoloadEntries(content) {
    return String(content || '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  }

  async function listAutoloadDirectory() {
    try {
      return { exists: true, entries: await ftp.listDir(AUTOLOADER_DIR) };
    } catch (error) {
      if (Number(error?.code) === 550 && /file unavailable/i.test(String(error?.message || ''))) return { exists: false, entries: [] };
      throw error;
    }
  }

  async function plan() {
    requireFtp();
    const artifact = verifiedArtifact();
    const directory = await listAutoloadDirectory();
    const remoteEntries = directory.entries;
    const remoteNames = new Set(remoteEntries.filter(item => !item.isDir).map(item => String(item.name || '')));
    const currentManager = await downloadOptional(MANAGER_FILE, 'current-manager', remoteNames.has('pldmgr.elf'));
    const currentAutoload = await downloadOptional(AUTOLOADER_FILE, 'current-autoload', remoteNames.has('autoload.txt'));
    const entries = activeAutoloadEntries(currentAutoload.exists ? currentAutoload.bytes.toString('utf8') : '');
    const unsupportedEntries = entries.filter(entry => !/^pldmgr(?:_v?\d+(?:\.\d+){1,3})?\.elf$/i.test(entry));
    const proposedAutoload = 'pldmgr.elf\n';
    const blocked = unsupportedEntries.length > 0;
    const evidence = {
      artifactSha256: artifact.sha256,
      currentManagerSha256: currentManager.sha256,
      currentAutoloadSha256: currentAutoload.sha256,
      proposedAutoloadSha256: sha256Buffer(Buffer.from(proposedAutoload)),
    };
    return {
      available: !blocked,
      blocked,
      reason: blocked ? 'autoload-has-other-active-entries' : null,
      unsupportedEntries,
      confirmation: PINNED_MANAGER.confirmation,
      target: { manager: MANAGER_FILE, autoload: AUTOLOADER_FILE },
      artifact,
      current: {
        directoryExists: directory.exists,
        managerExists: currentManager.exists,
        managerSha256: currentManager.sha256,
        autoloadExists: currentAutoload.exists,
        autoloadSha256: currentAutoload.sha256,
        entries,
      },
      proposed: { autoload: proposedAutoload, autoloadSha256: evidence.proposedAutoloadSha256, entries: ['pldmgr.elf'] },
      planDigest: sha256Buffer(Buffer.from(JSON.stringify(evidence))),
      recoveryRequired: true,
      rebootRequired: true,
    };
  }

  async function takeSnapshot(planPacket) {
    const stamp = String(now()).padStart(13, '0').slice(-13);
    const suffix = String(nonce()).replace(/[^a-z0-9]/g, '').slice(0, 6).padEnd(6, '0');
    const id = `${stamp}-${suffix}`;
    const directory = path.join(snapshotsRoot, id);
    fs.mkdirSync(directory, { recursive: false, mode: 0o700 });
    try {
      const entries = (await listAutoloadDirectory()).entries;
      const files = [];
      for (const entry of entries.filter(item => !item.isDir && /\.(?:elf|bin|js)$/i.test(item.name || ''))) {
        const name = safeRemoteName(entry.name);
        const localPath = path.join(directory, name);
        await ftp.downloadFile(`${AUTOLOADER_DIR}/${name}`, localPath);
        files.push({ name, size: fs.statSync(localPath).size, sha256: sha256File(localPath) });
      }
      if (planPacket.current.autoloadExists) await ftp.downloadFile(AUTOLOADER_FILE, path.join(directory, 'autoload.txt'));
      const meta = {
        id,
        kind: planPacket.snapshotKind || 'payload-manager-autoload-repair',
        createdAt: Number(stamp),
        files,
        hasAutoload: planPacket.current.autoloadExists,
        before: planPacket.current,
        intendedArtifactSha256: planPacket.artifact?.sha256 || planPacket.current.managerSha256,
      };
      atomicJson(path.join(directory, 'meta.json'), meta);
      return { id, directory, meta };
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async function apply(input = {}) {
    if (input.confirmation !== PINNED_MANAGER.confirmation) throw fail(`Typ exact: ${PINNED_MANAGER.confirmation}`, 'PLDMGR_AUTOLOAD_CONFIRMATION');
    const fresh = await plan();
    if (fresh.blocked) throw fail('De bestaande autoload bevat andere actieve entries en wordt niet automatisch herschreven.', 'PLDMGR_AUTOLOAD_SEQUENCE', fresh);
    if (!input.planDigest || input.planDigest !== fresh.planDigest) throw fail('De autoloadstatus veranderde na de preflight; voer de controle opnieuw uit.', 'PLDMGR_AUTOLOAD_DRIFT', fresh);
    const snapshot = await takeSnapshot(fresh);
    const token = `${now()}-${nonce()}`.replace(/[^a-z0-9-]/gi, '').slice(0, 40);
    const remoteManagerStage = `${AUTOLOADER_DIR}/.chimera-${token}-pldmgr.tmp`;
    const remoteAutoloadStage = `${AUTOLOADER_DIR}/.chimera-${token}-autoload.tmp`;
    const remoteManagerBackup = `${AUTOLOADER_DIR}/.chimera-${token}-pldmgr.backup`;
    const remoteAutoloadBackup = `${AUTOLOADER_DIR}/.chimera-${token}-autoload.backup`;
    const localAutoload = path.join(tempRoot, `autoload-${token}.txt`);
    const verifyManager = path.join(tempRoot, `verify-manager-${token}.elf`);
    const verifyAutoload = path.join(tempRoot, `verify-autoload-${token}.txt`);
    fs.writeFileSync(localAutoload, fresh.proposed.autoload, { encoding: 'utf8', mode: 0o600 });
    let managerBackedUp = false; let autoloadBackedUp = false;
    let managerPublished = false; let autoloadPublished = false;
    const cleanupRemote = async remotePath => { try { await ftp.deleteRemote(remotePath); } catch (_) {} };
    const restoreTarget = async ({ target, backup, backedUp, published }) => {
      if (published) await cleanupRemote(target);
      if (backedUp) await ftp.renameRemote(backup, target);
    };
    try {
      await ftp.uploadFile(fresh.artifact.localPath, remoteManagerStage);
      await ftp.uploadFile(localAutoload, remoteAutoloadStage);
      await ftp.downloadFile(remoteManagerStage, verifyManager);
      await ftp.downloadFile(remoteAutoloadStage, verifyAutoload);
      if (sha256File(verifyManager) !== fresh.artifact.sha256 || sha256File(verifyAutoload) !== fresh.proposed.autoloadSha256) throw fail('De gestagede PS5-bestanden faalden hun SHA-256-controle.', 'PLDMGR_AUTOLOAD_STAGE_VERIFY');
      if (fresh.current.managerExists) { await ftp.renameRemote(MANAGER_FILE, remoteManagerBackup); managerBackedUp = true; }
      await ftp.renameRemote(remoteManagerStage, MANAGER_FILE); managerPublished = true;
      if (fresh.current.autoloadExists) { await ftp.renameRemote(AUTOLOADER_FILE, remoteAutoloadBackup); autoloadBackedUp = true; }
      await ftp.renameRemote(remoteAutoloadStage, AUTOLOADER_FILE); autoloadPublished = true;
      fs.rmSync(verifyManager, { force: true }); fs.rmSync(verifyAutoload, { force: true });
      await ftp.downloadFile(MANAGER_FILE, verifyManager);
      await ftp.downloadFile(AUTOLOADER_FILE, verifyAutoload);
      const managerSha256 = sha256File(verifyManager);
      const autoloadSha256 = sha256File(verifyAutoload);
      if (managerSha256 !== fresh.artifact.sha256 || autoloadSha256 !== fresh.proposed.autoloadSha256) throw fail('De gepubliceerde autoloadbestanden faalden hun post-read.', 'PLDMGR_AUTOLOAD_POST_VERIFY');
      await cleanupRemote(remoteManagerBackup); await cleanupRemote(remoteAutoloadBackup);
      let runtime = null;
      if (typeof managerProbe === 'function') runtime = await managerProbe().catch(error => ({ ok: false, error: String(error.message || error) }));
      return { ok: true, persistent: true, version: PINNED_MANAGER.version, managerSha256, autoloadSha256, snapshotId: snapshot.id, runtime, rebootRequired: true, installedEvidenceCreated: false };
    } catch (error) {
      const rollbackErrors = [];
      try { await restoreTarget({ target: AUTOLOADER_FILE, backup: remoteAutoloadBackup, backedUp: autoloadBackedUp, published: autoloadPublished }); } catch (rollbackError) { rollbackErrors.push(`autoload: ${rollbackError.message}`); }
      try { await restoreTarget({ target: MANAGER_FILE, backup: remoteManagerBackup, backedUp: managerBackedUp, published: managerPublished }); } catch (rollbackError) { rollbackErrors.push(`manager: ${rollbackError.message}`); }
      await cleanupRemote(remoteManagerStage); await cleanupRemote(remoteAutoloadStage);
      error.details = { ...(error.details || {}), snapshotId: snapshot.id, rolledBack: rollbackErrors.length === 0, rollbackErrors };
      throw error;
    } finally {
      for (const filename of [localAutoload, verifyManager, verifyAutoload]) fs.rmSync(filename, { force: true });
    }
  }

  async function etaHenPlan() {
    requireFtp();
    const artifact = verifiedEtaHenArtifact();
    const directory = await listAutoloadDirectory();
    const remoteNames = new Set(directory.entries.filter(item => !item.isDir).map(item => String(item.name || '')));
    const currentPayload = await downloadOptional(etaHenFile, 'current-etahen', remoteNames.has(etaHenRemoteAsset));
    const currentAutoload = await downloadOptional(AUTOLOADER_FILE, 'current-etahen-autoload', remoteNames.has('autoload.txt'));
    const entries = activeAutoloadEntries(currentAutoload.exists ? currentAutoload.bytes.toString('utf8') : '');
    const unexpectedFiles = directory.entries.filter(item => item.isDir || !['autoload.txt', etaHenRemoteAsset].includes(String(item.name || ''))).map(item => String(item.name || ''));
    const unsupportedEntries = entries.filter(entry => entry !== etaHenRemoteAsset);
    const proposedAutoload = `${etaHenRemoteAsset}\n`;
    const blocked = unexpectedFiles.length > 0 || unsupportedEntries.length > 0;
    const evidence = {
      artifactSha256: artifact.sha256,
      currentPayloadSha256: currentPayload.sha256,
      currentAutoloadSha256: currentAutoload.sha256,
      proposedAutoloadSha256: sha256Buffer(Buffer.from(proposedAutoload)),
    };
    return {
      available: !blocked,
      blocked,
      reason: blocked ? 'autoload-has-other-content' : null,
      unexpectedFiles,
      unsupportedEntries,
      confirmation: etaHenSpec.confirmation,
      target: { payload: etaHenFile, autoload: AUTOLOADER_FILE },
      artifact,
      current: {
        directoryExists: directory.exists,
        payloadExists: currentPayload.exists,
        payloadSha256: currentPayload.sha256,
        autoloadExists: currentAutoload.exists,
        autoloadSha256: currentAutoload.sha256,
        entries,
      },
      proposed: { autoload: proposedAutoload, autoloadSha256: evidence.proposedAutoloadSha256, entries: [etaHenRemoteAsset] },
      planDigest: sha256Buffer(Buffer.from(JSON.stringify(evidence))),
      snapshotKind: 'etahen-autoload-persistence',
      recoveryRequired: true,
      rebootRequired: true,
    };
  }

  async function etaHenApply(input = {}) {
    if (input.confirmation !== etaHenSpec.confirmation) throw fail(`Typ exact: ${etaHenSpec.confirmation}`, 'ETAHEN_AUTOLOAD_CONFIRMATION');
    const fresh = await etaHenPlan();
    if (fresh.blocked) throw fail('De bestaande autoloadmap bevat andere inhoud en wordt niet automatisch herschreven.', 'ETAHEN_AUTOLOAD_SEQUENCE', fresh);
    if (!input.planDigest || input.planDigest !== fresh.planDigest) throw fail('De autoloadstatus veranderde na de preflight.', 'ETAHEN_AUTOLOAD_DRIFT', fresh);
    const snapshot = await takeSnapshot(fresh);
    const token = `${now()}-${nonce()}`.replace(/[^a-z0-9-]/gi, '').slice(0, 40);
    const remotePayloadStage = `${AUTOLOADER_DIR}/.chimera-${token}-etahen.tmp`;
    const remoteAutoloadStage = `${AUTOLOADER_DIR}/.chimera-${token}-autoload.tmp`;
    const remotePayloadBackup = `${AUTOLOADER_DIR}/.chimera-${token}-etahen.backup`;
    const remoteAutoloadBackup = `${AUTOLOADER_DIR}/.chimera-${token}-autoload.backup`;
    const localAutoload = path.join(tempRoot, `etahen-autoload-${token}.txt`);
    const verifyPayload = path.join(tempRoot, `verify-etahen-${token}.elf`);
    const verifyAutoload = path.join(tempRoot, `verify-etahen-autoload-${token}.txt`);
    fs.writeFileSync(localAutoload, fresh.proposed.autoload, { encoding: 'utf8', mode: 0o600 });
    let payloadBackedUp = false; let autoloadBackedUp = false;
    let payloadPublished = false; let autoloadPublished = false;
    const cleanupRemote = async remotePath => { try { await ftp.deleteRemote(remotePath); } catch (_) {} };
    const restoreTarget = async ({ target, backup, backedUp, published }) => {
      if (published) await cleanupRemote(target);
      if (backedUp) await ftp.renameRemote(backup, target);
    };
    try {
      await ftp.uploadFile(fresh.artifact.localPath, remotePayloadStage);
      await ftp.uploadFile(localAutoload, remoteAutoloadStage);
      await ftp.downloadFile(remotePayloadStage, verifyPayload);
      await ftp.downloadFile(remoteAutoloadStage, verifyAutoload);
      if (sha256File(verifyPayload) !== fresh.artifact.sha256 || sha256File(verifyAutoload) !== fresh.proposed.autoloadSha256) throw fail('De gestagede etaHEN-bootbestanden faalden hun SHA-256-controle.', 'ETAHEN_AUTOLOAD_STAGE_VERIFY');
      if (fresh.current.payloadExists) { await ftp.renameRemote(etaHenFile, remotePayloadBackup); payloadBackedUp = true; }
      await ftp.renameRemote(remotePayloadStage, etaHenFile); payloadPublished = true;
      if (fresh.current.autoloadExists) { await ftp.renameRemote(AUTOLOADER_FILE, remoteAutoloadBackup); autoloadBackedUp = true; }
      await ftp.renameRemote(remoteAutoloadStage, AUTOLOADER_FILE); autoloadPublished = true;
      fs.rmSync(verifyPayload, { force: true }); fs.rmSync(verifyAutoload, { force: true });
      await ftp.downloadFile(etaHenFile, verifyPayload);
      await ftp.downloadFile(AUTOLOADER_FILE, verifyAutoload);
      const payloadSha256 = sha256File(verifyPayload);
      const autoloadSha256 = sha256File(verifyAutoload);
      if (payloadSha256 !== fresh.artifact.sha256 || autoloadSha256 !== fresh.proposed.autoloadSha256) throw fail('De gepubliceerde etaHEN-bootbestanden faalden hun post-read.', 'ETAHEN_AUTOLOAD_POST_VERIFY');
      await cleanupRemote(remotePayloadBackup); await cleanupRemote(remoteAutoloadBackup);
      return { ok: true, persistent: true, version: etaHenSpec.version, payloadSha256, autoloadSha256, snapshotId: snapshot.id, rebootRequired: true, installedEvidenceCreated: false, provenance: etaHenSpec.source };
    } catch (error) {
      const rollbackErrors = [];
      try { await restoreTarget({ target: AUTOLOADER_FILE, backup: remoteAutoloadBackup, backedUp: autoloadBackedUp, published: autoloadPublished }); } catch (rollbackError) { rollbackErrors.push(`autoload: ${rollbackError.message}`); }
      try { await restoreTarget({ target: etaHenFile, backup: remotePayloadBackup, backedUp: payloadBackedUp, published: payloadPublished }); } catch (rollbackError) { rollbackErrors.push(`etaHEN: ${rollbackError.message}`); }
      await cleanupRemote(remotePayloadStage); await cleanupRemote(remoteAutoloadStage);
      error.details = { ...(error.details || {}), snapshotId: snapshot.id, rolledBack: rollbackErrors.length === 0, rollbackErrors };
      throw error;
    } finally {
      for (const filename of [localAutoload, verifyPayload, verifyAutoload]) fs.rmSync(filename, { force: true });
    }
  }

  async function etaHenDirectStart() {
    if (typeof etaHenStarter !== 'function') throw fail('De vastgepinde etaHEN-loaderadapter is niet beschikbaar.', 'ETAHEN_DIRECT_START_UNAVAILABLE');
    const artifact = verifiedEtaHenArtifact();
    const runtime = await etaHenStarter(artifact);
    return {
      ok: true,
      version: etaHenSpec.version,
      bytes: artifact.size,
      payloadSha256: artifact.sha256,
      provenance: artifact.provenance,
      runtime,
      persistent: false,
      installedEvidenceCreated: false,
    };
  }

  async function managerDirectStart() {
    if (typeof managerStarter !== 'function') throw fail('De vastgepinde Payload Manager-loaderadapter is niet beschikbaar.', 'PLDMGR_DIRECT_START_UNAVAILABLE');
    const artifact = verifiedArtifact();
    const runtime = await managerStarter(artifact);
    return { ok: true, version: artifact.version, bytes: artifact.size, payloadSha256: artifact.sha256, runtime, persistent: false, installedEvidenceCreated: false };
  }

  function etaHenFirstInstallSnapshot() {
    const candidates = fs.readdirSync(snapshotsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{13}-[a-z0-9]{6}$/.test(entry.name))
      .map(entry => { try { const meta = JSON.parse(fs.readFileSync(path.join(snapshotsRoot, entry.name, 'meta.json'), 'utf8')); return meta?.kind === 'etahen-autoload-persistence' && meta.before?.directoryExists === false ? meta : null; } catch (_) { return null; } })
      .filter(Boolean).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    if (!candidates.length) throw fail('Geen etaHEN first-install recoverybewijs gevonden.', 'ETAHEN_AUTOLOAD_ROLLBACK_SNAPSHOT');
    return candidates[0];
  }

  async function etaHenRollbackPlan() {
    requireRollbackFtp();
    const snapshot = etaHenFirstInstallSnapshot();
    const directory = await listAutoloadDirectory();
    if (!directory.exists) return { alreadyRestored: true, snapshotId: snapshot.id, restores: snapshot.before };
    const names = directory.entries.filter(entry => !entry.isDir).map(entry => String(entry.name || '')).sort();
    if (names.length !== 2 || names[0] !== 'autoload.txt' || names[1] !== etaHenRemoteAsset) throw fail('De autoloadmap bevat andere bestanden; etaHEN-herstel is geblokkeerd.', 'ETAHEN_AUTOLOAD_ROLLBACK_CONTENTS', { names });
    const payload = await downloadOptional(etaHenFile, 'rollback-etahen', true);
    const autoload = await downloadOptional(AUTOLOADER_FILE, 'rollback-etahen-autoload', true);
    const expectedAutoloadHash = sha256Buffer(Buffer.from(`${etaHenRemoteAsset}\n`));
    if (payload.sha256 !== etaHenSpec.sha256 || autoload.sha256 !== expectedAutoloadHash) throw fail('De etaHEN-bootbestanden wijzigden sinds publicatie.', 'ETAHEN_AUTOLOAD_ROLLBACK_DRIFT');
    const evidence = { snapshotId: snapshot.id, payloadSha256: payload.sha256, autoloadSha256: autoload.sha256, restoresDirectoryExists: false };
    return { available: true, alreadyRestored: false, snapshotId: snapshot.id, confirmation: etaHenSpec.rollbackConfirmation, current: { directoryExists: true, payloadExists: true, payloadSha256: payload.sha256, autoloadExists: true, autoloadSha256: autoload.sha256, entries: [etaHenRemoteAsset] }, restores: snapshot.before, planDigest: sha256Buffer(Buffer.from(JSON.stringify(evidence))) };
  }

  async function etaHenRollback(input = {}) {
    if (input.confirmation !== etaHenSpec.rollbackConfirmation) throw fail(`Typ exact: ${etaHenSpec.rollbackConfirmation}`, 'ETAHEN_AUTOLOAD_CONFIRMATION');
    const fresh = await etaHenRollbackPlan();
    if (fresh.alreadyRestored) return { ok: true, alreadyRestored: true, directoryExists: false, snapshotId: fresh.snapshotId };
    if (!input.planDigest || input.planDigest !== fresh.planDigest) throw fail('De bootstatus veranderde na de herstelcontrole.', 'ETAHEN_AUTOLOAD_DRIFT', fresh);
    const safety = await takeSnapshot({ ...fresh, snapshotKind: 'etahen-autoload-rollback-safety', artifact: { sha256: etaHenSpec.sha256 } });
    let autoloadDeleted = false; let payloadDeleted = false;
    try {
      await ftp.deleteRemote(AUTOLOADER_FILE); autoloadDeleted = true;
      await ftp.deleteRemote(etaHenFile); payloadDeleted = true;
      const afterDelete = await listAutoloadDirectory();
      if (afterDelete.entries.length) throw fail('De autoloadmap is niet leeg en wordt niet verwijderd.', 'ETAHEN_AUTOLOAD_ROLLBACK_CONTENTS');
      if (afterDelete.exists) await ftp.removeDir(AUTOLOADER_DIR);
      if ((await listAutoloadDirectory()).exists) throw fail('De afwezige bootmap kon niet worden hersteld.', 'ETAHEN_AUTOLOAD_ROLLBACK_POST_VERIFY');
      return { ok: true, directoryExists: false, snapshotId: fresh.snapshotId, safetySnapshotId: safety.id };
    } catch (error) {
      const rollbackErrors = [];
      if (payloadDeleted) try { await ftp.uploadFile(path.join(safety.directory, etaHenRemoteAsset), etaHenFile); } catch (restoreError) { rollbackErrors.push(`etaHEN: ${restoreError.message}`); }
      if (autoloadDeleted) try { await ftp.uploadFile(path.join(safety.directory, 'autoload.txt'), AUTOLOADER_FILE); } catch (restoreError) { rollbackErrors.push(`autoload: ${restoreError.message}`); }
      error.details = { ...(error.details || {}), safetySnapshotId: safety.id, rolledBack: rollbackErrors.length === 0, rollbackErrors };
      throw error;
    }
  }

  function originalFirstInstallSnapshot() {
    const candidates = fs.readdirSync(snapshotsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{13}-[a-z0-9]{6}$/.test(entry.name))
      .map(entry => {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(snapshotsRoot, entry.name, 'meta.json'), 'utf8'));
          return meta?.kind === 'payload-manager-autoload-repair' && meta.before?.directoryExists === false ? meta : null;
        } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    if (!candidates.length) throw fail('Geen first-install recoverybewijs gevonden.', 'PLDMGR_AUTOLOAD_ROLLBACK_SNAPSHOT');
    return candidates[0];
  }

  async function rollbackPlan() {
    requireRollbackFtp();
    const snapshot = originalFirstInstallSnapshot();
    const directory = await listAutoloadDirectory();
    if (!directory.exists) return { alreadyRestored: true, snapshotId: snapshot.id, restores: snapshot.before };
    const names = directory.entries.filter(entry => !entry.isDir).map(entry => String(entry.name || '')).sort();
    if (names.length !== 2 || names[0] !== 'autoload.txt' || names[1] !== 'pldmgr.elf') {
      throw fail('De autoloadmap bevat andere bestanden; automatisch herstel is geblokkeerd.', 'PLDMGR_AUTOLOAD_ROLLBACK_CONTENTS', { names });
    }
    const manager = await downloadOptional(MANAGER_FILE, 'rollback-manager', true);
    const autoload = await downloadOptional(AUTOLOADER_FILE, 'rollback-autoload', true);
    const expectedAutoloadHash = sha256Buffer(Buffer.from('pldmgr.elf\n'));
    if (manager.sha256 !== snapshot.intendedArtifactSha256 || autoload.sha256 !== expectedAutoloadHash) {
      throw fail('De bootbestanden wijzigden sinds Chimera ze plaatste; automatisch herstel is geblokkeerd.', 'PLDMGR_AUTOLOAD_ROLLBACK_DRIFT');
    }
    const evidence = { snapshotId: snapshot.id, managerSha256: manager.sha256, autoloadSha256: autoload.sha256, restoresDirectoryExists: false };
    return {
      available: true,
      alreadyRestored: false,
      snapshotId: snapshot.id,
      confirmation: PINNED_MANAGER.rollbackConfirmation,
      current: { directoryExists: true, managerExists: true, managerSha256: manager.sha256, autoloadExists: true, autoloadSha256: autoload.sha256, entries: ['pldmgr.elf'] },
      restores: snapshot.before,
      planDigest: sha256Buffer(Buffer.from(JSON.stringify(evidence))),
    };
  }

  async function rollback(input = {}) {
    if (input.confirmation !== PINNED_MANAGER.rollbackConfirmation) throw fail(`Typ exact: ${PINNED_MANAGER.rollbackConfirmation}`, 'PLDMGR_AUTOLOAD_CONFIRMATION');
    const fresh = await rollbackPlan();
    if (fresh.alreadyRestored) return { ok: true, alreadyRestored: true, directoryExists: false, snapshotId: fresh.snapshotId };
    if (!input.planDigest || input.planDigest !== fresh.planDigest) throw fail('De bootstatus veranderde na de herstelcontrole.', 'PLDMGR_AUTOLOAD_DRIFT', fresh);
    const safety = await takeSnapshot(fresh);
    let autoloadDeleted = false;
    let managerDeleted = false;
    try {
      await ftp.deleteRemote(AUTOLOADER_FILE); autoloadDeleted = true;
      await ftp.deleteRemote(MANAGER_FILE); managerDeleted = true;
      const afterDelete = await listAutoloadDirectory();
      if (afterDelete.entries.length) throw fail('De autoloadmap is niet leeg en wordt niet verwijderd.', 'PLDMGR_AUTOLOAD_ROLLBACK_CONTENTS');
      if (afterDelete.exists) await ftp.removeDir(AUTOLOADER_DIR);
      const postRead = await listAutoloadDirectory();
      if (postRead.exists) throw fail('De oorspronkelijke afwezige bootmap kon niet worden hersteld.', 'PLDMGR_AUTOLOAD_ROLLBACK_POST_VERIFY');
      return { ok: true, alreadyRestored: false, directoryExists: false, snapshotId: fresh.snapshotId, safetySnapshotId: safety.id };
    } catch (error) {
      const rollbackErrors = [];
      if (managerDeleted) try { await ftp.uploadFile(path.join(safety.directory, 'pldmgr.elf'), MANAGER_FILE); } catch (restoreError) { rollbackErrors.push(`manager: ${restoreError.message}`); }
      if (autoloadDeleted) try { await ftp.uploadFile(path.join(safety.directory, 'autoload.txt'), AUTOLOADER_FILE); } catch (restoreError) { rollbackErrors.push(`autoload: ${restoreError.message}`); }
      error.details = { ...(error.details || {}), safetySnapshotId: safety.id, rolledBack: rollbackErrors.length === 0, rollbackErrors };
      throw error;
    }
  }

  return Object.freeze({ plan, apply, rollbackPlan, rollback, managerDirectStart, etaHenPlan, etaHenApply, etaHenDirectStart, etaHenRollbackPlan, etaHenRollback });
}

module.exports = { AUTOLOADER_DIR, AUTOLOADER_FILE, MANAGER_FILE, ETAHEN_FILE, PINNED_MANAGER, PINNED_ETAHEN, createPayloadManagerAutoloadRepairService };
