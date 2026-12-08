'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createV3Repositories } = require('./v3-repositories');
const { validatePs5FpkgCandidate } = require('./ps5-fih-validator');

const HASH = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const CONTENT_ID = /^[A-Z]{2}\d{4}-[A-Z]{4}\d{5}_\d{2}-[A-Z0-9]{16}$/;
const STREAMING_PATCH = 'chimera-stream-large-package-assembly-u2c24-v2';
const STREAMING_PATCH_SHA256 = '65e04ca3462ef4e619d296d3656c3658a6083283102a38bfb69d095f369db135';

function manifestFailure(message, details) {
  return Object.assign(new Error(message), { code: 'PS5_PACKAGE_MANIFEST', details });
}
function hashFileSync(filename) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filename, 'r'); const buffer = Buffer.alloc(1024 * 1024);
  try { for (let read; (read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function containedArtifact(filename, outputRoot) {
  const requested = path.resolve(String(filename || ''));
  const root = fs.realpathSync(path.resolve(outputRoot));
  const resolved = fs.realpathSync(requested);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative) || fs.lstatSync(requested).isSymbolicLink()) throw manifestFailure('PS5 fPKG-artifact valt buiten de beheerde vault of gebruikt een symbolische link.');
  return resolved;
}

function validatePs5NativePackageManifest(manifest, { outputRoot, verifyArtifacts = false } = {}) {
  const externalTitleId = String(manifest?.title?.titleId || '').toUpperCase();
  const commonValid = TITLE_ID.test(externalTitleId)
    && manifest?.title?.platform === 'ps5'
    && manifest?.packageFormat?.container === 'FIH'
    && manifest.packageFormat.debug === true
    && manifest.packageFormat.retail === false
    && Array.isArray(manifest?.components) && manifest.components.length > 0;
  if (!commonValid) throw manifestFailure('PS5 native packagemanifest mist geldige titel- of FIH-evidence.');

  const legacy = manifest.schemaVersion === 1 && manifest.kind === 'chimera.ps5-native-package.v1';
  const v2 = manifest.schemaVersion === 2 && manifest.kind === 'chimera.ps5-fpkg-package.v2';
  if (!legacy && !v2) throw manifestFailure('Onbekende PS5 native packagemanifestversie.');
  if (v2) {
    const format = manifest.packageFormat;
    const builder = manifest.builder;
    const source = manifest.source;
    const evidence = manifest.evidence;
    if (format.family !== 'ps5-fpkg' || format.extension !== '.pkg' || format.magic !== '7f464948' || format.licenseFree !== true
      || builder?.product !== 'LibProsperoPkg' || !/^\d+\.\d+\.\d+$/.test(String(builder.version || '')) || !REVISION.test(String(builder.revision || ''))
      || !['ProsperoBackupConverter', 'ProsperoPackageBuilder'].includes(builder.api) || builder.bridgeAbi !== 'chimera-prospero-bridge-v4'
      || !((builder.patched === false && builder.patch == null && builder.patchSha256 == null)
        || (builder.patched === true && builder.patch === STREAMING_PATCH && builder.patchSha256 === STREAMING_PATCH_SHA256))
      || source?.kind !== 'verified-prepared-application-backup' || source.treeDigestAlgorithm !== 'sha256-tree-v1' || !HASH.test(String(source.treeSha256 || ''))
      || !Number.isSafeInteger(source.fileCount) || source.fileCount < 1 || !Number.isSafeInteger(source.size) || source.size < 1
      || evidence?.consoleInstall?.status !== 'unproven' || evidence?.consoleLaunch?.status !== 'unproven'
      || manifest.launchVerified !== false || manifest.productionRestorable !== false) {
      throw manifestFailure('PS5 fPKG manifest v2 mist clean-builder-, source- of onbewezen consoleprovenance.');
    }
  }

  for (const component of manifest.components) {
    if (!['base', 'dlc'].includes(component?.type) || (v2 ? component.titleId !== externalTitleId : component.titleId && component.titleId !== externalTitleId) || !CONTENT_ID.test(String(component?.contentId || ''))
      || !Number.isSafeInteger(component?.size) || component.size < 1 || !HASH.test(String(component?.sha256 || '')) || typeof component.absolutePath !== 'string') {
      throw manifestFailure('PS5 packagemanifest bevat een ongeldige component.', { componentId: component?.id || null });
    }
    if (v2 && (component.adapterHint !== 'ps5-fpkg-finalized-fih' || component.structuralValidation?.status !== 'accepted' || component.structuralValidation?.upstream?.accepted !== true
      || component.source?.treeDigestAlgorithm !== 'sha256-tree-v1' || !HASH.test(String(component.source?.treeSha256 || '')))) {
      throw manifestFailure('PS5 fPKG component mist structurele upstream- of bronprovenance.', { componentId: component.id });
    }
    if (verifyArtifacts) {
      if (!outputRoot) throw new TypeError('Een outputRoot is vereist voor artifactverificatie.');
      const artifactPath = containedArtifact(component.absolutePath, outputRoot);
      const stat = fs.statSync(artifactPath);
      const candidate = validatePs5FpkgCandidate(artifactPath, { expectedContentId: component.contentId, upstreamValidation: component.structuralValidation?.upstream });
      if (!candidate.accepted || stat.size !== component.size || hashFileSync(artifactPath) !== component.sha256) throw Object.assign(new Error('PS5 fPKG-artifact wijzigde vóór registratie.'), { code: 'PS5_FPKG_ARTIFACT_HASH_DRIFT', details: { componentId: component.id } });
    }
  }
  return manifest;
}

function registerPs5NativePackageManifest({ db, outputRoot, manifest, source = 'chimera-libprosperopkg-bridge', variantKey = 'chimera-ps5-debug-pkg', label } = {}) {
  validatePs5NativePackageManifest(manifest, { outputRoot, verifyArtifacts: manifest?.schemaVersion === 2 || ['chimera-a8-distinct-control-v1', 'chimera-a9-canonical-control-v2'].includes(manifest?.controlProfile) });
  const externalTitleId = String(manifest.title.titleId).toUpperCase();
  if (typeof db?.runInTransaction !== 'function') throw new TypeError('Een transactionele database-adapter is vereist.');
  return db.runInTransaction(() => {
    db.upsertGame({ title: manifest.title.name || externalTitleId, game_id: externalTitleId, content_id: manifest.components[0]?.contentId || '', size: manifest.components.reduce((sum, item) => sum + Number(item.size || 0), 0), ftp_path: '', last_scanned: new Date().toISOString() });
    db.runMutatingSqlWithParams(`
      UPDATE titles
         SET platform='ps5', metadata_source=@source, updated_at=datetime('now')
       WHERE platform='unknown' AND title_id=@titleId
         AND NOT EXISTS (SELECT 1 FROM titles WHERE platform='ps5' AND title_id=@titleId)
    `, { titleId: externalTitleId, source });
    const title = db.runQuery(`SELECT id FROM titles WHERE platform='ps5' AND title_id='${externalTitleId.replace(/'/g, "''")}' LIMIT 1`)[0];
    if (!title?.id) throw Object.assign(new Error('PS5-titel kon niet worden geregistreerd.'), { code: 'PS5_PACKAGE_TITLE_REGISTRATION' });
    const repositories = createV3Repositories(db); const setKey = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const packageSet = repositories.packageSets.savePackageSet({
      titleId: title.id, setKey, label: label || `${externalTitleId} registered native debug fPKG`, variantKey, platform: 'ps5', source, observedAt: manifest.createdAt, confidence: 'high', manifest,
      components: manifest.components.map(component => ({ ...component, componentId: component.id, metadata: { platform: 'ps5', titleId: { value: externalTitleId }, contentId: { value: component.contentId }, version: { value: component.version }, absolutePath: component.absolutePath, container: { value: 'FIH' } } })), dependencies: manifest.dependencies, _withinTransaction: true,
    });
    const deviceKey = 'chimera:managed-ps5-packages';
    let device = db.runQuery(`SELECT id FROM storage_devices WHERE scope='server' AND stable_fingerprint='${deviceKey}' LIMIT 1`)[0];
    if (!device) { db.runMutatingSqlWithParams("INSERT INTO storage_devices (scope,stable_fingerprint,display_name,device_type,availability_state,last_seen_at) VALUES ('server',@key,'Chimera PS5 Native Package Vault','server','available',@seenAt)", { key: deviceKey, seenAt: Date.now() }); device = db.runQuery('SELECT last_insert_rowid() AS id')[0]; }
    const volumeKey = `path:${outputRoot}`;
    let volume = db.runQuery(`SELECT id FROM storage_volumes WHERE device_id=${Number(device.id)} AND stable_volume_key='${volumeKey.replace(/'/g, "''")}' LIMIT 1`)[0];
    if (!volume) { db.runMutatingSqlWithParams("INSERT INTO storage_volumes (device_id,stable_volume_key,mount_path,can_copy,can_play,can_install,can_mount,availability_state) VALUES (@deviceId,@volumeKey,@mountPath,1,0,0,1,'available')", { deviceId: Number(device.id), volumeKey, mountPath: outputRoot }); volume = db.runQuery('SELECT last_insert_rowid() AS id')[0]; }
    repositories.localCopies.upsertLocalCopy({ titleId: title.id, volumeId: volume.id, relativePath: path.relative(outputRoot, path.dirname(manifest.components[0].absolutePath)), copyType: 'package-set', baseVersion: manifest.components[0].version || '', versionSource: manifest.builder?.bridgeAbi || 'legacy-ps5-package-import', sizeBytes: manifest.components.reduce((sum, item) => sum + Number(item.size || 0), 0), generation: manifest.createdAt, availabilityState: 'available', evidenceConfidence: 'high', evidenceJson: { packageSetId: packageSet.id, manifestKind: manifest.kind, packageContainer: 'FIH', debugPackage: true, installed: false, launchVerified: false, productionRestorable: false } });
    return { packageSetId: packageSet.id, titleId: title.id, volumeId: volume.id };
  });
}

module.exports = { registerPs5NativePackageManifest, validatePs5NativePackageManifest };
