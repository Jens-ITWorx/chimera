'use strict';

function integer(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function text(value, fallback = '') {
  return value === null || value === undefined ? fallback : String(value);
}

function sqlText(value) { const quote = String.fromCharCode(39); return quote + String(value).replaceAll(quote, quote + quote) + quote; }

function parseJson(value, fallback = null) {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

function indexBy(rows, key) {
  return new Map((rows || []).map(row => [integer(row[key]), row]));
}

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows || []) {
    const id = integer(row[key]);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

function uniqueBy(rows, key) {
  const seen = new Set();
  return rows.filter(row => {
    const value = row[key];
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function sanitizeVolume(row) {
  return {
    id: integer(row.volume_id),
    stableVolumeKey: text(row.stable_volume_key),
    mountPath: text(row.mount_path),
    capacityBytes: integer(row.capacity_bytes),
    freeBytes: integer(row.free_bytes),
    spaceSeenAt: integer(row.space_seen_at),
    capacitySource: text(row.capacity_source),
    capabilitiesSource: text(row.capabilities_source),
    capabilitiesSeenAt: integer(row.capabilities_seen_at),
    capabilities: {
      play: Number(row.can_play || 0) === 1,
      install: Number(row.can_install || 0) === 1,
      copy: Number(row.can_copy || 0) === 1,
      mount: Number(row.can_mount || 0) === 1,
      readOnly: Number(row.read_only || 0) === 1,
    },
    filesystem: text(row.filesystem),
    availabilityState: text(row.volume_availability_state, 'unknown'),
  };
}

function sanitizeDevice(row) {
  return {
    id: integer(row.device_id),
    scope: text(row.device_scope, 'server'),
    consoleProfileId: text(row.device_console_profile_id),
    stableFingerprint: text(row.stable_fingerprint),
    displayName: text(row.friendly_label, text(row.display_name)),
    observedDisplayName: text(row.display_name),
    friendlyLabel: text(row.friendly_label),
    deviceType: text(row.device_type, 'unknown'),
    lastSeenAt: integer(row.device_last_seen_at),
    availabilityState: text(row.device_availability_state, 'unknown'),
  };
}

function sanitizeLocalCopy(row) {
  return {
    id: integer(row.copy_id), titleId: integer(row.title_id),
    relativePath: text(row.relative_path), copyType: text(row.copy_type, 'folder'),
    baseVersion: text(row.base_version), versionSource: text(row.version_source),
    sizeBytes: integer(row.size_bytes), inventoryHash: text(row.inventory_hash),
    hashAlgorithm: text(row.hash_algorithm), hashState: text(row.hash_state),
    integrityState: text(row.integrity_state), lastVerifiedAt: integer(row.last_verified_at),
    lastSeenAt: integer(row.copy_last_seen_at),
    availabilityState: text(row.copy_availability_state, 'unknown'),
    volume: sanitizeVolume(row), device: sanitizeDevice(row),
  };
}

function sanitizeConsoleInstall(row) {
  return {
    id: integer(row.install_id), titleId: integer(row.title_id),
    consoleProfileId: text(row.console_profile_id),
    remoteLocationKey: text(row.remote_location_key),
    installedVersion: text(row.installed_version), installState: text(row.install_state, 'unknown'),
    versionSource: text(row.install_version_source), versionObservedAt: integer(row.install_version_observed_at),
    versionConfidence: text(row.install_version_confidence, 'unknown'),
    versionCompatibleContext: text(row.install_version_compatible_context),
    versionEvidence: parseJson(row.install_version_evidence_json, null),
    mountState: text(row.mount_state), format: text(row.format),
    firstSeenAt: integer(row.first_seen_at), lastSeenAt: integer(row.install_last_seen_at),
    volume: sanitizeVolume(row), device: sanitizeDevice(row),
  };
}

function sanitizeAvailability(row, copies, installs) {
  const confirmed = row ? integer(row.confirmed_install_count) : installs.filter(item => item.installState === 'observed').length;
  const stale = row ? integer(row.stale_install_count) : installs.filter(item => item.installState === 'stale').length;
  const absent = row ? integer(row.absent_install_count) : installs.filter(item => item.installState === 'absent').length;
  const unavailable = row ? integer(row.device_unavailable_install_count) : installs.filter(item => item.installState === 'device_unavailable').length;
  return {
    state: text(row?.derived_state, confirmed ? 'installed' : copies.length ? 'copy_only' : 'unknown'),
    localCopyCount: row ? integer(row.local_copy_count) : copies.length,
    consoleInstallCount: row ? integer(row.console_install_count) : installs.length,
    confirmedInstallCount: confirmed, staleInstallCount: stale, absentInstallCount: absent,
    unavailableInstallCount: unavailable, missingDeviceCount: integer(row?.missing_device_count),
  };
}

function sanitizeProtection(row, copies) {
  const deviceCount = row ? integer(row.distinct_copy_device_count) : new Set(copies.map(copy => copy.device.id).filter(Boolean)).size;
  return {
    localCopyCount: row ? integer(row.local_copy_count) : copies.length,
    distinctDeviceCount: deviceCount,
    healthy: row ? Number(row.protection_healthy || 0) === 1 : deviceCount >= 2,
  };
}

function adaptTitleToLegacyGame(title) {
  return {
    ...title,
    installed: title.availability.confirmedInstallCount > 0 ? 1 : 0,
    backed_up: title.protection.localCopyCount > 0 ? 1 : 0,
    backup_count: integer(title.backup_count, title.protection.localCopyCount),
    backup_size: integer(title.backup_size),
  };
}

function createV3LibraryService(db) {
  if (!db || typeof db.runQuery !== 'function') throw new TypeError('A database read adapter is required.');

  function readRows(filter = {}) {
    const limit = Math.max(1, Math.min(200, integer(filter.limit, 100)));
    const offset = Math.max(0, Math.min(1_000_000, integer(filter.offset, integer(filter.page, 0) * limit)));
    const predicates = [];
    const search = text(filter.search).trim().slice(0, 160).toLocaleLowerCase();
    const platform = text(filter.platform).trim().toLowerCase();
    if (search) {
      const needle = sqlText(`%${search}%`);
      predicates.push(`LOWER(COALESCE(t.name,'') || ' ' || t.title_id || ' ' || COALESCE(g.prospero_name,'') || ' ' || COALESCE(g.prospero_publisher,'')) LIKE ${needle}`);
    }
    if (platform && platform !== 'all') predicates.push(`LOWER(t.platform) = ${sqlText(platform.slice(0, 24))}`);
    if (filter.installed !== undefined) predicates.push(`${filter.installed ? '' : 'NOT '}EXISTS (SELECT 1 FROM console_installs ci_filter WHERE ci_filter.title_id=t.id AND ci_filter.install_state='observed')`);
    if (filter.backed_up !== undefined) predicates.push(`${filter.backed_up ? '' : 'NOT '}EXISTS (SELECT 1 FROM local_copies lc_filter WHERE lc_filter.title_id=t.id AND lc_filter.availability_state!='absent')`);
    const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
    const total = integer(db.runQuery(`SELECT COUNT(*) AS total FROM titles t LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) ${where}`)?.[0]?.total);
    const titles = db.runQuery(`
      SELECT g.*, t.id AS v3_title_pk, t.platform AS v3_platform,
             t.title_id AS v3_external_title_id, t.content_id AS v3_content_id,
             t.name AS v3_name, t.sort_name AS v3_sort_name, t.region AS v3_region,
             t.metadata_json AS v3_metadata_json, t.metadata_source AS v3_metadata_source,
             t.metadata_seen_at AS v3_metadata_seen_at
        FROM titles t LEFT JOIN games g ON UPPER(g.game_id) = UPPER(t.title_id)
        ${where}
       ORDER BY COALESCE(NULLIF(t.sort_name, ''), NULLIF(t.name, ''), t.title_id) COLLATE NOCASE ASC, t.id ASC
       LIMIT ${limit} OFFSET ${offset}
    `);
    const titleIds = titles.map(row => integer(row.v3_title_pk)).filter(id => id > 0);
    if (!titleIds.length) return { titles, copies: [], installs: [], availability: [], protection: [], aggregates: [], total, limit, offset };
    const ids = titleIds.join(',');
    const externalIds = titles.map(row => text(row.v3_external_title_id || row.game_id).toUpperCase()).filter(Boolean).map(sqlText).join(',');
    const copies = db.runQuery(`
      SELECT lc.id AS copy_id, lc.title_id, lc.relative_path, lc.copy_type, lc.base_version,
             lc.version_source, lc.size_bytes, lc.inventory_hash, lc.hash_algorithm,
             lc.hash_state, lc.integrity_state, lc.last_verified_at,
             lc.last_seen_at AS copy_last_seen_at, lc.availability_state AS copy_availability_state,
             sv.id AS volume_id, sv.stable_volume_key, sv.mount_path, sv.capacity_bytes,
             sv.free_bytes, sv.space_seen_at, sv.capacity_source, sv.capabilities_source, sv.capabilities_seen_at, sv.can_play, sv.can_install, sv.can_copy,
             sv.can_mount, sv.read_only, sv.filesystem, sv.availability_state AS volume_availability_state,
             sd.id AS device_id, sd.scope AS device_scope, sd.console_profile_id AS device_console_profile_id,
             sd.stable_fingerprint, sd.display_name, sd.friendly_label, sd.device_type,
             sd.last_seen_at AS device_last_seen_at, sd.availability_state AS device_availability_state
        FROM local_copies lc JOIN storage_volumes sv ON sv.id=lc.volume_id JOIN storage_devices sd ON sd.id=sv.device_id
       WHERE lc.title_id IN (${ids}) ORDER BY lc.title_id, lc.id
    `);
    const installs = db.runQuery(`
      SELECT ci.id AS install_id, ci.title_id, ci.console_profile_id, ci.remote_location_key,
             ci.installed_version, ci.install_state, ci.mount_state, ci.format, ci.first_seen_at,
             ci.last_seen_at AS install_last_seen_at, ve.version_source AS install_version_source,
             ve.observed_at AS install_version_observed_at, ve.confidence AS install_version_confidence,
             ve.compatible_context AS install_version_compatible_context, ve.evidence_json AS install_version_evidence_json,
             sv.id AS volume_id, sv.stable_volume_key, sv.mount_path, sv.capacity_bytes,
             sv.free_bytes, sv.space_seen_at, sv.capacity_source, sv.capabilities_source, sv.capabilities_seen_at, sv.can_play, sv.can_install, sv.can_copy,
             sv.can_mount, sv.read_only, sv.filesystem, sv.availability_state AS volume_availability_state,
             sd.id AS device_id, sd.scope AS device_scope, sd.console_profile_id AS device_console_profile_id,
             sd.stable_fingerprint, sd.display_name, sd.friendly_label, sd.device_type,
             sd.last_seen_at AS device_last_seen_at, sd.availability_state AS device_availability_state
        FROM console_installs ci LEFT JOIN version_evidence ve ON ve.id=ci.version_evidence_id
        JOIN storage_volumes sv ON sv.id=ci.volume_id JOIN storage_devices sd ON sd.id=sv.device_id
       WHERE ci.title_id IN (${ids}) ORDER BY ci.title_id, ci.id
    `);
    const availability = db.runQuery(`SELECT * FROM v_title_availability WHERE title_id IN (${ids}) ORDER BY title_id`);
    const protection = db.runQuery(`SELECT * FROM v_protection_health WHERE title_id IN (${ids}) ORDER BY title_id`);
    const aggregates = externalIds ? db.runQuery(`
      SELECT g.game_id, COALESCE(b.backup_count,0) AS backup_count, COALESCE(b.backup_size,0) AS backup_size,
             COALESCE(b.backpork_count,0) AS backpork_count, f.firmware_labels, COALESCE(c.cheat_count,0) AS cheat_count
        FROM games g
        LEFT JOIN (SELECT game_id, SUM(CASE WHEN source='local' THEN 1 ELSE 0 END) backup_count, SUM(CASE WHEN source='local' THEN COALESCE(size,0) ELSE 0 END) backup_size, SUM(CASE WHEN source='backpork' THEN 1 ELSE 0 END) backpork_count FROM backups GROUP BY game_id) b ON b.game_id=g.game_id
        LEFT JOIN (SELECT game_id, GROUP_CONCAT(folder_name, ',') firmware_labels FROM game_firmware GROUP BY game_id) f ON f.game_id=g.game_id
        LEFT JOIN (SELECT cusa_id, COUNT(*) cheat_count FROM cheat_files GROUP BY cusa_id) c ON c.cusa_id=g.game_id
       WHERE UPPER(g.game_id) IN (${externalIds})
    `) : [];
    return { titles, copies, installs, availability, protection, aggregates, total, limit, offset };
  }
  function list(filter = {}) {
    const rows = readRows(filter);
    const copiesByTitle = groupBy(rows.copies, 'title_id');
    const installsByTitle = groupBy(rows.installs, 'title_id');
    const availabilityByTitle = indexBy(rows.availability, 'title_id');
    const protectionByTitle = indexBy(rows.protection, 'title_id');
    const aggregateByExternalId = new Map(rows.aggregates.map(row => [text(row.game_id).toUpperCase(), row]));
    let items = rows.titles.map(row => {
      const titlePk = integer(row.v3_title_pk);
      const externalTitleId = text(row.v3_external_title_id || row.game_id).toUpperCase();
      const localCopies = (copiesByTitle.get(titlePk) || []).map(sanitizeLocalCopy);
      const consoleInstalls = (installsByTitle.get(titlePk) || []).map(sanitizeConsoleInstall);
      const availability = sanitizeAvailability(availabilityByTitle.get(titlePk), localCopies, consoleInstalls);
      const protection = sanitizeProtection(protectionByTitle.get(titlePk), localCopies);
      const aggregate = aggregateByExternalId.get(externalTitleId) || {};
      const { installed: _legacyInstalled, backed_up: _legacyBackedUp, id: _legacyId, ...legacy } = row;
      return {
        ...legacy, id: titlePk, game_id: externalTitleId, externalTitleId,
        platform: text(row.v3_platform, 'unknown'),
        contentId: text(row.v3_content_id || row.content_id),
        content_id: text(row.content_id || row.v3_content_id),
        name: text(row.v3_name || row.prospero_name || row.title || externalTitleId),
        title: text(row.title || row.v3_name || externalTitleId),
        sortName: text(row.v3_sort_name || row.v3_name || externalTitleId),
        region: text(row.v3_region || row.prospero_region),
        metadata: { ...(parseJson(row.v3_metadata_json, {}) || {}),
          source: text(row.v3_metadata_source || row.metadata_source, 'unknown'),
          confidence: text(row.metadata_confidence, 'unknown'),
          seenAt: integer(row.v3_metadata_seen_at || row.prospero_fetched_at) },
        availability, protection, localCopies, consoleInstalls,
        volumes: uniqueBy([...localCopies, ...consoleInstalls].map(item => item.volume), 'id'),
        devices: uniqueBy([...localCopies, ...consoleInstalls].map(item => item.device), 'id'),
        backup_count: integer(aggregate.backup_count), backup_size: integer(aggregate.backup_size),
        backpork_count: integer(aggregate.backpork_count), firmware_labels: text(aggregate.firmware_labels),
        cheat_count: integer(aggregate.cheat_count),
      };
    });
    const { total, limit, offset } = rows;
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  return { list, listLegacyGames: filter => list(filter).items.map(adaptTitleToLegacyGame) };
}

module.exports = { createV3LibraryService, adaptTitleToLegacyGame };
