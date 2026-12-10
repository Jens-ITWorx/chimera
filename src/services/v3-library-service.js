'use strict';
const {INTERNAL_LIBRARY_CONTROL_IDS}=require('./ps5-fpkg-control-taxonomy');
const CONTROL_IDS_SQL=INTERNAL_LIBRARY_CONTROL_IDS.map(id=>`'${id}'`).join(',');

const { resolveConsoleLocation } = require('./console-location');
const { classifyLibraryTitle, gameOnlySql } = require('./library-title-classification');
const protectionPolicy = require('../../renderer/modules/protection-model');
const GAMES_ONLY = gameOnlySql({ id: 't.title_id', names: ['t.name', 'g.title', 'g.prospero_name'] });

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
    identityKind: text(row.device_identity_source).split(':').at(-1) || 'unknown',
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
    firmwareObservations: parseJson(row.firmware_observations_json),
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
  const confirmed = row ? integer(row.confirmed_install_count) : installs.filter(item => item.installState === 'observed' && isConnected(item)).length;
  const stale = row ? integer(row.stale_install_count) : installs.filter(item => item.installState === 'stale').length;
  const absent = row ? integer(row.absent_install_count) : installs.filter(item => item.installState === 'absent').length;
  const unavailable = row ? integer(row.device_unavailable_install_count) : installs.filter(item => item.installState === 'device_unavailable' || item.installState === 'observed' && !isConnected(item)).length;
  return {
    state: text(row?.derived_state, confirmed ? 'installed' : copies.length ? 'copy_only' : 'unknown'),
    localCopyCount: row ? integer(row.local_copy_count) : copies.length,
    consoleInstallCount: row ? integer(row.console_install_count) : installs.length,
    confirmedInstallCount: confirmed, staleInstallCount: stale, absentInstallCount: absent,
    unavailableInstallCount: unavailable, missingDeviceCount: integer(row?.missing_device_count),
  };
}

function sanitizeProtection(row, copies) {
  // The existing DOM-free UMD policy is shared with backup cards, so all views
  // require the same positive verification evidence rather than optimistic counts.
  const result = protectionPolicy.evaluate(copies.map((copy, index) => protectionPolicy.normalizeCopy({}, copy, index)));
  return {
    localCopyCount: row ? integer(row.local_copy_count) : copies.length,
    distinctDeviceCount: result.distinctDeviceCount,
    verifiedDeviceCount: result.verifiedDeviceCount,
    verifiedCopyCount: result.healthyCopyCount,
    unverifiedCopyCount: result.unverifiedCopyCount,
    healthy: result.healthy,
    status: result.status,
  };
}

function adaptTitleToLegacyGame(title) {
  return {
    ...title,
    installed: title.availability.confirmedInstallCount > 0 ? 1 : 0,
    backed_up: title.protection.localCopyCount > 0 ? 1 : 0,
    backup_count: integer(title.backup_count, title.protection.localCopyCount),
    backup_size: integer(title.backup_size),
    // The console's own icon stands in until online artwork has been fetched.
    prospero_icon_url: title.prospero_icon_url || text(title.metadata?.consoleIconUrl),
  };
}

const RETAINED_COPY_SQL = "availability_state NOT IN ('stale', 'missing', 'absent')";
// 2026-11-17: an external SSD that is unplugged keeps its games, but they are not installed on the console
// right now. An install only counts as installed while its drive is not known to be disconnected.
const CONNECTED_SQL = "COALESCE(d.availability_state, '') <> 'unavailable'";
// Uncorrelated, so SQLite evaluates it once per query instead of joining per install row.
const DISCONNECTED_VOLUMES_SQL = "(SELECT v_dc.id FROM storage_volumes v_dc JOIN storage_devices d_dc ON d_dc.id=v_dc.device_id WHERE d_dc.availability_state='unavailable')";
const isConnected = install => install?.device?.availabilityState !== 'unavailable';
// A title is gone when Chimera knew a copy or console install of it and none of them is left: every
// copy was found missing by a complete scan (stale/missing/absent; an unplugged drive is never
// marked so) and no console install remains except ones a console scan saw absent. Such a title is
// left out of the library; nothing is deleted, so it returns as soon as a scan finds it again. A
// title Chimera never had a copy or install of (catalogue, trophies) is not gone.
const NOT_GONE_SQL = [
  `(EXISTS (SELECT 1 FROM local_copies lc_k WHERE lc_k.title_id=t.id AND lc_k.${RETAINED_COPY_SQL})`,
  "OR EXISTS (SELECT 1 FROM console_installs ci_k WHERE ci_k.title_id=t.id AND ci_k.install_state<>'absent')",
  'OR (NOT EXISTS (SELECT 1 FROM local_copies lc_g WHERE lc_g.title_id=t.id) AND NOT EXISTS (SELECT 1 FROM console_installs ci_g WHERE ci_g.title_id=t.id)))',
].join(' ');

