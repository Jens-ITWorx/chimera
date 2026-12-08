'use strict';

const { createRuntimeIdentity } = require('./etahen-link-contract');
const { createV3Repositories } = require('./v3-repositories');

const ID = /^[A-Za-z0-9_-]{8,96}$/;
const TITLE_ID = /^(?:CUSA|PPSA)\d{5}$/;
const STATES = new Set(['available', 'unavailable', 'unknown']);
const RUNTIME_STATES = new Set(['online', 'offline', 'unknown']);
const COVERAGE = new Set(['complete', 'partial', 'inaccessible', 'unknown']);
const DEVICE_TYPES = new Set(['internal', 'm2', 'usb', 'unknown']);
const FORBIDDEN = new Set(['command', 'shell', 'script', 'elf', 'payload', 'rawpath', 'path', 'url', 'host', 'port']);

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function exactId(value, label) { const result = String(value || ''); if (!ID.test(result)) fail('ETAHEN_INVENTORY_ID', `Invalid ${label}.`); return result; }
function safeText(value, max, label) { const result = String(value || '').trim(); if (!result || result.length > max || /[\0\r\n]/.test(result)) fail('ETAHEN_INVENTORY_TEXT', `Invalid ${label}.`); return result; }
function safeInteger(value, label, nullable = false) {
  if (nullable && (value === null || value === undefined)) return null;
  const number = Number(value); if (!Number.isSafeInteger(number) || number < 0) fail('ETAHEN_INVENTORY_NUMBER', `Invalid ${label}.`); return number;
}
function rejectRawShape(value, depth = 0) {
  if (depth > 12) fail('ETAHEN_INVENTORY_DEPTH', 'Inventory nesting exceeds the configured bound.');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN.has(String(key).toLowerCase())) fail('ETAHEN_INVENTORY_FIELD', `Forbidden inventory field: ${key}.`);
    rejectRawShape(child, depth + 1);
  }
}
function rows(db, sql, params = {}) { return db.runReadOnlySqlWithParams(sql, params); }
function mutate(db, sql, params = {}) { return db.runMutatingSqlWithParams(sql, params); }
function lastId(db) { return Number(db.runQuery('SELECT last_insert_rowid() AS id')[0]?.id || 0); }
function normalizeRuntime(input, consoleId, observedAt) {
  const state = String(input?.state || 'unknown').toLowerCase();
  if (!RUNTIME_STATES.has(state)) fail('ETAHEN_RUNTIME_STATE', 'Invalid etaHEN runtime state.');
  if (state === 'unknown') return Object.freeze({ state, consoleId, observedAt, identity: null });
  const identity = createRuntimeIdentity({ version: input.etaHenVersion, binarySha256: input.etaHenBuildSha256, firmware: input.firmware, runtimeEpoch: input.runtimeEpoch });
  return Object.freeze({ state, consoleId, observedAt, identity });
}
function normalizeTitle(input) {
  const titleId = String(input?.titleId || '').toUpperCase();
  if (!TITLE_ID.test(titleId)) fail('ETAHEN_INVENTORY_TITLE', 'Invalid title identity.');
  return Object.freeze({ titleId, contentId: safeText(input.contentId || `${titleId}-UNKNOWN`, 96, 'content ID'), name: safeText(input.name || titleId, 256, 'title name'), version: safeText(input.version || 'unknown', 48, 'title version'), locationKey: exactId(input.locationKey, 'location key') });
}
function normalizeSnapshot(input, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('ETAHEN_INVENTORY_INPUT', 'Inventory snapshot must be an object.');
  rejectRawShape(input);
  const consoleId = exactId(input.consoleId, 'console ID'); const consoleProfileId = exactId(input.consoleProfileId, 'console profile');
  const scan = input.scan || {}; const startedAt = safeInteger(scan.startedAt, 'scan start'); const completedAt = safeInteger(scan.completedAt, 'scan completion');
  if (completedAt < startedAt || completedAt > now() + 30000) fail('ETAHEN_INVENTORY_TIME', 'Invalid scan time window.');
  const scanId = exactId(scan.scanId, 'scan ID');
  if (scan.outcome !== 'completed') fail('ETAHEN_INVENTORY_OUTCOME', 'Only completed inventory snapshots can reconcile evidence.');
  if (!Array.isArray(input.devices) || input.devices.length > 16) fail('ETAHEN_INVENTORY_DEVICES', 'Invalid device list.');
  const seenDevices = new Set();
  const devices = input.devices.map(device => {
    const deviceKey = exactId(device.deviceKey, 'device key'); if (seenDevices.has(deviceKey)) fail('ETAHEN_INVENTORY_DUPLICATE', 'Duplicate device identity.'); seenDevices.add(deviceKey);
    const availability = String(device.availability || 'unknown'); if (!STATES.has(availability)) fail('ETAHEN_INVENTORY_STATE', 'Invalid device availability.');
    const type = String(device.type || 'unknown'); if (!DEVICE_TYPES.has(type)) fail('ETAHEN_INVENTORY_TYPE', 'Invalid device type.');
    if (!Array.isArray(device.volumes) || device.volumes.length > 16) fail('ETAHEN_INVENTORY_VOLUMES', 'Invalid volume list.');
    const seenVolumes = new Set();
    const volumes = device.volumes.map(volume => {
      const volumeKey = exactId(volume.volumeKey, 'volume key'); if (seenVolumes.has(volumeKey)) fail('ETAHEN_INVENTORY_DUPLICATE', 'Duplicate volume identity.'); seenVolumes.add(volumeKey);
      const volumeAvailability = String(volume.availability || availability); if (!STATES.has(volumeAvailability)) fail('ETAHEN_INVENTORY_STATE', 'Invalid volume availability.');
      const coverage = String(volume.coverage || 'unknown'); if (!COVERAGE.has(coverage)) fail('ETAHEN_INVENTORY_COVERAGE', 'Invalid scan coverage.');
      if (!Array.isArray(volume.titles) || volume.titles.length > 4096) fail('ETAHEN_INVENTORY_TITLES', 'Invalid title list.');
      const titles = volume.titles.map(normalizeTitle); const titleKeys = new Set();
      for (const title of titles) { const key = `${title.titleId}:${title.locationKey}`; if (titleKeys.has(key)) fail('ETAHEN_INVENTORY_DUPLICATE', 'Duplicate title location.'); titleKeys.add(key); }
      return Object.freeze({ volumeKey, kind: safeText(volume.kind || 'unknown', 48, 'volume kind'), availability: volumeAvailability, coverage, capacityBytes: safeInteger(volume.capacityBytes, 'capacity', true), freeBytes: safeInteger(volume.freeBytes, 'free space', true), titles });
    });
    return Object.freeze({ deviceKey, displayName: safeText(device.displayName || deviceKey, 128, 'device name'), type, availability, volumes });
  });
  return Object.freeze({ consoleId, consoleProfileId, runtime: normalizeRuntime(input.runtime, consoleId, completedAt), scan: Object.freeze({ scanId, startedAt, completedAt }), devices });
}

