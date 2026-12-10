'use strict';

const { cleanTitleName, isPlaceholderTitleName } = require('../core/title-name');
const { createV3Repositories } = require('./v3-repositories');
const { persistStorageObservation } = require('./ps5-storage-observation');

const OBSERVED_STATE = new Set(['complete', 'partial', 'inaccessible']);

function normalizeScanRoot(rootPath) {
  return String(rootPath || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/g, '');
}

function normalizeScanTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function sortRootsBySpecificity(roots) {
  return roots
    .slice()
    .sort((a, b) => {
      const left = normalizeScanRoot(b).length;
      const right = normalizeScanRoot(a).length;
      return left !== right ? left - right : String(a).localeCompare(String(b));
    });
}

function inferRootForPath(gamePath, coverageRoots) {
  const normalized = normalizeScanRoot(gamePath);
  if (!normalized) return '';
  for (const candidate of sortRootsBySpecificity(coverageRoots)) {
    const normalizedCandidate = normalizeScanRoot(candidate);
    if (!normalizedCandidate) continue;
    if (normalized === normalizedCandidate || normalized.startsWith(`${normalizedCandidate}/`)) {
      return normalizedCandidate;
    }
  }
  return '';
}

function normalizeRootCoverage(rawCoverage = []) {
  const normalized = [];
  const seen = new Set();
  for (const row of rawCoverage) {
    if (!row) continue;
    const root = normalizeScanRoot(row.root || row.path || '');
    if (!root || seen.has(root)) continue;
    seen.add(root);
    normalized.push({
      root,
      coverage_state: String(row.coverage_state || row.state || 'unknown').toLowerCase(),
      observed_game_ids: Array.isArray(row.observed_game_ids) ? row.observed_game_ids.filter(Boolean).map(String) : [],
      observed_count: Number(row.observed_count ?? row.observed_games ?? 0),
      last_error: row.last_error || row.error || null,
    });
  }
  return normalized;
}

function sanitizeCoverageState(value) {
  const normalized = String(value || 'unknown').toLowerCase();
  return OBSERVED_STATE.has(normalized) ? normalized : 'unknown';
}