function pageAvailabilitySql(ids) {
  return `/* page-availability */
    WITH page AS (SELECT id FROM titles WHERE id IN (${ids}))
    SELECT t.id AS title_id, t.platform, t.title_id AS external_title_id, t.name,
      COALESCE(lc.copy_count, 0) AS local_copy_count,
      COALESCE(ci.install_count, 0) AS console_install_count,
      COALESCE(ci.confirmed_count, 0) AS confirmed_install_count,
      COALESCE(ci.stale_count, 0) AS stale_install_count,
      COALESCE(ci.absent_count, 0) AS absent_install_count,
      COALESCE(ci.unavailable_count, 0) AS device_unavailable_install_count,
      COALESCE(ci.missing_device_count, 0) AS missing_device_count,
      CASE
        WHEN COALESCE(ci.confirmed_count, 0) > 0 THEN 'installed'
        WHEN COALESCE(ci.stale_count, 0) > 0 THEN 'stale'
        WHEN COALESCE(ci.absent_count, 0) > 0 THEN 'absent'
        WHEN COALESCE(ci.unavailable_count, 0) > 0 THEN 'device_unavailable'
        WHEN COALESCE(ci.install_count, 0) > 0 THEN 'unknown_install_state'
        WHEN COALESCE(lc.copy_count, 0) > 0 THEN 'copy_only'
        ELSE 'unknown'
      END AS derived_state
    FROM titles t
    LEFT JOIN (SELECT title_id, COUNT(*) AS copy_count FROM local_copies
                WHERE title_id IN (SELECT id FROM page) AND ${RETAINED_COPY_SQL} GROUP BY title_id) lc ON lc.title_id = t.id
    LEFT JOIN (SELECT i.title_id, COUNT(*) AS install_count,
                 SUM(CASE WHEN i.install_state = 'observed' AND ${CONNECTED_SQL} THEN 1 ELSE 0 END) AS confirmed_count,
                 SUM(CASE WHEN i.install_state = 'stale' THEN 1 ELSE 0 END) AS stale_count,
                 SUM(CASE WHEN i.install_state = 'absent' THEN 1 ELSE 0 END) AS absent_count,
                 SUM(CASE WHEN i.install_state = 'device_unavailable' OR (i.install_state = 'observed' AND NOT ${CONNECTED_SQL}) THEN 1 ELSE 0 END) AS unavailable_count,
                 SUM(CASE WHEN d.availability_state = 'unavailable' THEN 1 ELSE 0 END) AS missing_device_count
                 FROM console_installs i
                 LEFT JOIN storage_volumes v ON v.id = i.volume_id
                 LEFT JOIN storage_devices d ON d.id = v.device_id
                WHERE i.title_id IN (SELECT id FROM page) GROUP BY i.title_id) ci ON ci.title_id = t.id
    WHERE t.id IN (SELECT id FROM page) ORDER BY t.id`;
}

function pageProtectionSql(ids) {
  return `/* page-protection */
    WITH page AS (SELECT id FROM titles WHERE id IN (${ids}))
    SELECT t.id AS title_id, t.title_id AS external_title_id, COALESCE(cp.local_copy_count, 0) AS local_copy_count
      FROM titles t
      LEFT JOIN (SELECT c.title_id, COUNT(*) AS local_copy_count FROM local_copies c
                   JOIN storage_volumes v ON v.id = c.volume_id
                  WHERE c.title_id IN (SELECT id FROM page) AND c.${RETAINED_COPY_SQL} GROUP BY c.title_id) cp ON cp.title_id = t.id
     WHERE t.id IN (SELECT id FROM page) ORDER BY t.id`;
}

