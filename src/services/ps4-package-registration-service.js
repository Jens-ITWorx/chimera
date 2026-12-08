'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { createV3Repositories } = require('./v3-repositories');

function registerPs4PackageManifest({ db, outputRoot, manifest }) {
  const externalTitleId = String(manifest?.title?.titleId || '').toUpperCase();
  if (!/^CUSA\d{5}$/.test(externalTitleId) || !Array.isArray(manifest.components) || !manifest.components.length) throw Object.assign(new Error('PS4-packagemanifest mist geldige titel- of componentevidence.'), { code: 'PS4_PACKAGE_MANIFEST' });
  db.upsertGame({ title: manifest.title.name || externalTitleId, game_id: externalTitleId, content_id: manifest.components[0]?.contentId || '', size: manifest.components.reduce((sum, item) => sum + Number(item.size || 0), 0), ftp_path: '', last_scanned: new Date().toISOString() });
  const title = db.runQuery(`SELECT id FROM titles WHERE platform='ps4' AND title_id='${externalTitleId.replace(/'/g, "''")}' LIMIT 1`)[0];
  if (!title?.id) throw Object.assign(new Error('PS4-titel kon niet worden geregistreerd.'), { code: 'PS4_PACKAGE_TITLE_REGISTRATION' });
  const repositories = createV3Repositories(db);
  const setKey = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  const packageSet = repositories.packageSets.savePackageSet({
    titleId: title.id, setKey, label: `${externalTitleId} verified FPKG backup`, variantKey: 'chimera-fpkg', platform: 'ps4', source: 'chimera-ps4-package-builder', observedAt: manifest.createdAt, confidence: 'verified', manifest,
    components: manifest.components.map(component => ({ ...component, componentId: component.id, metadata: { platform: 'ps4', titleId: { value: externalTitleId }, contentId: { value: component.contentId }, version: { value: component.version }, absolutePath: component.absolutePath } })), dependencies: manifest.dependencies,
  });
  const deviceKey = 'chimera:managed-ps4-packages';
  let device = db.runQuery(`SELECT id FROM storage_devices WHERE scope='server' AND stable_fingerprint='${deviceKey}' LIMIT 1`)[0];
  if (!device) { db.runMutatingSqlWithParams("INSERT INTO storage_devices (scope,stable_fingerprint,display_name,device_type,availability_state,last_seen_at) VALUES ('server',@key,'Chimera PS4 Package Vault','server','available',@seenAt)", { key: deviceKey, seenAt: Date.now() }); device = db.runQuery('SELECT last_insert_rowid() AS id')[0]; }
  const volumeKey = `path:${outputRoot}`;
  let volume = db.runQuery(`SELECT id FROM storage_volumes WHERE device_id=${Number(device.id)} AND stable_volume_key='${volumeKey.replace(/'/g, "''")}' LIMIT 1`)[0];
  if (!volume) { db.runMutatingSqlWithParams("INSERT INTO storage_volumes (device_id,stable_volume_key,mount_path,can_copy,can_play,can_install,can_mount,availability_state) VALUES (@deviceId,@volumeKey,@mountPath,1,0,0,1,'available')", { deviceId: Number(device.id), volumeKey, mountPath: outputRoot }); volume = db.runQuery('SELECT last_insert_rowid() AS id')[0]; }
  const folder = path.dirname(manifest.components[0].absolutePath);
  repositories.localCopies.upsertLocalCopy({ titleId: title.id, volumeId: volume.id, relativePath: path.relative(outputRoot, folder), copyType: 'package-set', baseVersion: manifest.components.find(item => item.type === 'base')?.version || '', versionSource: 'chimera-ps4-package-builder', sizeBytes: manifest.components.reduce((sum, item) => sum + Number(item.size || 0), 0), generation: manifest.createdAt, availabilityState: 'available', evidenceConfidence: 'high', evidenceJson: { packageSetId: packageSet.id, manifestKind: manifest.kind } });
  return { packageSetId: packageSet.id, titleId: title.id, volumeId: volume.id };
}

module.exports = { registerPs4PackageManifest };
