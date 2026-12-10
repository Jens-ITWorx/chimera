'use strict';
const crypto=require('node:crypto');
const {L}=require('../core/localized-message');
const {observeLocalAllocation}=require('./storage-reservation-service');

const VALID_SCOPES = new Set(['server', 'console']);
const VALID_AVAILABILITY = new Set(['available', 'unavailable', 'unknown']);
const CAPABILITIES = Object.freeze(['canPlay', 'canInstall', 'canCopy', 'canMount', 'readOnly']);

function cleanText(value, fallback = '', limit = 240) {
  const output = String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit);
  return output || fallback;
}

function timestamp(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

function bytes(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Storage capacity must be a non-negative number or null.');
  return Math.trunc(parsed);
}

function capabilities(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(CAPABILITIES.map(key => [key, typeof input[key] === 'boolean' ? input[key] : null]));
}

function parseJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch (_) { return fallback; }
}

function createStorageInventoryService({ db, now = () => Date.now(), observeLocal = target=>observeLocalAllocation(target,{now}) } = {}) {
  if (!db || typeof db.runQuery !== 'function' || typeof db.runMutatingSqlWithParams !== 'function') {
    throw new Error('A database adapter is required for storage inventory.');
  }

  function atomic(action){return typeof db.runInTransaction==='function'&&!(db.persistenceMetrics?.().transactionDepth>0)?db.runInTransaction(action):action();}

  function rows() {
    return db.runQuery(`
      SELECT d.id AS device_id, d.scope, d.console_profile_id, d.stable_fingerprint,
             d.display_name, d.friendly_label, d.device_type, d.last_seen_at AS device_last_seen_at,
             d.availability_state AS device_availability_state, d.adapter_id,
             d.identity_source, d.identity_seen_at,
             v.id AS volume_id, v.stable_volume_key, v.mount_path, v.capacity_bytes,
             v.free_bytes, v.space_seen_at, v.capacity_source, v.capabilities_json,
             v.capabilities_source, v.capabilities_seen_at, v.filesystem,
             v.availability_state AS volume_availability_state
        FROM storage_devices d
        LEFT JOIN storage_volumes v ON v.device_id = d.id
       ORDER BY d.scope, d.display_name, d.id, v.id
    `);
  }

  function list({ scope = null } = {}) {
    const normalizedScope = scope == null || scope === '' ? null : cleanText(scope);
    if (normalizedScope && !VALID_SCOPES.has(normalizedScope)) throw new Error('Storage scope must be server or console.');
    const devices = new Map();
    for (const row of rows()) {
      if (normalizedScope && row.scope !== normalizedScope) continue;
      const key = Number(row.device_id);
      if (!devices.has(key)) devices.set(key, {
        id: key,
        scope: row.scope,
        consoleProfileId: row.console_profile_id || null,
        stableFingerprint: row.stable_fingerprint,
        displayName: row.friendly_label || row.display_name || row.stable_fingerprint,
        observedDisplayName: row.display_name || row.stable_fingerprint,
        friendlyLabel: row.friendly_label || null,
        deviceType: row.device_type || 'unknown',
        adapterId: row.adapter_id || null,
        identity: { source: row.identity_source || null, observedAt: row.identity_seen_at == null ? null : Number(row.identity_seen_at) },
        lastSeenAt: row.device_last_seen_at == null ? null : Number(row.device_last_seen_at),
        availabilityState: row.device_availability_state || 'unknown',
        volumes: [],
      });
      if (row.volume_id != null) devices.get(key).volumes.push({
        id: Number(row.volume_id),
        stableVolumeKey: row.stable_volume_key,
        mountPath: row.mount_path || null,
        filesystem: row.filesystem || null,
        capacityBytes: row.volume_availability_state==='available' && row.capacity_bytes!=null?Number(row.capacity_bytes):null,
        freeBytes: row.volume_availability_state==='available' && row.free_bytes!=null?Number(row.free_bytes):null,
        lastKnownCapacity:row.volume_availability_state!=='available'?{capacityBytes:row.capacity_bytes==null?null:Number(row.capacity_bytes),freeBytes:row.free_bytes==null?null:Number(row.free_bytes),observedAt:row.space_seen_at==null?null:Number(row.space_seen_at),source:row.capacity_source||null}:null,
        capacityEvidence: { source: row.capacity_source || null, observedAt: row.space_seen_at == null ? null : Number(row.space_seen_at) },
        capabilities: parseJson(row.capabilities_json, capabilities(null)),
        capabilityEvidence: { source: row.capabilities_source || null, observedAt: row.capabilities_seen_at == null ? null : Number(row.capabilities_seen_at) },
        availabilityState: row.volume_availability_state || 'unknown',
      });
    }
    return { generatedAt: now(), devices: [...devices.values()] };
  }

  function volumeRow(id){const numeric=Number(id);if(!Number.isSafeInteger(numeric)||numeric<1)throw Object.assign(new Error(L('Select a registered storage volume.','Selecteer een geregistreerd opslagvolume.')),{code:'STORAGE_VOLUME_INPUT'});const row=rows().find(r=>Number(r.volume_id)===numeric);if(!row)throw Object.assign(new Error(L('Storage volume no longer exists.','Het opslagvolume bestaat niet meer.')),{code:'STORAGE_VOLUME_UNKNOWN'});return row;}
  function latestVolumeTime(row){const latest=db.runQuery('SELECT MAX(observed_at) AS latest FROM storage_volume_observations WHERE volume_id='+Number(row.volume_id))[0]?.latest;return Math.max(Number(latest||0),Number(row.space_seen_at||0),Number(row.capabilities_seen_at||0));}
  function latestDeviceTime(id){return Math.max(0,...rows().filter(r=>Number(r.device_id)===Number(id)).map(r=>Math.max(Number(r.device_last_seen_at||0),latestVolumeTime(r))));}
  function recordObservation(row,{observedAt,source,kind='observation',availabilityState,capacityBytes=null,freeBytes=null,poolKey=null}){
    if(latestVolumeTime(row)>observedAt)return false;
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify([row.volume_id,observedAt,source,kind,availabilityState,capacityBytes,freeBytes,poolKey])).digest('hex');
    db.runMutatingSqlWithParams('INSERT OR IGNORE INTO storage_volume_observations(volume_id,observed_at,source,kind,availability_state,capacity_bytes,free_bytes,pool_key,fingerprint) VALUES(@volumeId,@time,@source,@kind,@state,@capacity,@free,@pool,@fingerprint)',{volumeId:Number(row.volume_id),time:observedAt,source,kind,state:availabilityState,capacity:capacityBytes,free:freeBytes,pool:poolKey,fingerprint});
    db.runMutatingSqlWithParams('DELETE FROM storage_volume_observations WHERE volume_id=@volumeId AND id NOT IN (SELECT id FROM storage_volume_observations WHERE volume_id=@volumeId ORDER BY observed_at DESC,id DESC LIMIT 128)',{volumeId:Number(row.volume_id)});
    db.runMutatingSqlWithParams('DELETE FROM storage_volume_observations WHERE id IN (SELECT id FROM storage_volume_observations WHERE id NOT IN (SELECT MAX(id) FROM storage_volume_observations GROUP BY volume_id) ORDER BY observed_at ASC,id ASC LIMIT MAX(0,(SELECT COUNT(*) FROM storage_volume_observations)-20000))',{});return true;
  }
  function recordAvailabilityUnsafe({volumeId,availabilityState,source,observedAt=now()}={}){const row=volumeRow(volumeId);if(!VALID_AVAILABILITY.has(availabilityState)||typeof source!=='string'||!source||!Number.isSafeInteger(observedAt)||observedAt<1||observedAt>now())throw new Error(L('Invalid storage availability observation.','Ongeldige opslagbeschikbaarheidswaarneming.'));if(latestVolumeTime(row)>observedAt)return false;db.runMutatingSqlWithParams('UPDATE storage_volumes SET availability_state=@state WHERE id=@id',{state:availabilityState,id:Number(row.volume_id)});return recordObservation(row,{observedAt,source,kind:'availability',availabilityState});}
  function recordAvailability(input){return atomic(()=>recordAvailabilityUnsafe(input));}
  function recordDeviceAvailability({deviceId,availabilityState,source,observedAt=now()}={}){const commit=()=>{if(latestDeviceTime(deviceId)>observedAt)return false;const volumes=rows().filter(r=>Number(r.device_id)===Number(deviceId)&&r.volume_id!=null);if(!volumes.length)return false;for(const row of volumes)recordAvailability({volumeId:row.volume_id,availabilityState,source,observedAt});db.runMutatingSqlWithParams('UPDATE storage_devices SET availability_state=@state WHERE id=@id',{state:availabilityState,id:Number(deviceId)});return true;};return atomic(commit);}
  function markProfileUnknown({consoleProfileId,observedAt=now(),source='console-refresh-failed'}={}){if(typeof consoleProfileId!=='string'||!consoleProfileId)throw new Error('Console profile is required.');for(const device of list({scope:'console'}).devices){if(device.consoleProfileId===consoleProfileId||consoleProfileId==='legacy-console'&&device.consoleProfileId==null)recordDeviceAvailability({deviceId:device.id,availabilityState:'unknown',source,observedAt});}return list({scope:'console'});}
  function history({volumeId,limit=30,beforeId=null}={}){const row=volumeRow(volumeId),count=Math.max(1,Math.min(100,Number.isSafeInteger(Number(limit))?Number(limit):30));if(beforeId!=null&&(!Number.isSafeInteger(Number(beforeId))||Number(beforeId)<1))throw new Error(L('Invalid storage history cursor.','Ongeldige opslaggeschiedeniscursor.'));const result=db.runQuery('SELECT * FROM storage_volume_observations WHERE volume_id='+Number(row.volume_id)+(beforeId!=null?' AND id<'+Number(beforeId):'')+' ORDER BY id DESC LIMIT '+(count+1));const items=result.slice(0,count).map(r=>({id:Number(r.id),volumeId:Number(r.volume_id),observedAt:Number(r.observed_at),source:r.source,kind:r.kind,availabilityState:r.availability_state,capacityBytes:r.capacity_bytes==null?null:Number(r.capacity_bytes),freeBytes:r.free_bytes==null?null:Number(r.free_bytes),allocationPoolKey:r.pool_key||null}));return {volumeId:Number(row.volume_id),items,nextBeforeId:result.length>count?items.at(-1).id:null,retention:{perVolume:128,total:20000},coverage:'retained-observations'};}
  async function refresh({scope='server',volumeId=null}={}){
    if(scope!=='server')throw Object.assign(new Error(L('Console storage needs its selected read-only console observer.','Consoleopslag vereist de geselecteerde alleen-lezen consolewaarnemer.')),{code:'STORAGE_REFRESH_CONSOLE_OBSERVER'});
    let selected=rows().filter(row=>row.scope==='server'&&row.volume_id!=null);if(volumeId!=null){const row=volumeRow(volumeId);if(row.scope!=='server')throw Object.assign(new Error(L('Select server storage for local refresh.','Selecteer serveropslag voor lokaal vernieuwen.')),{code:'STORAGE_VOLUME_SCOPE'});selected=selected.filter(r=>Number(r.volume_id)===Number(volumeId));}
    if(selected.length>256)throw new Error(L('Select one volume to refresh this storage inventory.','Selecteer één volume om deze opslaginventaris te vernieuwen.'));
    const outcomes=[];for(const row of selected){let observation=null,errorCode=null;const observedAt=now();
      try{if(!row.mount_path)throw Object.assign(new Error('missing mountpoint'),{code:'ENOENT'});observation=await observeLocal(row.mount_path);if(observation.requestedPathExists!==true)throw Object.assign(new Error('registered path is missing'),{code:'ENOENT'});if(observation.canonicalPath==null||!Number.isSafeInteger(observation.freeBytes)||observation.freeBytes<0||!Number.isSafeInteger(observation.capacityBytes)||observation.capacityBytes<observation.freeBytes)throw Object.assign(new Error('capacity unverified'),{code:'STORAGE_OBSERVATION_INVALID'});}catch(error){errorCode=String(error.code||'STORAGE_REFRESH_FAILED').slice(0,80);}
      const state=errorCode?(errorCode==='ENOENT'?'unavailable':'unknown'):'available';
      const commit=()=>{if(latestVolumeTime(volumeRow(row.volume_id))>observedAt)return;if(!errorCode)db.runMutatingSqlWithParams("UPDATE storage_volumes SET free_bytes=@free,capacity_bytes=@capacity,space_seen_at=@time,capacity_source='local-statfs-path-observation',availability_state='available' WHERE id=@id",{free:observation.freeBytes,capacity:observation.capacityBytes,time:observedAt,id:Number(row.volume_id)});else db.runMutatingSqlWithParams('UPDATE storage_volumes SET availability_state=@state WHERE id=@id',{state,id:Number(row.volume_id)});
        recordObservation(row,{observedAt,source:'local-statfs-path-observation',kind:errorCode?'refresh-failed':'refresh',availabilityState:state,capacityBytes:errorCode?null:observation.capacityBytes,freeBytes:errorCode?null:observation.freeBytes,poolKey:errorCode?null:observation.poolKey||null});};
      atomic(commit);outcomes.push({volumeId:Number(row.volume_id),state,reason:errorCode,identityKind:'registered-path-observation',deviceIdentityRevalidationRequired:row.device_availability_state!=='available'});
    }
    return {...list({scope:'server'}),refresh:{readOnlyStorage:true,observedAt:now(),outcomes}};
  }

  function existingDevice(scope, fingerprint) {
    return rows().find(row => row.scope === scope && row.stable_fingerprint === fingerprint) || null;
  }

  function upsertDevice(scope, adapterId, source, observedAt, input) {
    const fingerprint = cleanText(input.stableFingerprint || input.fingerprint, '', 180);
    if (!fingerprint) throw new Error('A stable storage-device fingerprint is required.');
    const current = existingDevice(scope, fingerprint);
    const displayName = cleanText(input.displayName, current?.display_name || fingerprint, 120);
    const deviceType = cleanText(input.deviceType, current?.device_type || 'unknown', 40);
    const availabilityState = cleanText(input.availabilityState, 'available', 32);
    if (!VALID_AVAILABILITY.has(availabilityState)) throw new Error('Invalid storage-device availability state.');
    db.runMutatingSqlWithParams(`
      INSERT INTO storage_devices (
        scope, console_profile_id, stable_fingerprint, display_name, device_type,
        last_seen_at, availability_state, adapter_id, identity_source, identity_seen_at
      ) VALUES (
        @scope, @consoleProfileId, @fingerprint, @displayName, @deviceType,
        @observedAt, @availabilityState, @adapterId, @source, @observedAt
      )
      ON CONFLICT(scope, stable_fingerprint) DO UPDATE SET
        console_profile_id = COALESCE(excluded.console_profile_id, storage_devices.console_profile_id),
        display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE storage_devices.display_name END,
        device_type = excluded.device_type,
        last_seen_at = excluded.last_seen_at,
        availability_state = excluded.availability_state,
        adapter_id = excluded.adapter_id,
        identity_source = excluded.identity_source,
        identity_seen_at = excluded.identity_seen_at,
        updated_at = datetime('now')
    `, {
      scope,
      consoleProfileId: input.consoleProfileId == null ? null : cleanText(input.consoleProfileId, '', 120),
      fingerprint,
      displayName,
      deviceType,
      observedAt,
      availabilityState,
      adapterId,
      source,
    });
    return existingDevice(scope, fingerprint);
  }

  function upsertVolume(deviceId, source, observedAt, input) {
    const stableVolumeKey = cleanText(input.stableVolumeKey || input.volumeKey, '', 180);
    if (!stableVolumeKey) throw new Error('A stable volume key is required.');
    const existing=rows().find(r=>Number(r.device_id)===Number(deviceId)&&r.stable_volume_key===stableVolumeKey);if(existing&&latestVolumeTime(existing)>observedAt)return;
    const availabilityState = cleanText(input.availabilityState, 'available', 32);
    if (!VALID_AVAILABILITY.has(availabilityState)) throw new Error('Invalid storage-volume availability state.');
    const capacityBytes = bytes(input.capacityBytes);
    const freeBytes = bytes(input.freeBytes);
    if (capacityBytes != null && freeBytes != null && freeBytes > capacityBytes) throw new Error('Free space cannot exceed capacity.');
    const hasCapacityEvidence = capacityBytes != null || freeBytes != null;
    const capabilitySet = capabilities(input.capabilities);
    const hasCapabilityEvidence = Object.values(capabilitySet).some(item => item !== null);
    db.runMutatingSqlWithParams(`
      INSERT INTO storage_volumes (
        device_id, stable_volume_key, mount_path, capacity_bytes, free_bytes, space_seen_at,
        can_play, can_install, can_copy, can_mount, read_only, filesystem, availability_state,
        capacity_source, capabilities_json, capabilities_source, capabilities_seen_at
      ) VALUES (
        @deviceId, @stableVolumeKey, @mountPath, @capacityBytes, @freeBytes, @capacitySeenAt,
        @canPlay, @canInstall, @canCopy, @canMount, @readOnly, @filesystem, @availabilityState,
        @capacitySource, @capabilitiesJson, @capabilitiesSource, @capabilitiesSeenAt
      )
      ON CONFLICT(device_id, stable_volume_key) DO UPDATE SET
        mount_path = excluded.mount_path,
        capacity_bytes = COALESCE(excluded.capacity_bytes, storage_volumes.capacity_bytes),
        free_bytes = COALESCE(excluded.free_bytes, storage_volumes.free_bytes),
        space_seen_at = COALESCE(excluded.space_seen_at, storage_volumes.space_seen_at),
        capacity_source = COALESCE(excluded.capacity_source, storage_volumes.capacity_source),
        can_play = CASE WHEN excluded.capabilities_json IS NULL THEN storage_volumes.can_play ELSE excluded.can_play END,
        can_install = CASE WHEN excluded.capabilities_json IS NULL THEN storage_volumes.can_install ELSE excluded.can_install END,
        can_copy = CASE WHEN excluded.capabilities_json IS NULL THEN storage_volumes.can_copy ELSE excluded.can_copy END,
        can_mount = CASE WHEN excluded.capabilities_json IS NULL THEN storage_volumes.can_mount ELSE excluded.can_mount END,
        read_only = CASE WHEN excluded.capabilities_json IS NULL THEN storage_volumes.read_only ELSE excluded.read_only END,
        capabilities_json = COALESCE(excluded.capabilities_json, storage_volumes.capabilities_json),
        capabilities_source = COALESCE(excluded.capabilities_source, storage_volumes.capabilities_source),
        capabilities_seen_at = COALESCE(excluded.capabilities_seen_at, storage_volumes.capabilities_seen_at),
        filesystem = COALESCE(excluded.filesystem, storage_volumes.filesystem),
        availability_state = excluded.availability_state,
        updated_at = datetime('now')
    `, {
      deviceId: Number(deviceId),
      stableVolumeKey,
      mountPath: input.mountPath == null ? null : cleanText(input.mountPath, '', 500),
      capacityBytes,
      freeBytes,
      capacitySeenAt: hasCapacityEvidence ? observedAt : null,
      capacitySource: hasCapacityEvidence ? cleanText(input.capacitySource, source, 120) : null,
      canPlay: capabilitySet.canPlay === true ? 1 : 0,
      canInstall: capabilitySet.canInstall === true ? 1 : 0,
      canCopy: capabilitySet.canCopy === true ? 1 : 0,
      canMount: capabilitySet.canMount === true ? 1 : 0,
      readOnly: capabilitySet.readOnly === true ? 1 : 0,
      capabilitiesJson: hasCapabilityEvidence ? JSON.stringify(capabilitySet) : null,
      capabilitiesSource: hasCapabilityEvidence ? cleanText(input.capabilitiesSource, source, 120) : null,
      capabilitiesSeenAt: hasCapabilityEvidence ? observedAt : null,
      filesystem: input.filesystem == null ? null : cleanText(input.filesystem, '', 40),
      availabilityState,
    });
  }

  function markUnavailable(scope, adapterId, seenFingerprints, consoleProfileId = null, observedAt=now(), source=adapterId) {
    for (const device of list({ scope }).devices) {
      // Missing profile means legacy unscoped coverage, never every console.
      if (scope === 'console' && device.consoleProfileId !== consoleProfileId) continue;
      if (device.adapterId !== adapterId || seenFingerprints.has(device.stableFingerprint) || latestDeviceTime(device.id)>observedAt) continue;
      for(const volume of device.volumes)recordAvailability({volumeId:volume.id,availabilityState:'unavailable',source,observedAt});
      db.runMutatingSqlWithParams(`
        UPDATE storage_devices SET availability_state = 'unavailable', updated_at = datetime('now') WHERE id = @id
      `, { id: device.id });
      db.runMutatingSqlWithParams(`
        UPDATE storage_volumes SET availability_state = 'unavailable', updated_at = datetime('now') WHERE device_id = @id
      `, { id: device.id });
    }
  }

  function observeUnsafe(snapshot = {}) {
    const scope = cleanText(snapshot.scope);
    if (!VALID_SCOPES.has(scope)) throw new Error('Storage scope must be server or console.');
    const adapterId = cleanText(snapshot.adapterId, '', 120);
    const source = cleanText(snapshot.source, '', 160);
    if (!adapterId || !source) throw new Error('Storage observations require adapterId and source provenance.');
    const observedAt = timestamp(snapshot.observedAt, now());
    const observed = Array.isArray(snapshot.devices) ? snapshot.devices : [];
    const consoleProfileId = scope === 'console' && snapshot.consoleProfileId != null
      ? cleanText(snapshot.consoleProfileId, '', 120) || null : null;
    const fingerprints = new Set();
    for (const input of observed) {
      if (consoleProfileId && input?.consoleProfileId != null && String(input.consoleProfileId) !== consoleProfileId) {
        throw new Error('Storage observation does not match the console profile.');
      }
      const previous=existingDevice(scope,cleanText(input.stableFingerprint||input.fingerprint,'',180));if(previous&&latestDeviceTime(previous.device_id)>observedAt)continue;
      const device = upsertDevice(scope, adapterId, source, observedAt, { ...(input || {}), ...(consoleProfileId ? { consoleProfileId } : {}) });
      fingerprints.add(device.stable_fingerprint);
      for (const volume of Array.isArray(input.volumes) ? input.volumes : []){upsertVolume(device.device_id,source,observedAt,volume||{});const row=rows().find(r=>Number(r.device_id)===Number(device.device_id)&&r.stable_volume_key===cleanText(volume.stableVolumeKey||volume.volumeKey,'',180));recordObservation(row,{observedAt,source,availabilityState:volume.availabilityState||'available',capacityBytes:bytes(volume.capacityBytes),freeBytes:bytes(volume.freeBytes)});}
    }
    if (snapshot.completeCoverage === true) markUnavailable(scope, adapterId, fingerprints, consoleProfileId,observedAt,source);
    return list({ scope });
  }

  function observe(snapshot={}){if(snapshot.observedAt!=null&&(!Number.isSafeInteger(Number(snapshot.observedAt))||Number(snapshot.observedAt)<1||Number(snapshot.observedAt)>now()))throw Object.assign(new Error(L('Storage observation time is invalid.','De opslagwaarnemingstijd is ongeldig.')),{code:'STORAGE_OBSERVATION_TIME'});if(snapshot.devices!=null&&(!Array.isArray(snapshot.devices)||snapshot.devices.length>256))throw new Error('Storage observation limit exceeded.');for(const device of snapshot.devices||[]){if(!device||!cleanText(device.stableFingerprint||device.fingerprint,'',180)||device.volumes!=null&&(!Array.isArray(device.volumes)||device.volumes.length>128))throw new Error('Invalid bounded storage device.');for(const volume of device.volumes||[]){if(!volume||!cleanText(volume.stableVolumeKey||volume.volumeKey,'',180))throw new Error('Invalid stable storage volume.');const capacity=bytes(volume.capacityBytes),free=bytes(volume.freeBytes);if(capacity!=null&&free!=null&&free>capacity)throw new Error('Free space cannot exceed capacity.');}}return atomic(()=>observeUnsafe(snapshot));}

  function setFriendlyLabel({ deviceId, label } = {}) {
    const id = Number(deviceId);
    if (!Number.isInteger(id) || id < 1) throw new Error('A valid storage-device ID is required.');
    const normalized = cleanText(label, '', 80);
    if (!normalized) throw new Error('A friendly device label is required.');
    const exists = rows().some(row => Number(row.device_id) === id);
    if (!exists) throw new Error('Storage device not found.');
    db.runMutatingSqlWithParams(`
      UPDATE storage_devices SET friendly_label = @label, updated_at = datetime('now') WHERE id = @id
    `, { id, label: normalized });
    return list().devices.find(device => device.id === id);
  }

  function forgetDevice({ deviceId } = {}) {
    const id = Number(deviceId);
    if (!Number.isInteger(id) || id < 1) throw Object.assign(new Error(L('A valid storage-device ID is required.', 'Een geldige opslagschijf-ID is vereist.')), { code: 'STORAGE_DEVICE_INPUT' });
    const device = list({ scope: 'console' }).devices.find(item => item.id === id);
    if (!device) throw Object.assign(new Error(L('Storage device not found.', 'Opslagschijf niet gevonden.')), { code: 'STORAGE_DEVICE_UNKNOWN' });
    if (device.availabilityState !== 'unavailable' || (device.volumes || []).some(v => v.availabilityState !== 'unavailable')) {
      throw Object.assign(new Error(L('Disconnect this drive before removing it from Chimera history.', 'Koppel deze schijf eerst los voordat je ze uit de Chimera-geschiedenis verwijdert.')), { code: 'STORAGE_DEVICE_CONNECTED' });
    }
    const volumeIds = (device.volumes || []).map(v => Number(v.id)).filter(v => Number.isInteger(v) && v > 0);
    atomic(() => {
      // A console history action must never discard an owned local copy record.
      if (locateTitles({ deviceId: id }).records.some(record => record.locationKind === 'local-copy')) {
        throw Object.assign(new Error(L('This drive still has registered local copies.', 'Op deze schijf staan nog geregistreerde lokale kopieën.')), { code: 'STORAGE_DEVICE_LOCAL_COPIES' });
      }
      for (const vid of volumeIds) {
        db.runMutatingSqlWithParams('DELETE FROM storage_volume_observations WHERE volume_id = @vid', { vid });
        db.runMutatingSqlWithParams('DELETE FROM console_installs WHERE volume_id = @vid', { vid });
        db.runMutatingSqlWithParams('UPDATE scan_root_coverage SET volume_id = NULL WHERE volume_id = @vid', { vid });
      }
      db.runMutatingSqlWithParams('DELETE FROM storage_volumes WHERE device_id = @id', { id });
      db.runMutatingSqlWithParams('DELETE FROM storage_devices WHERE id = @id', { id });
    });
    return { removed: true, deviceId: id, displayName: device.displayName, removedVolumes: volumeIds.length };
  }

  function locateTitles({ titleId = null, deviceId = null } = {}) {
    const requestedTitle = titleId == null || titleId === '' ? null : cleanText(titleId, '', 32).toUpperCase();
    const requestedDevice = deviceId == null || deviceId === '' ? null : Number(deviceId);
    const records = db.runQuery(`
      SELECT 'local-copy' AS location_kind, lc.id AS copy_id, NULL AS console_install_id,
             NULL AS console_profile_id, NULL AS installed_version, NULL AS install_state,
             t.title_id, t.name AS title_name, lc.relative_path,
             lc.last_seen_at AS copy_last_seen_at, lc.availability_state AS copy_availability_state,
             d.id AS device_id, d.stable_fingerprint, d.display_name, d.friendly_label,
             d.last_seen_at AS device_last_seen_at, d.availability_state AS device_availability_state,
             v.id AS volume_id, v.stable_volume_key, v.mount_path, v.availability_state AS volume_availability_state
        FROM local_copies lc
        JOIN titles t ON t.id = lc.title_id
        JOIN storage_volumes v ON v.id = lc.volume_id
        JOIN storage_devices d ON d.id = v.device_id
      UNION ALL
      SELECT 'console-install', NULL, ci.id, ci.console_profile_id, ci.installed_version, ci.install_state,
             t.title_id, t.name, ci.remote_location_key, ci.last_seen_at, NULL,
             d.id, d.stable_fingerprint, d.display_name, d.friendly_label,
             d.last_seen_at, d.availability_state,
             v.id, v.stable_volume_key, v.mount_path, v.availability_state
        FROM console_installs ci
        JOIN titles t ON t.id = ci.title_id
        JOIN storage_volumes v ON v.id = ci.volume_id
        JOIN storage_devices d ON d.id = v.device_id
       ORDER BY title_name, device_id, copy_id, console_install_id
    `).filter(row => (!requestedTitle || row.title_id === requestedTitle) && (!requestedDevice || Number(row.device_id) === requestedDevice));
    return {
      generatedAt: now(),
      records: records.map(row => ({
        locationKind: row.location_kind,
        copyId: row.copy_id == null ? null : Number(row.copy_id),
        consoleInstallId: row.console_install_id == null ? null : Number(row.console_install_id),
        consoleProfileId: row.console_profile_id || null,
        installedVersion: row.installed_version || null,
        installState: row.install_state || null,
        titleId: row.title_id,
        titleName: row.title_name || row.title_id,
        relativePath: row.relative_path,
        lastSeenAt: row.copy_last_seen_at == null ? null : Number(row.copy_last_seen_at),
        copyLastSeenAt: row.copy_last_seen_at == null ? null : Number(row.copy_last_seen_at),
        copyAvailabilityState: row.copy_availability_state || 'unknown',
        deviceId: Number(row.device_id),
        stableFingerprint: row.stable_fingerprint,
        deviceLabel: row.friendly_label || row.display_name || row.stable_fingerprint,
        deviceLastSeenAt: row.device_last_seen_at == null ? null : Number(row.device_last_seen_at),
        deviceAvailabilityState: row.device_availability_state || 'unknown',
        volumeId: Number(row.volume_id),
        stableVolumeKey: row.stable_volume_key,
        mountPath: row.mount_path || null,
        volumeAvailabilityState: row.volume_availability_state || 'unknown',
      })),
    };
  }

  return Object.freeze({ list, observe, history, refresh, recordAvailability, recordDeviceAvailability, markProfileUnknown, setFriendlyLabel, forgetDevice, locateTitles });
}

module.exports = { createStorageInventoryService, capabilities };