function createV3LibraryService(db) {
  if (!db || typeof db.runQuery !== 'function') throw new TypeError('A database read adapter is required.');

  function readRows(filter = {}) {
    const limit = Math.max(1, Math.min(200, integer(filter.limit, 100)));
    const offset = Math.max(0, Math.min(1_000_000, integer(filter.offset, integer(filter.page, 0) * limit)));
    const diagnostics = filter.includeDiagnostics === true;
    const games = diagnostics ? `((${GAMES_ONLY}) OR t.title_id IN (${CONTROL_IDS_SQL}))` : GAMES_ONLY;
    const visible = [diagnostics ? '' : `t.title_id NOT IN (${CONTROL_IDS_SQL})`,
      filter.includeApplications === true ? '' : games, filter.includeGone === true ? '' : NOT_GONE_SQL].filter(Boolean);
    // An exact lookup by title identity still answers for a title that is gone.
    const predicates = visible.filter(predicate => filter.titlePk === undefined || predicate !== NOT_GONE_SQL);
    if (filter.titlePk !== undefined) {
      const titlePk = Number(filter.titlePk);
      if (!Number.isSafeInteger(titlePk) || titlePk < 1) throw new TypeError('Select an exact registered title identity.');
      predicates.push('t.id=' + titlePk);
    }
    const search = text(filter.search).trim().slice(0, 160).toLocaleLowerCase();
    const platform = text(filter.platform).trim().toLowerCase();
    if (search) {
      const needle = sqlText(`%${search}%`);
      predicates.push(`LOWER(COALESCE(t.name,'') || ' ' || t.title_id || ' ' || COALESCE(g.prospero_name,'') || ' ' || COALESCE(g.prospero_publisher,'')) LIKE ${needle}`);
    }
    if (platform && platform !== 'all') predicates.push(`LOWER(t.platform) = ${sqlText(platform.slice(0, 24))}`);
    if (filter.installed !== undefined) predicates.push(`${filter.installed ? '' : 'NOT '}EXISTS (SELECT 1 FROM console_installs ci_filter WHERE ci_filter.title_id=t.id AND ci_filter.install_state='observed' AND ci_filter.volume_id NOT IN ${DISCONNECTED_VOLUMES_SQL})`);
    if (filter.withLocalCopies === true) predicates.push('EXISTS (SELECT 1 FROM local_copies lc_records WHERE lc_records.title_id=t.id)');
    if (filter.backed_up !== undefined) predicates.push(`${filter.backed_up ? '' : 'NOT '}EXISTS (SELECT 1 FROM local_copies lc_filter LEFT JOIN storage_volumes sv_filter ON sv_filter.id=lc_filter.volume_id LEFT JOIN storage_devices sd_filter ON sd_filter.id=sv_filter.device_id WHERE lc_filter.title_id=t.id AND lc_filter.availability_state NOT IN ('stale','missing','absent') AND COALESCE(sd_filter.scope,'')<>'console')`);
    // Candidates for "Ready for .pkg": a PS5 title with an available folder copy off the console and no
    // package yet. Read from the database only; the per-title disk check runs when the user acts.
    if (filter.convertible === true) predicates.push(`LOWER(t.platform)='ps5'
      AND EXISTS (SELECT 1 FROM local_copies lc_cv JOIN storage_volumes sv_cv ON sv_cv.id=lc_cv.volume_id JOIN storage_devices sd_cv ON sd_cv.id=sv_cv.device_id
        WHERE lc_cv.title_id=t.id AND lc_cv.copy_type='folder' AND COALESCE(sd_cv.scope,'')<>'console'
          AND lc_cv.availability_state NOT IN ('stale','missing','absent') AND COALESCE(sv_cv.availability_state,'') NOT IN ('stale','missing','absent'))
      AND NOT EXISTS (SELECT 1 FROM local_copies lc_pk JOIN storage_volumes sv_pk ON sv_pk.id=lc_pk.volume_id
        JOIN storage_devices sd_pk ON sd_pk.id=sv_pk.device_id
        WHERE lc_pk.title_id=t.id AND lc_pk.${RETAINED_COPY_SQL}
          AND COALESCE(sv_pk.availability_state,'') NOT IN ('stale','missing','absent','unavailable')
          AND COALESCE(sd_pk.availability_state,'') NOT IN ('stale','missing','absent','unavailable')
          AND COALESCE(sd_pk.scope,'')<>'console'
          AND (lc_pk.copy_type='package-set' OR (lc_pk.copy_type='archive' AND LOWER(lc_pk.relative_path) LIKE '%.pkg')))`);
    if (filter.firmware && filter.firmware !== 'all') predicates.push(`EXISTS (SELECT 1 FROM game_firmware fw_filter WHERE UPPER(fw_filter.game_id)=UPPER(t.title_id) AND fw_filter.folder_name=${sqlText(text(filter.firmware).slice(0, 160))})`);
    // from: a single letter; the list then starts at the first title whose name begins with it or later.
    const from = text(filter.from).trim().toUpperCase();
    if (/^[A-Z]$/.test(from)) predicates.push(`COALESCE(NULLIF(t.sort_name, ''), NULLIF(t.name, ''), t.title_id) >= ${sqlText(from)} COLLATE NOCASE`);
    const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
    const visibleWhere = visible.length ? `WHERE ${visible.join(' AND ')}` : '';
    const platformRows = filter.includeCounts === true
      ? db.runQuery(`SELECT t.platform, COUNT(*) AS count FROM titles t LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) ${visibleWhere} GROUP BY t.platform`)
      : null;
    const total = platformRows && where === visibleWhere
      ? platformRows.reduce((sum, row) => sum + integer(row.count), 0)
      : integer(db.runQuery(`SELECT COUNT(*) AS total FROM titles t LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) ${where}`)?.[0]?.total);
    const sorts = { title: "COALESCE(NULLIF(t.sort_name, ''), NULLIF(t.name, ''), t.title_id) COLLATE NOCASE", game_id: 't.title_id', size: 'COALESCE(g.size,0)', version: "(SELECT ci_sort.installed_version FROM console_installs ci_sort WHERE ci_sort.title_id=t.id AND ci_sort.install_state='observed' ORDER BY ci_sort.last_seen_at DESC, ci_sort.id DESC LIMIT 1)", backup_size: "COALESCE((SELECT SUM(sc.size_bytes) FROM local_copies sc WHERE sc.title_id=t.id AND sc.availability_state NOT IN ('stale','missing','absent')),0)", backup_count: "(SELECT COUNT(*) FROM local_copies sc WHERE sc.title_id=t.id AND sc.availability_state NOT IN ('stale','missing','absent'))" };
    const order = sorts[filter.sort] || sorts.title;
    const direction = filter.direction === 'desc' ? 'DESC' : 'ASC';
    const collation = order === sorts.title ? 'COLLATE NOCASE' : '';
    const titles = db.runQuery(`
      WITH page AS MATERIALIZED (
        SELECT t.id AS title_pk, g.rowid AS legacy_pk, ${order} AS sort_key
          FROM titles t LEFT JOIN games g ON UPPER(g.game_id) = UPPER(t.title_id)
          ${where}
         ORDER BY sort_key ${collation} ${direction}, t.id ${direction}
         LIMIT ${limit} OFFSET ${offset}
      )
      SELECT g.*, t.id AS v3_title_pk, t.platform AS v3_platform,
             t.title_id AS v3_external_title_id, t.content_id AS v3_content_id,
             t.name AS v3_name, t.sort_name AS v3_sort_name, t.region AS v3_region,
             t.metadata_json AS v3_metadata_json, t.metadata_source AS v3_metadata_source,
             t.metadata_seen_at AS v3_metadata_seen_at
        FROM page JOIN titles t ON t.id=page.title_pk LEFT JOIN games g ON g.rowid=page.legacy_pk
       ORDER BY page.sort_key ${collation} ${direction}, page.title_pk ${direction}, page.legacy_pk
    `);
    const titleIds = titles.map(row => integer(row.v3_title_pk)).filter(id => id > 0);
    if (!titleIds.length) return { titles, copies: [], installs: [], availability: [], protection: [], aggregates: [], total, limit, offset, platformRows };
    const ids = titleIds.join(',');
    const externalIds = titles.map(row => text(row.v3_external_title_id || row.game_id).toUpperCase()).filter(Boolean).map(sqlText).join(',');
    // Aggregate only the page's actual legacy keys; these may be lowercase even
    // when the catalogue title ID is uppercase. Filter before GROUP BY.
    const legacyIds = titles.map(row => text(row.game_id)).filter(Boolean).map(sqlText).join(',') || 'NULL';
    const copies = db.runQuery(`
      SELECT lc.id AS copy_id, lc.title_id, lc.relative_path, lc.copy_type, lc.base_version,
             lc.version_source, lc.size_bytes, lc.inventory_hash, lc.hash_algorithm,
             lc.hash_state, lc.integrity_state, lc.last_verified_at, lc.firmware_observations_json,
             lc.last_seen_at AS copy_last_seen_at, lc.availability_state AS copy_availability_state,
             sv.id AS volume_id, sv.stable_volume_key, sv.mount_path, sv.capacity_bytes,
             sv.free_bytes, sv.space_seen_at, sv.capacity_source, sv.capabilities_source, sv.capabilities_seen_at, sv.can_play, sv.can_install, sv.can_copy,
             sv.can_mount, sv.read_only, sv.filesystem, sv.availability_state AS volume_availability_state,
             sd.id AS device_id, sd.scope AS device_scope, sd.console_profile_id AS device_console_profile_id,
             sd.stable_fingerprint, sd.display_name, sd.friendly_label, sd.device_type, sd.identity_source AS device_identity_source,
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
             sd.stable_fingerprint, sd.display_name, sd.friendly_label, sd.device_type, sd.identity_source AS device_identity_source,
             sd.last_seen_at AS device_last_seen_at, sd.availability_state AS device_availability_state
        FROM console_installs ci LEFT JOIN version_evidence ve ON ve.id=ci.version_evidence_id
        JOIN storage_volumes sv ON sv.id=ci.volume_id JOIN storage_devices sd ON sd.id=sv.device_id
       WHERE ci.title_id IN (${ids}) ORDER BY ci.title_id, ci.id
    `);
    // Same columns and rules as v_title_availability and v_protection_health (migrations 0022/0023),
    // grouped over this page's titles only. SQLite does not push the IN filter into the views'
    // GROUP BY subqueries, so reading the views aggregated the whole copy and install tables per page.
    const availability = db.runQuery(pageAvailabilitySql(ids));
    const protection = db.runQuery(pageProtectionSql(ids));
    const aggregates = externalIds ? db.runQuery(`
      SELECT g.game_id, COALESCE(b.backup_count,0) AS backup_count, COALESCE(b.backup_size,0) AS backup_size,
             COALESCE(b.backpork_count,0) AS backpork_count, f.firmware_labels, COALESCE(c.cheat_count,0) AS cheat_count
        FROM games g
        LEFT JOIN (SELECT game_id, SUM(CASE WHEN source='local' THEN 1 ELSE 0 END) backup_count, SUM(CASE WHEN source='local' THEN COALESCE(size,0) ELSE 0 END) backup_size, SUM(CASE WHEN source='backpork' THEN 1 ELSE 0 END) backpork_count FROM backups WHERE game_id IN (${legacyIds}) GROUP BY game_id) b ON b.game_id=g.game_id
        LEFT JOIN (SELECT game_id, GROUP_CONCAT(folder_name, ',') firmware_labels FROM game_firmware WHERE game_id IN (${legacyIds}) GROUP BY game_id) f ON f.game_id=g.game_id
        LEFT JOIN (SELECT cusa_id, COUNT(*) cheat_count FROM cheat_files WHERE cusa_id IN (${legacyIds}) GROUP BY cusa_id) c ON c.cusa_id=g.game_id
       WHERE g.game_id IN (${legacyIds})
    `) : [];
    return { titles, copies, installs, availability, protection, aggregates, total, limit, offset, platformRows };
  }
  function list(filter = {}) {
    const rows = readRows(filter);
    const copiesByTitle = groupBy(rows.copies, 'title_id');
    const installsByTitle = groupBy(rows.installs, 'title_id');
    const availabilityByTitle = indexBy(rows.availability, 'title_id');
    const protectionByTitle = indexBy(rows.protection, 'title_id');
    const aggregateByExternalId = new Map(rows.aggregates.map(row => [text(row.game_id).toUpperCase(), row]));
    const activeProfileId = rows.titles.length ? db.activeConsoleProfile?.() || null : null;
    let items = rows.titles.map(row => {
      const titlePk = integer(row.v3_title_pk);
      const externalTitleId = text(row.v3_external_title_id || row.game_id).toUpperCase();
      const localCopies = (copiesByTitle.get(titlePk) || []).map(sanitizeLocalCopy);
      const consoleInstalls = (installsByTitle.get(titlePk) || []).map(sanitizeConsoleInstall);
      const availability = sanitizeAvailability(availabilityByTitle.get(titlePk), localCopies, consoleInstalls);
      const protection = sanitizeProtection(protectionByTitle.get(titlePk), localCopies);
      const aggregate = aggregateByExternalId.get(externalTitleId) || {};
      const { installed: _legacyInstalled, backed_up: _legacyBackedUp, id: _legacyId, ...legacyRow } = row;
      // The raw v3_* join columns are read into the fields below; sending them as well doubled the
      // metadata in every card (once as a JSON string, once parsed). Nothing outside this file reads them.
      const legacy = Object.fromEntries(Object.entries(legacyRow).filter(([key]) => !key.startsWith('v3_')));
      const artwork = parseJson(row.v3_metadata_json, {}) || {};
      return {
        ...legacy, id: titlePk, game_id: externalTitleId, externalTitleId,
        classification: classifyLibraryTitle({ game_id: externalTitleId, name: row.v3_name, title: row.title, prospero_name: row.prospero_name }),
        prospero_icon_url: row.prospero_icon_url || artwork.localIconUrl || artwork.consoleIconUrl || '',
        prospero_cover_url: (['launchbox-box-front-v1', 'launchbox-community-box-front-v1'].includes(row.cover_source) ? row.prospero_cover_url : '') || artwork.localCoverUrl || '',
        prospero_banner_url: row.prospero_banner_url || artwork.localBannerUrl || '',
        platform: text(row.v3_platform, 'unknown'),
        contentId: text(row.v3_content_id || row.content_id),
        content_id: text(row.content_id || row.v3_content_id),
        name: text(row.v3_name || row.prospero_name || row.title || externalTitleId),
        title: text(row.title || row.v3_name || externalTitleId),
        sortName: text(row.v3_sort_name || row.v3_name || externalTitleId),
        region: text(row.v3_region || row.prospero_region),
        metadata: { ...artwork,
          source: text(row.v3_metadata_source || row.metadata_source, 'unknown'),
          confidence: text(row.metadata_confidence, 'unknown'),
          seenAt: integer(row.v3_metadata_seen_at || row.prospero_fetched_at) },
        ftp_path: resolveConsoleLocation({
          gameId: externalTitleId,
          installs: consoleInstalls.map(install => ({ id: install.id, key: install.remoteLocationKey, state: install.installState, lastSeenAt: install.lastSeenAt, profileId: install.consoleProfileId })),
          saved: text(row.ftp_path),
          activeProfileId,
        }) || '',
        availability, protection, localCopies, consoleInstalls,
        volumes: uniqueBy([...localCopies, ...consoleInstalls].map(item => item.volume), 'id'),
        devices: uniqueBy([...localCopies, ...consoleInstalls].map(item => item.device), 'id'),
        backup_count: integer(aggregate.backup_count), backup_size: integer(aggregate.backup_size),
        backpork_count: integer(aggregate.backpork_count), firmware_labels: text(aggregate.firmware_labels),
        cheat_count: integer(aggregate.cheat_count),
      };
    });
    const { total, limit, offset } = rows;
    const packet = { items, total, limit, offset, hasMore: offset + items.length < total };
    if (filter.includeCounts === true) {
      packet.platformCounts = { all: 0, ps4: 0, ps5: 0, unknown: 0 };
      for (const row of rows.platformRows) {
        const key = ['ps4', 'ps5'].includes(row.platform) ? row.platform : 'unknown';
        packet.platformCounts[key] += integer(row.count); packet.platformCounts.all += integer(row.count);
      }
    }
    return packet;
  }

  return { list, listLegacyGames: filter => list(filter).items.map(adaptTitleToLegacyGame) };
}

module.exports = { createV3LibraryService, adaptTitleToLegacyGame, pageAvailabilitySql, pageProtectionSql, NOT_GONE_SQL };