function createEtahenLinkInventoryService({ db, now = () => Date.now() } = {}) {
  if (!db?.runInTransaction || !db?.runMutatingSqlWithParams || !db?.runReadOnlySqlWithParams) fail('ETAHEN_INVENTORY_DB', 'A v3 database is required.');
  let runtime = Object.freeze({ state: 'unknown', consoleId: null, observedAt: null, identity: null });
  let lastResult = null;
  const repository = createV3Repositories(db);

  function setRuntime(input = {}) {
    rejectRawShape(input);
    const consoleId = exactId(input.consoleId, 'console ID'); runtime = normalizeRuntime(input, consoleId, now()); return runtime;
  }
  function ensureTitle(title) {
    const platform = title.titleId.startsWith('CUSA') ? 'ps4' : 'ps5';
    const existing = rows(db, 'SELECT id FROM titles WHERE platform=@platform AND title_id=@titleId ORDER BY id LIMIT 1', { platform, titleId: title.titleId })[0];
    if (existing?.id) {
      mutate(db, `UPDATE titles SET content_id=CASE WHEN @contentId!='' THEN @contentId ELSE content_id END,name=CASE WHEN @name!='' THEN @name ELSE name END,sort_name=CASE WHEN @name!='' THEN @name ELSE sort_name END,metadata_source='etahen-link',updated_at=datetime('now') WHERE id=@id`, { contentId: title.contentId, name: title.name, id: Number(existing.id) });
      return Number(existing.id);
    }
    mutate(db, `INSERT INTO titles (platform,title_id,content_id,name,sort_name,region,metadata_source) VALUES (@platform,@titleId,@contentId,@name,@name,'unknown','etahen-link')`, { platform, titleId: title.titleId, contentId: title.contentId, name: title.name });
    return lastId(db);
  }
  function ensureDevice(snapshot, device) {
    const fingerprint = `etahen:${snapshot.consoleId}:${device.deviceKey}`;
    let id = Number(rows(db, 'SELECT id FROM storage_devices WHERE scope=@scope AND stable_fingerprint=@fingerprint LIMIT 1', { scope: 'console', fingerprint })[0]?.id || 0);
    if (!id) { mutate(db, `INSERT INTO storage_devices (scope,console_profile_id,stable_fingerprint,display_name,device_type,last_seen_at,availability_state,metadata_json) VALUES ('console',@profileId,@fingerprint,@displayName,@type,@seenAt,@availability,@metadata)`, { profileId: snapshot.consoleProfileId, fingerprint, displayName: device.displayName, type: device.type, seenAt: snapshot.scan.completedAt, availability: device.availability, metadata: JSON.stringify({ source: 'etahen-link', deviceKey: device.deviceKey }) }); id = lastId(db); }
    else mutate(db, `UPDATE storage_devices SET console_profile_id=@profileId,display_name=@displayName,device_type=@type,last_seen_at=@seenAt,availability_state=@availability,metadata_json=@metadata,updated_at=datetime('now') WHERE id=@id`, { profileId: snapshot.consoleProfileId, displayName: device.displayName, type: device.type, seenAt: snapshot.scan.completedAt, availability: device.availability, metadata: JSON.stringify({ source: 'etahen-link', deviceKey: device.deviceKey }), id });
    return id;
  }
  function ensureVolume(snapshot, deviceId, volume) {
    let id = Number(rows(db, 'SELECT id FROM storage_volumes WHERE device_id=@deviceId AND stable_volume_key=@volumeKey LIMIT 1', { deviceId, volumeKey: volume.volumeKey })[0]?.id || 0);
    const params = { deviceId, volumeKey: volume.volumeKey, capacity: volume.capacityBytes, free: volume.freeBytes, seenAt: snapshot.scan.completedAt, availability: volume.availability, metadata: JSON.stringify({ source: 'etahen-link', kind: volume.kind, coverage: volume.coverage }) };
    if (!id) { mutate(db, `INSERT INTO storage_volumes (device_id,stable_volume_key,mount_path,capacity_bytes,free_bytes,space_seen_at,can_play,can_install,can_copy,can_mount,read_only,filesystem,availability_state,metadata_json) VALUES (@deviceId,@volumeKey,NULL,@capacity,@free,@seenAt,1,0,1,0,0,NULL,@availability,@metadata)`, params); id = lastId(db); }
    else mutate(db, `UPDATE storage_volumes SET mount_path=NULL,capacity_bytes=@capacity,free_bytes=@free,space_seen_at=@seenAt,can_play=1,can_install=0,can_copy=1,can_mount=0,availability_state=@availability,metadata_json=@metadata,updated_at=datetime('now') WHERE id=@id`, { ...params, id });
    return id;
  }
  function apply(input) {
    const snapshot = normalizeSnapshot(input, now); let observed = 0; let absent = 0; const publicDevices = [];
    db.runInTransaction(() => {
      mutate(db, `INSERT INTO scan_runs (provider,console_profile_id,started_at,completed_at,outcome,requested_scope_json,observed_count,provider_version) VALUES ('etahen-link',@profileId,@startedAt,@completedAt,'completed',@scope,@count,@version)`, { profileId: snapshot.consoleProfileId, startedAt: snapshot.scan.startedAt, completedAt: snapshot.scan.completedAt, scope: JSON.stringify(snapshot.devices.map(device => ({ deviceKey: device.deviceKey, volumes: device.volumes.map(volume => ({ volumeKey: volume.volumeKey, coverage: volume.coverage })) }))), count: snapshot.devices.reduce((total, device) => total + device.volumes.reduce((sum, volume) => sum + volume.titles.length, 0), 0), version: snapshot.runtime.identity?.version || null });
      const scanRunId = lastId(db);
      for (const device of snapshot.devices) {
        const deviceId = ensureDevice(snapshot, device); const publicVolumes = [];
        for (const volume of device.volumes) {
          const volumeId = ensureVolume(snapshot, deviceId, volume);
          mutate(db, `INSERT INTO scan_root_coverage (scan_run_id,root_key,volume_id,coverage_state,observed_count,error_code) VALUES (@scanRunId,@rootKey,@volumeId,@coverage,@count,@error)`, { scanRunId, rootKey: `semantic:${device.deviceKey}:${volume.volumeKey}`, volumeId, coverage: volume.coverage, count: volume.titles.length, error: volume.coverage === 'inaccessible' ? 'ETAHEN_VOLUME_INACCESSIBLE' : null });
          if (device.availability === 'unavailable' || volume.availability === 'unavailable') mutate(db, `UPDATE console_installs SET install_state='device_unavailable',updated_at=datetime('now') WHERE console_profile_id=@profileId AND volume_id=@volumeId AND install_state!='absent'`, { profileId: snapshot.consoleProfileId, volumeId });
          else mutate(db, `UPDATE console_installs SET install_state='stale',updated_at=datetime('now') WHERE console_profile_id=@profileId AND volume_id=@volumeId AND install_state='device_unavailable'`, { profileId: snapshot.consoleProfileId, volumeId });
          const observedLocations = new Set();
          for (const title of volume.titles) {
            const titlePk = ensureTitle(title); const location = `etahen:${device.deviceKey}:${volume.volumeKey}:${title.locationKey}`; observedLocations.add(location);
            const result = repository.consoleInstalls.upsertConsoleInstall({ titleId: titlePk, consoleProfileId: snapshot.consoleProfileId, volumeId, remoteLocationKey: location, installedVersion: title.version, installState: 'observed', versionSource: 'etahen-link', evidenceConfidence: 'high', generation: snapshot.scan.completedAt, scanRunId, compatibleContext: snapshot.runtime.identity?.firmware || '', evidenceJson: JSON.stringify({ source: 'etahen-link', scanId: snapshot.scan.scanId, deviceKey: device.deviceKey, volumeKey: volume.volumeKey, locationKey: title.locationKey, runtimeEpoch: snapshot.runtime.identity?.runtimeEpoch || null }) });
            if (result.ok) observed += 1;
          }
          if (volume.coverage === 'complete' && device.availability === 'available' && volume.availability === 'available') {
            const existing = rows(db, 'SELECT id,remote_location_key,last_seen_at FROM console_installs WHERE console_profile_id=@profileId AND volume_id=@volumeId', { profileId: snapshot.consoleProfileId, volumeId });
            for (const install of existing) if (!observedLocations.has(String(install.remote_location_key)) && Number(install.last_seen_at || 0) <= snapshot.scan.completedAt) { mutate(db, `UPDATE console_installs SET install_state='absent',last_confirmed_scan_run_id=@scanRunId,updated_at=datetime('now') WHERE id=@id`, { scanRunId, id: Number(install.id) }); absent += 1; }
          }
          publicVolumes.push(Object.freeze({ volumeId, volumeKey: volume.volumeKey, kind: volume.kind, availability: volume.availability, coverage: volume.coverage, observed: volume.titles.length }));
        }
        publicDevices.push(Object.freeze({ deviceId, deviceKey: device.deviceKey, displayName: device.displayName, type: device.type, availability: device.availability, volumes: publicVolumes }));
      }
    });
    runtime = snapshot.runtime; lastResult = Object.freeze({ scanId: snapshot.scan.scanId, consoleId: snapshot.consoleId, consoleProfileId: snapshot.consoleProfileId, runtime, observed, absent, devices: publicDevices, completedAt: snapshot.scan.completedAt }); return lastResult;
  }
  function status() { return Object.freeze({ runtime, lastInventory: lastResult }); }
  return Object.freeze({ apply, setRuntime, status });
}

module.exports = { createEtahenLinkInventoryService, normalizeSnapshot };