function toInteger(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function toText(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function quote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

function normalizeGameId(value) {
  return String(value || '').toUpperCase().trim();
}

function normalizeProvider(value, fallback = 'console') {
  return String(value || fallback).trim() || fallback;
}

function normalizeProfileId(value) {
  return String(value || '').trim() || 'legacy-console';
}

function firstRow(rows) {
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

function normaliseLocationPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/\/+/g, '/');
}

function deriveDeviceFingerprint(filePath) {
  const normalized = normaliseLocationPath(filePath);
  const trimmed = normalized.replace(/^\/+/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length) return 'legacy:unknown-device';
  return `legacy:${parts[0]}`;
}

function deriveVolumeKey(filePath) {
  const normalized = normaliseLocationPath(filePath);
  const trimmed = normalized.replace(/^\/+/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length) return 'legacy:unknown';
  return `legacy:${parts.slice(0, 2).join('/')}`;
}

function deriveRelativePath(filePath) {
  const normalized = normaliseLocationPath(filePath);
  const trimmed = normalized.replace(/^\/+/, '');
  const parts = trimmed.split('/').filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join('/') : trimmed || 'legacy-root';
}

function platformFromTitleId(titleId) {
  if (String(titleId).startsWith('CUSA')) return 'ps4';
  if (/^PPS[AB]/.test(String(titleId))) return 'ps5';
  return 'unknown';
}

function getOrCreateTitle(db, { titleId = '', title = '', contentId = '' }) {
  const normalized = toText(titleId, '').toUpperCase();
  const existing = firstRow(db.runQuery(`
    SELECT id, name FROM titles
    WHERE title_id = ${quote(normalized)}
    LIMIT 1
  `));
  if (existing?.id) {
    // A title first seen without metadata carries its ID as name; a later scan that read the
    // console's param.sfo/param.json fills it in. Names from any other source are kept.
    const scannedName = cleanTitleName(toText(title, ''));
    const currentName = toText(existing.name, '');
    if (!isPlaceholderTitleName(scannedName, normalized) && (!currentName || currentName.toUpperCase() === normalized)) {
      db.runMutatingSqlWithParams(`UPDATE titles SET name = @name, sort_name = @name, updated_at = datetime('now') WHERE id = @id`,
        { name: scannedName, id: toInteger(existing.id, 0) });
    }
    return toInteger(existing.id, 0);
  }
  // Legacy scans may discover managed homebrew IDs such as FAKE00000. Only
  // already-registered nonstandard IDs are accepted; scans cannot create an
  // arbitrary title outside the normal CUSA/PPSA namespaces.
  if (!/^(?:CUSA|PPS[AB])\d{5}$/i.test(normalized)) return 0;

  const displayName = cleanTitleName(toText(title, normalized)) || normalized;
  db.runMutatingSqlWithParams(`
    INSERT INTO titles (platform, title_id, content_id, name, sort_name, region, metadata_source)
    VALUES (@platform, @titleId, @contentId, @name, @sortName, @region, 'scan')
  `, {
    platform: platformFromTitleId(normalized),
    titleId: normalized,
    contentId: toText(contentId),
    name: displayName,
    sortName: displayName,
    region: 'unknown',
  });
  return toInteger(firstRow(db.runQuery('SELECT last_insert_rowid() AS id'))?.id, 0);
}

function getOrCreateStorageDevice(db, {
  scope = 'console',
  fingerprint = '',
  displayName = '',
  deviceType = null,
  availabilityState = 'available',
  seenAt,
}) {
  const normalizedScope = toText(scope, 'console');
  const normalizedFingerprint = toText(fingerprint, `legacy:missing-${Date.now()}`);
  const normalizedDisplay = toText(displayName, normalizedFingerprint);
  const normalizedType = toText(deviceType, normalizedScope === 'server' ? 'server' : 'console');
  const normalizedAvailability = toText(availabilityState, 'available');
  const lastSeen = toInteger(seenAt, Date.now());

  const existing = firstRow(db.runQuery(`
    SELECT id FROM storage_devices
    WHERE scope = ${quote(normalizedScope)} AND stable_fingerprint = ${quote(normalizedFingerprint)}
    LIMIT 1
  `));
  if (!existing?.id) {
    db.runMutatingSqlWithParams(`
      INSERT INTO storage_devices (
        scope, stable_fingerprint, display_name, device_type, availability_state, last_seen_at
      ) VALUES (
        @scope, @fingerprint, @displayName, @deviceType, @availabilityState, @lastSeen
      )
    `, {
      scope: normalizedScope,
      fingerprint: normalizedFingerprint,
      displayName: normalizedDisplay,
      deviceType: normalizedType,
      availabilityState: normalizedAvailability,
      lastSeen,
    });
    return toInteger(firstRow(db.runQuery('SELECT last_insert_rowid() AS id'))?.id, 0);
  }

  db.runMutatingSqlWithParams(`
    UPDATE storage_devices
       SET last_seen_at = @lastSeen,
           availability_state = @availabilityState,
           display_name = @displayName,
           device_type = @deviceType,
           updated_at = datetime('now')
     WHERE id = @id
  `, {
    lastSeen,
    availabilityState: normalizedAvailability,
    displayName: normalizedDisplay,
    deviceType: normalizedType,
    id: toInteger(existing.id),
  });
  return toInteger(existing.id, 0);
}

function getOrCreateStorageVolume(db, {
  deviceId,
  volumeKey = '',
  mountPath = null,
  availabilityState = 'available',
}) {
  const normalizedVolumeKey = toText(volumeKey, 'legacy:unknown');
  const existing = firstRow(db.runQuery(`
    SELECT id FROM storage_volumes
    WHERE device_id = ${toInteger(deviceId)}
      AND stable_volume_key = ${quote(normalizedVolumeKey)}
    LIMIT 1
  `));
  if (!existing?.id) {
    db.runMutatingSqlWithParams(`
      INSERT INTO storage_volumes (
        device_id, stable_volume_key, mount_path, can_copy, can_play, can_install, can_mount,
        availability_state
      ) VALUES (
        @deviceId, @volumeKey, @mountPath, 1, 1, 1, 1, @availabilityState
      )
    `, {
      deviceId: toInteger(deviceId),
      volumeKey: normalizedVolumeKey,
      mountPath: mountPath == null ? null : String(mountPath),
      availabilityState: toText(availabilityState, 'available'),
    });
    return toInteger(firstRow(db.runQuery('SELECT last_insert_rowid() AS id'))?.id, 0);
  }

  db.runMutatingSqlWithParams(`
    UPDATE storage_volumes
       SET mount_path = @mountPath,
           availability_state = @availabilityState,
           updated_at = datetime('now')
     WHERE id = @id
  `, {
    mountPath: mountPath == null ? null : String(mountPath),
    availabilityState: toText(availabilityState, 'available'),
    id: toInteger(existing.id),
  });
  return toInteger(existing.id, 0);
}

function createScanRun(db, {
  provider = 'console',
  consoleProfileId = null,
  startedAt = 0,
  completedAt = 0,
  observedCount = 0,
  requestedScope = null,
  outcome = 'completed',
}) {
  const observed = Math.max(0, toInteger(observedCount));
  const scopeProfileId = toText(consoleProfileId, null);
  db.runMutatingSqlWithParams(`
    INSERT INTO scan_runs (
      provider, console_profile_id, started_at, completed_at, outcome,
      requested_scope_json, observed_count
    ) VALUES (
      @provider, @consoleProfileId, @startedAt, @completedAt, @outcome,
      @requestedScope, @observedCount
    )
  `, {
    provider: toText(provider, 'console'),
    consoleProfileId: scopeProfileId,
    startedAt: toInteger(startedAt, Date.now()),
    completedAt: completedAt ? toInteger(completedAt, Date.now()) : null,
    outcome: toText(outcome, 'completed'),
    requestedScope: requestedScope == null ? null : JSON.stringify(requestedScope),
    observedCount: observed,
  });
  return toInteger(firstRow(db.runQuery('SELECT last_insert_rowid() AS id'))?.id, 0);
}

function upsertRootCoverage(db, {
  scanRunId,
  root,
  rootState = 'unknown',
  volumeId = null,
  observedCount = 0,
  errorCode = null,
}) {
  const normalizedRoot = normalizeScanRoot(root);
  if (!normalizedRoot || !toInteger(scanRunId)) return 0;
  const sanitizedState = sanitizeCoverageState(rootState);
  const coverage = Math.max(0, Number(observedCount) || 0);
  const rowCount = db.runMutatingSqlWithParams(`
    INSERT INTO scan_root_coverage (
      scan_run_id, root_key, volume_id, coverage_state, observed_count, error_code
    ) VALUES (
      @scanRunId, @root, @volumeId, @coverageState, @observedCount, @errorCode
    )
    ON CONFLICT(scan_run_id, root_key, volume_id) DO UPDATE SET
      coverage_state = excluded.coverage_state,
      observed_count = excluded.observed_count,
      error_code = excluded.error_code,
      updated_at = datetime('now')
  `, {
    scanRunId: toInteger(scanRunId),
    root: normalizedRoot,
    volumeId: volumeId == null ? null : toInteger(volumeId),
    coverageState: sanitizedState,
    observedCount: toInteger(coverage),
    errorCode: errorCode == null ? null : String(errorCode),
  });
  return toInteger(rowCount?.changes, 0);
}

function inferCoverageByRoot(volumeRoot, completeRoots) {
  const normalized = normalizeScanRoot(volumeRoot);
  return completeRoots.has(normalized) ? 'complete' : 'inaccessible';
}

let lastAppliedGeneration = 0;

function resetReconcilerForTests() {
  lastAppliedGeneration = 0;
}

function reconcileConsoleScan(db, scanResult = {}, options = {}) {
  if (!db || !scanResult || !Array.isArray(scanResult.games)) {
    return { applied: false, reason: 'invalid-scan-result', upserted: 0, cleared: 0 };
  }
  if (scanResult.storageChanged === true) return { applied:false,reason:'storage-changed-during-scan',upserted:0,cleared:0 };

  const provider = normalizeProvider(scanResult.provider, 'ftp');
  const consoleProfileId = normalizeProfileId(options.consoleProfileId || scanResult.consoleProfileId || options.profileId);
  const generation = Number(scanResult.generation || 0);
  if (generation && generation <= lastAppliedGeneration) {
    return { applied: false, reason: 'outdated-generation', upserted: 0, cleared: 0 };
  }
  lastAppliedGeneration = Math.max(lastAppliedGeneration, generation || lastAppliedGeneration + 1);

  const coverage = normalizeRootCoverage(scanResult.root_coverage || []);
  const completeRoots = new Set(
    coverage.filter(row => sanitizeCoverageState(row.coverage_state) === 'complete').map((row) => row.root),
  );
  const allRoots = coverage.map(row => row.root);
  const observedAt = normalizeScanTimestamp(scanResult.completed_at || scanResult.started_at) || Date.now();
  const requestTime = normalizeScanTimestamp(scanResult.started_at) || observedAt;

  const scanRunId = createScanRun(db, {
    provider,
    consoleProfileId,
    startedAt: requestTime,
    completedAt: observedAt,
    observedCount: Number(scanResult.count || 0),
    requestedScope: coverage,
    outcome: 'completed',
  });

  const repository = createV3Repositories(db);
  const { consoleInstalls } = repository;
  const observedInstallKeys = new Set();
  let upserted = 0;
  let cleared = 0;

  const scope = provider === 'local' ? 'local' : 'console';
  const bindStorage = scope === 'console' ? persistStorageObservation(db,scanResult.storageObservation,consoleProfileId) : () => null;

  for (const row of coverage) {
    const rawRoot = row.root || '';
    const state = sanitizeCoverageState(row.coverage_state || 'unknown');
    const mappedRoot = bindStorage(rawRoot);
    const volumeId = mappedRoot?.volumeId || getOrCreateStorageVolume(db, {
      deviceId: getOrCreateStorageDevice(db, {
        scope,
        fingerprint: deriveDeviceFingerprint(rawRoot),
        displayName: `Legacy ${deriveDeviceFingerprint(rawRoot)}`,
      }),
      volumeKey: deriveVolumeKey(rawRoot),
      mountPath: rawRoot || null,
      availabilityState: state === 'inaccessible' ? 'unavailable' : 'available',
    });
    upsertRootCoverage(db, {
      scanRunId,
      root: rawRoot,
      rootState: state,
      volumeId,
      observedCount: row.observed_count,
      errorCode: row.last_error || null,
    });
  }

  for (const game of scanResult.games || []) {
    if (!game || !game.game_id) continue;
    const normalizedGameId = normalizeGameId(game.game_id);
    const scanRoot = normalizeScanRoot(game.scan_root || inferRootForPath(game.ftp_path, allRoots));
    if (!scanRoot || !completeRoots.has(scanRoot) && !allRoots.length) {
      // Keep legacy behavior: no upsert if we cannot place the result in a known root.
      continue;
    }

    const rowTitleId = getOrCreateTitle(db, {
      titleId: normalizedGameId,
      title: game.title || normalizedGameId,
      contentId: game.content_id || '',
    });
    if (!rowTitleId) continue;

    const normalizedPath = normalizeScanRoot(game.storagePath || game.ftp_path || '');
    if (!normalizedPath) continue;
    const location = `legacy:${normalizedPath}`;
    const observedRoot = inferRootForPath(normalizedPath, allRoots) || scanRoot;
    const relativeKey = deriveRelativePath(normalizedPath);
    const backing = bindStorage(normalizedPath);
    const deviceId = backing?.deviceId || getOrCreateStorageDevice(db, {
      scope,
      fingerprint: deriveDeviceFingerprint(normalizedPath),
      displayName: `Legacy ${deriveDeviceFingerprint(normalizedPath)}`,
      availabilityState: inferCoverageByRoot(observedRoot, completeRoots) === 'complete' ? 'available' : 'unavailable',
      seenAt: observedAt,
    });
    const volumeId = backing?.volumeId || getOrCreateStorageVolume(db, {
      deviceId,
      volumeKey: deriveVolumeKey(normalizedPath),
      mountPath: normalizedPath,
      availabilityState: inferCoverageByRoot(observedRoot, completeRoots) === 'complete' ? 'available' : 'unavailable',
    });

    const install = consoleInstalls.upsertConsoleInstall({
      titleId: rowTitleId,
      volumeId,
      consoleProfileId,
      remoteLocationKey: location,
      installedVersion: toText(game.version, ''),
      installState: 'observed',
      versionSource: 'scan',
      evidenceConfidence: 'low',
      generation: observedAt,
      scanRunId,
      evidenceJson: JSON.stringify({
        root: observedRoot,
        path: location,
        relativePath: relativeKey,
        provider,
        runtimePath:game.ftp_path,
        storage:backing ? {identityKind:backing.identityKind,sourcePath:backing.sourcePath,mountFrom:backing.volume.mountFrom,mountPath:backing.volume.mountPath,
          observedAt:scanResult.storageObservation.observedAt,source:scanResult.storageObservation.contract} : null,
      }),
      compatibleContext: relativeKey,
    });
    if (install?.ok) upserted += 1;
    // A drive identified by itself supersedes the slot-only and path-only records of the same install:
    // those described this very title at this very path before Chimera could tell drives apart.
    if (install?.ok && backing) db.runMutatingSqlWithParams(`
      UPDATE console_installs SET install_state='stale',updated_at=datetime('now')
       WHERE title_id=@titleId AND console_profile_id=@profileId AND remote_location_key=@location AND volume_id!=@volumeId
         AND volume_id IN (SELECT v.id FROM storage_volumes v JOIN storage_devices d ON d.id=v.device_id
           WHERE (d.adapter_id IS NULL AND d.stable_fingerprint LIKE 'legacy:%')
              OR (@identified = 1 AND d.stable_fingerprint LIKE 'mount-slot:%'))`,
      {titleId:rowTitleId,profileId:consoleProfileId,location,volumeId,identified:backing.identityKind === 'mount-slot' ? 0 : 1});

    observedInstallKeys.add(`${rowTitleId}|${location}`);
  }

  const existingInstalls = (typeof db.runInternalQuery === 'function' ? db.runInternalQuery : db.runQuery)(`
    SELECT ci.id, ci.title_id, ci.volume_id, ci.remote_location_key, ci.last_seen_at, ci.install_state, d.adapter_id
    FROM console_installs ci
    JOIN storage_volumes v ON v.id=ci.volume_id JOIN storage_devices d ON d.id=v.device_id
    WHERE ci.console_profile_id = ${quote(consoleProfileId)}
  `);

  for (const install of existingInstalls) {
    const remotePath = String(install.remote_location_key || '').replace(/^legacy:/, '');
    const installRoot = inferRootForPath(remotePath, allRoots);
    if (!installRoot || !completeRoots.has(installRoot)) continue;
    // 2026-11-12 live: a game deleted on the PS5 stayed "installed" in the library. The console's own SSD
    // (/user/app, the sandbox mounts) is not a removable disk that could be swapped at a mount slot, so a
    // complete scan of that root is enough to call a missing title absent. Extended and USB storage keep
    // every identity check below.
    const internalStorage = remotePath.startsWith('/user/app/') || remotePath.startsWith('/mnt/sandbox/pfsmnt/');
    if (!internalStorage) {
      const currentStorage = bindStorage(remotePath);
      if (scanResult.storageReadAttempted && !currentStorage) continue;
      if (currentStorage && (currentStorage.identityKind === 'mount-slot' || currentStorage.volumeId !== toInteger(install.volume_id))) continue;
      // A missing helper/sensor observation cannot establish absence on a retained
      // identified disk merely because its former mount slot was scanned.
      if (!currentStorage && scanResult.storageObservation) continue;
      if (!currentStorage && install.adapter_id === 'ps5upload-readonly-storage') continue;
    }
    if (observedInstallKeys.has(`${toInteger(install.title_id)}|legacy:${remotePath}`)) continue;
    if (toInteger(install.last_seen_at) > observedAt) continue;
    if (String(install.install_state || '').toLowerCase() === 'absent') continue;

    db.runMutatingSqlWithParams(`
      UPDATE console_installs
         SET install_state = 'absent',
             last_confirmed_scan_run_id = @scanRunId,
             updated_at = datetime('now')
       WHERE id = @id
    `, {
      scanRunId,
      id: toInteger(install.id),
    });
    cleared += 1;
  }

  return {
    applied: true,
    upserted,
    cleared,
    scan_run_id: scanRunId,
    scope,
    count: Number(scanResult.count || 0),
  };
}

module.exports = {
  reconcileConsoleScan,
  normalizeScanRoot,
  normalizeRootCoverage,
  inferRootForPath,
  __resetForTests: resetReconcilerForTests,
};
