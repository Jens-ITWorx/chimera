'use strict';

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
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Storage capacity must be a non-negative number or null.');
  return Math.trunc(parsed);
}

function capabilities(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(CAPABILITIES.map(key => [key, typeof input[key] === 'boolean' ? input[key] : null]));
}

function parseJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch (_) { return fallback; }
}

function createStorageInventoryService({ db, now = () => Date.now() } = {}) {
  if (!db || typeof db.runQuery !== 'function' || typeof db.runMutatingSqlWithParams !== 'function') {
    throw new Error('A database adapter is required for storage inventory.');
  }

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
        capacityBytes: row.capacity_bytes == null ? null : Number(row.capacity_bytes),
        freeBytes: row.free_bytes == null ? null : Number(row.free_bytes),
        capacityEvidence: { source: row.capacity_source || null, observedAt: row.space_seen_at == null ? null : Number(row.space_seen_at) },
        capabilities: parseJson(row.capabilities_json, capabilities(null)),
        capabilityEvidence: { source: row.capabilities_source || null, observedAt: row.capabilities_seen_at == null ? null : Number(row.capabilities_seen_at) },
        availabilityState: row.volume_availability_state || 'unknown',
      });
    }
    return { generatedAt: now(), devices: [...devices.values()] };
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

  function markUnavailable(scope, adapterId, seenFingerprints) {
    for (const device of list({ scope }).devices) {
      if (device.adapterId !== adapterId || seenFingerprints.has(device.stableFingerprint)) continue;
      db.runMutatingSqlWithParams(`
        UPDATE storage_devices SET availability_state = 'unavailable', updated_at = datetime('now') WHERE id = @id
      `, { id: device.id });
      db.runMutatingSqlWithParams(`
        UPDATE storage_volumes SET availability_state = 'unavailable', updated_at = datetime('now') WHERE device_id = @id
      `, { id: device.id });
    }
  }

  function observe(snapshot = {}) {
    const scope = cleanText(snapshot.scope);
    if (!VALID_SCOPES.has(scope)) throw new Error('Storage scope must be server or console.');
    const adapterId = cleanText(snapshot.adapterId, '', 120);
    const source = cleanText(snapshot.source, '', 160);
    if (!adapterId || !source) throw new Error('Storage observations require adapterId and source provenance.');
    const observedAt = timestamp(snapshot.observedAt, now());
    const observed = Array.isArray(snapshot.devices) ? snapshot.devices : [];
    const fingerprints = new Set();
    for (const input of observed) {
      const device = upsertDevice(scope, adapterId, source, observedAt, input || {});
      fingerprints.add(device.stable_fingerprint);
      for (const volume of Array.isArray(input.volumes) ? input.volumes : []) upsertVolume(device.device_id, source, observedAt, volume || {});
    }
    if (snapshot.completeCoverage === true) markUnavailable(scope, adapterId, fingerprints);
    return list({ scope });
  }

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

  function locateTitles({ titleId = null, deviceId = null } = {}) {
    const requestedTitle = titleId == null || titleId === '' ? null : cleanText(titleId, '', 32).toUpperCase();
    const requestedDevice = deviceId == null || deviceId === '' ? null : Number(deviceId);
    const records = db.runQuery(`
      SELECT lc.id AS copy_id, t.title_id, t.name AS title_name, lc.relative_path,
             lc.last_seen_at AS copy_last_seen_at, lc.availability_state AS copy_availability_state,
             d.id AS device_id, d.stable_fingerprint, d.display_name, d.friendly_label,
             d.last_seen_at AS device_last_seen_at, d.availability_state AS device_availability_state,
             v.id AS volume_id, v.stable_volume_key, v.mount_path
        FROM local_copies lc
        JOIN titles t ON t.id = lc.title_id
        JOIN storage_volumes v ON v.id = lc.volume_id
        JOIN storage_devices d ON d.id = v.device_id
       ORDER BY COALESCE(d.friendly_label, d.display_name), t.name, lc.id
    `).filter(row => (!requestedTitle || row.title_id === requestedTitle) && (!requestedDevice || Number(row.device_id) === requestedDevice));
    return {
      generatedAt: now(),
      records: records.map(row => ({
        copyId: Number(row.copy_id),
        titleId: row.title_id,
        titleName: row.title_name || row.title_id,
        relativePath: row.relative_path,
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
      })),
    };
  }

  return Object.freeze({ list, observe, setFriendlyLabel, locateTitles });
}

module.exports = { createStorageInventoryService, capabilities };
