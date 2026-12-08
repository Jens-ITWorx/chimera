'use strict';

const fs = require('fs');
const path = require('path');

const { createV3Repositories } = require('./v3-repositories');

const GAME_ID = /((?:CUSA|PPSA)\d{5})/i;
const NESTED_SCAN_DEPTH = 6;
const NESTED_SCAN_ENTRIES = 4096;
const NFO_SCAN_FILES = 16;
const NFO_SCAN_BYTES = 2 * 1024 * 1024;
const CONTAINER_SCAN_FILES = 8;
const PKG_HEADER_SCAN_BYTES = 16 * 1024 * 1024;
const ZIP_DIRECTORY_SCAN_BYTES = 16 * 1024 * 1024;

function gameIdFrom(value) {
  return String(value || '').match(GAME_ID)?.[1]?.toUpperCase() || '';
}

function copyTypeFromPath(filePath, isDirectory) {
  if (isDirectory) return 'folder';
  const extension = path.extname(String(filePath || '')).toLowerCase();
  if (extension === '.pkg' || extension === '.zip' || extension === '.7z' || extension === '.rar') return 'archive';
  if (extension === '.img' || extension === '.bin') return 'image';
  return 'unknown';
}

async function gameIdFromContainerFile(filePath, extension = path.extname(filePath).toLowerCase()) {
  const maximum = extension === '.pkg' ? PKG_HEADER_SCAN_BYTES
    : extension === '.zip' ? ZIP_DIRECTORY_SCAN_BYTES : 0;
  if (!maximum) return '';
  let handle;
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile() || !stat.size) return '';
    const length = Math.min(stat.size, maximum);
    const position = extension === '.zip' ? Math.max(0, stat.size - length) : 0;
    const buffer = Buffer.allocUnsafe(length);
    handle = await fs.promises.open(filePath, 'r');
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return gameIdFrom(buffer.subarray(0, bytesRead).toString('latin1'));
  } catch (_) {
    return '';
  } finally {
    try { await handle?.close(); } catch (_) {}
  }
}

async function discoverGameId(fullPath, isDirectory, displayName = path.basename(fullPath)) {
  const direct = gameIdFrom(displayName);
  if (direct || !isDirectory) return direct;

  const queue = [{ directory: fullPath, depth: 0 }];
  let inspected = 0;
  let nfoFilesRead = 0;
  let containerFilesRead = 0;
  while (queue.length && inspected < NESTED_SCAN_ENTRIES) {
    const current = queue.shift();
    let entries;
    try { entries = await fs.promises.readdir(current.directory, { withFileTypes: true }); }
    catch (_) { continue; }
    for (const entry of entries) {
      if (++inspected > NESTED_SCAN_ENTRIES) break;
      const nestedId = gameIdFrom(entry.name);
      if (nestedId) return nestedId;

      const nestedPath = path.join(current.directory, entry.name);
      if (entry.isDirectory() && current.depth + 1 < NESTED_SCAN_DEPTH) {
        queue.push({ directory: nestedPath, depth: current.depth + 1 });
        continue;
      }

      if (entry.isFile() && nfoFilesRead < NFO_SCAN_FILES && path.extname(entry.name).toLowerCase() === '.nfo') {
        try {
          const stat = await fs.promises.stat(nestedPath);
          if (!stat.size || stat.size > NFO_SCAN_BYTES) continue;
          nfoFilesRead++;
          const nfoId = gameIdFrom((await fs.promises.readFile(nestedPath)).toString('latin1'));
          if (nfoId) return nfoId;
        } catch (_) {}
      } else if (entry.isFile() && containerFilesRead < CONTAINER_SCAN_FILES && ['.pkg', '.zip'].includes(path.extname(entry.name).toLowerCase())) {
        containerFilesRead++;
        const embeddedId = await gameIdFromContainerFile(nestedPath);
        if (embeddedId) return embeddedId;
      }
    }
  }
  return '';
}

function parseSfo(buffer) {
  const result = { title: '', game_id: '', version: '', content_id: '', category: '' };
  try {
    if (buffer.length < 20 || buffer.readUInt32LE(0) !== 0x46535000) return result;
    const keyOffset = buffer.readUInt32LE(8);
    const dataOffset = buffer.readUInt32LE(12);
    const count = Math.min(buffer.readUInt32LE(16), 512);
    for (let index = 0; index < count; index++) {
      const entry = 20 + index * 16;
      if (entry + 16 > buffer.length) break;
      const keyRelative = buffer.readUInt16LE(entry);
      const format = buffer.readUInt16LE(entry + 2);
      const dataLength = buffer.readUInt32LE(entry + 4);
      const dataRelative = buffer.readUInt32LE(entry + 12);
      let keyEnd = keyOffset + keyRelative;
      while (keyEnd < buffer.length && buffer[keyEnd] !== 0) keyEnd++;
      const key = buffer.subarray(keyOffset + keyRelative, keyEnd).toString('utf8');
      const start = dataOffset + dataRelative;
      if (start >= buffer.length) continue;
      let value = '';
      if (format === 0x0204 || format === 0x0004) value = buffer.subarray(start, Math.min(buffer.length, start + dataLength)).toString('utf8').replace(/\0/g, '').trim();
      else if (format === 0x0404 && start + 4 <= buffer.length) value = String(buffer.readUInt32LE(start));
      if (key === 'TITLE') result.title = value;
      if (key === 'TITLE_ID') result.game_id = value;
      if (key === 'VERSION' || key === 'APP_VER') result.version = value;
      if (key === 'CONTENT_ID') result.content_id = value;
      if (key === 'CATEGORY') result.category = value;
    }
  } catch (_) {}
  return result;
}

async function readBoundedMetadata(root, candidate) {
  const relative = path.relative(root, candidate);
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    if ((await fs.promises.lstat(current)).isSymbolicLink()) throw new Error('Linked metadata is not followed.');
  }
  const stat = await fs.promises.lstat(candidate);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Metadata exceeds the supported bound.');
  return fs.promises.readFile(candidate);
}

async function readLocalMetadata(fullPath, isDirectory, directOnly = false) {
  if (!isDirectory) return null;
  for (const relative of ['sce_sys/param.json', 'param.json', 'Image0/sce_sys/param.json']) {
    const candidate = path.join(fullPath, relative);
    try {
      const param = JSON.parse((await readBoundedMetadata(fullPath, candidate)).toString('utf8'));
      const gameId = String(param.titleId || '').toUpperCase();
      if (!/^PPSA\d{5}$/.test(gameId)) continue;
      const localized = param.localizedParameters?.[param.localizedParameters?.defaultLanguage || param.defaultLanguage]
        || Object.values(param.localizedParameters || {}).find(value => typeof value?.titleName === 'string');
      return { game_id: gameId, title: String(localized?.titleName || param.titleName || path.basename(fullPath)), content_id: String(param.contentId || ''), version: String(param.contentVersion || ''), param_path: candidate, artwork_dir: path.dirname(candidate) };
    } catch (_) {}
  }
  const candidates = [
    path.join(fullPath, 'sce_sys', 'param.sfo'),
    path.join(fullPath, 'param.sfo'),
    path.join(fullPath, 'Image0', 'sce_sys', 'param.sfo'),
  ];
  for (const candidate of candidates) {
    try {
      return { ...parseSfo(await readBoundedMetadata(fullPath, candidate)), sfo_path: candidate, artwork_dir: path.dirname(candidate) };
    } catch (_) {}
  }
  if (directOnly) return null;
  try {
    const children = await fs.promises.readdir(fullPath, { withFileTypes: true });
    for (const child of children.slice(0, 64)) {
      if (!child.isDirectory()) continue;
      for (const relative of [path.join('sce_sys', 'param.sfo'), 'param.sfo']) {
        const candidate = path.join(fullPath, child.name, relative);
        try {
          return { ...parseSfo(await readBoundedMetadata(fullPath, candidate)), sfo_path: candidate, artwork_dir: path.dirname(candidate) };
        } catch (_) {}
      }
    }
  } catch (_) {}
  return null;
}

async function collectLibraryCandidates(root, rootEntry) {
  const candidates = [];
  let visited = 0;
  const visit = async (directory, depth) => {
    if (depth > 8 || ++visited > 10000) { rootEntry.coverage_state = 'partial'; return; }
    let entries;
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
    catch (_) { rootEntry.coverage_state = 'partial'; return; }
    for (const entry of entries) {
      if (++visited > 10000) { rootEntry.coverage_state = 'partial'; break; }
      if (entry.isSymbolicLink()) { rootEntry.coverage_state = 'partial'; continue; }
      if (!entry.isDirectory() && !entry.isFile()) continue;
      const fullPath = path.join(directory, entry.name);
      const metadata = await readLocalMetadata(fullPath, entry.isDirectory(), true);
      if (metadata?.game_id && gameIdFrom(entry.name) && gameIdFrom(entry.name) !== metadata.game_id) {
        rootEntry.coverage_state = 'partial';
        continue;
      }
      const directId = gameIdFrom(entry.name) || gameIdFrom(metadata?.game_id);
      if (directId || !entry.isDirectory()) { candidates.push({ entry, fullPath, metadata }); continue; }
      let children;
      try { children = await fs.promises.readdir(fullPath, { withFileTypes: true }); }
      catch (_) { rootEntry.coverage_state = 'partial'; continue; }
      // A release's payload files are one backup, not one copy per archive part.
      if (children.some(child => child.isFile() && /\.(nfo|pkg|rar|zip|7z|iso)$/i.test(child.name))
        || children.some(child => child.isDirectory() && /^archives$/i.test(child.name))) {
        candidates.push({ entry, fullPath, metadata });
        continue;
      }
      const before = candidates.length;
      await visit(fullPath, depth + 1);
      // Keep legacy leaf release/NFO discovery without assigning a category its first child's ID.
      if (candidates.length === before && rootEntry.coverage_state === 'complete') candidates.push({ entry, fullPath, metadata });
    }
  };
  await visit(root, 0);
  return candidates;
}

function cacheLocalArtwork({ metadata, gameId, cacheDir }) {
  if (!metadata?.artwork_dir || !cacheDir) return Promise.resolve({});
  const destination = path.join(cacheDir, 'game-metadata', gameId);
  const candidates = {
    icon: ['icon0.png', 'icon0.jpg', 'icon0.webp'],
    banner: ['pic0.png', 'pic1.png', 'pic0.jpg', 'pic1.jpg'],
    cover: ['cover.png', 'cover.jpg', 'cover.webp', 'boxart.png', 'boxart.jpg', 'boxart.webp'],
  };
  const result = {};
  let readQueue = Promise.resolve();
  for (const [kind, names] of Object.entries(candidates)) {
    readQueue = readQueue.then(async () => {
      for (const name of names) {
        const source = path.join(metadata.artwork_dir, name);
        try {
          const stat = await fs.promises.stat(source);
          if (!stat.isFile() || !stat.size || stat.size > 8 * 1024 * 1024) continue;
          const buffer = await fs.promises.readFile(source);
          const extension = localImageExtension(buffer);
          if (!extension) continue;
          await fs.promises.mkdir(destination, { recursive: true });
          const filename = `local-${kind}.${extension}`;
          await fs.promises.writeFile(path.join(destination, filename), buffer, { mode: 0o644 });
          result[kind] = `/pork-cache/game-metadata/${encodeURIComponent(gameId)}/${filename}`;
          break;
        } catch (_) {}
      }
    });
  }
  return readQueue.then(() => result);
}

function localImageExtension(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return '';
}

async function directorySize(root, deadline = Number.POSITIVE_INFINITY) {
  let total = 0;
  try {
    for (const entry of await fs.promises.readdir(root, { withFileTypes: true })) {
      if (Date.now() >= deadline) break;
      const fullPath = path.join(root, entry.name);
      if (entry.isDirectory()) total += await directorySize(fullPath, deadline);
      else if (entry.isFile()) {
        try { total += (await fs.promises.stat(fullPath)).size; } catch (_) {}
      }
    }
  } catch (_) {}
  return total;
}

function toInteger(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function quote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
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

function getOrCreateTitle(db, { gameId = '', title = '', contentId = '' }) {
  const normalized = String(gameId || '').toUpperCase().trim();
  if (!/^(?:CUSA|PPSA)\d{5}$/i.test(normalized)) return 0;
  const existing = firstRow(db.runQuery(`
    SELECT id FROM titles
    WHERE title_id = ${quote(normalized)}
    LIMIT 1
  `));
  if (existing?.id) return toInteger(existing.id, 0);
  const name = String(title || normalized || 'Unknown Title');
  const platform = normalized.startsWith('CUSA') ? 'ps4' : 'ps5';
  db.runMutatingSqlWithParams(`
    INSERT INTO titles (platform, title_id, content_id, name, sort_name, region, metadata_source)
    VALUES (@platform, @titleId, @contentId, @name, @sortName, @region, 'scan')
  `, {
    platform,
    titleId: normalized,
    contentId: String(contentId || ''),
    name,
    sortName: name,
    region: 'unknown',
  });
  return toInteger(firstRow(db.runQuery('SELECT last_insert_rowid() AS id'))?.id, 0);
}

function getOrCreateStorageDevice(db, {
  fingerprint = '',
  displayName = '',
  deviceType = 'server',
  availabilityState = 'available',
  seenAt = Date.now(),
}) {
  const normalizedFingerprint = String(fingerprint || `legacy:missing-${Date.now()}`);
  const existing = firstRow(db.runQuery(`
    SELECT id FROM storage_devices
    WHERE scope = 'server' AND stable_fingerprint = ${quote(normalizedFingerprint)}
    LIMIT 1
  `));
  if (!existing?.id) {
    db.runMutatingSqlWithParams(`
      INSERT INTO storage_devices (
        scope, stable_fingerprint, display_name, device_type, availability_state, last_seen_at
      ) VALUES (
        'server', @fingerprint, @displayName, @deviceType, @availabilityState, @seenAt
      )
    `, {
      fingerprint: normalizedFingerprint,
      displayName: String(displayName || normalizedFingerprint),
      deviceType,
      availabilityState: String(availabilityState || 'available'),
      seenAt: toInteger(seenAt, Date.now()),
    });
    return toInteger(firstRow(db.runQuery('SELECT last_insert_rowid() AS id'))?.id, 0);
  }
  db.runMutatingSqlWithParams(`
    UPDATE storage_devices
       SET display_name = @displayName,
           device_type = @deviceType,
           availability_state = @availabilityState,
           last_seen_at = @seenAt,
           updated_at = datetime('now')
     WHERE id = @id
  `, {
    displayName: String(displayName || normalizedFingerprint),
    deviceType,
    availabilityState: String(availabilityState || 'available'),
    seenAt: toInteger(seenAt, Date.now()),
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
  const normalizedVolumeKey = String(volumeKey || 'legacy:unknown');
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
      availabilityState: String(availabilityState || 'available'),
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
    availabilityState: String(availabilityState || 'available'),
    id: toInteger(existing.id),
  });
  return toInteger(existing.id, 0);
}

function createScanRun(db, {
  provider = 'local',
  startedAt = Date.now(),
  completedAt = Date.now(),
  observedCount = 0,
  requestedScope = null,
}) {
  db.runMutatingSqlWithParams(`
    INSERT INTO scan_runs (
      provider, started_at, completed_at, outcome, requested_scope_json, observed_count
    ) VALUES (
      @provider, @startedAt, @completedAt, 'completed', @requestedScope, @observedCount
    )
  `, {
    provider,
    startedAt: toInteger(startedAt, Date.now()),
    completedAt: toInteger(completedAt, Date.now()),
    requestedScope: requestedScope == null ? null : JSON.stringify(requestedScope),
    observedCount: toInteger(observedCount, 0),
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
  if (!root) return 0;
  db.runMutatingSqlWithParams(`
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
    root: String(root || ''),
    volumeId: volumeId == null ? null : toInteger(volumeId),
    coverageState: String(rootState || 'unknown'),
    observedCount: toInteger(observedCount, 0),
    errorCode: errorCode == null ? null : String(errorCode),
  });
  return 1;
}

function getExistingCopy(db, { titleId, volumeId, relativePath, copyType }) {
  const row = firstRow(db.runQuery(`
    SELECT id FROM local_copies
    WHERE title_id = ${toInteger(titleId)}
      AND volume_id = ${toInteger(volumeId)}
      AND relative_path = ${quote(relativePath)}
      AND copy_type = ${quote(copyType)}
    LIMIT 1
  `));
  if (!row?.id) return null;
  return firstRow(db.runQuery(`
    SELECT id, size_bytes
    FROM local_copies
    WHERE id = ${toInteger(row.id)}
  `));
}

async function scanLocalLibraries({ roots, db, logger = { info() {}, warn() {} }, cacheDir = null, refreshSizes = false }) {
  const sourceRoots = [...new Set((roots || []).filter(Boolean).map(root => path.resolve(String(root))))];
  if (!sourceRoots.length) throw new Error('Geen lokale gamebibliotheken geconfigureerd.');

  const repos = createV3Repositories(db);
  const { localCopies } = repos;
  const startedAt = Date.now();
  const seenByVolume = new Map();
  const found = new Set();
  const skipped = [];
  const priorCopies = new Set(
    db.runQuery(`
      SELECT t.title_id
      FROM local_copies lc
      JOIN titles t ON t.id = lc.title_id
    `).map(row => String(row.title_id || '').toUpperCase())
  );
  const rootCoverage = [];
  const scanRunId = createScanRun(db, {
    provider: 'local',
    startedAt,
    completedAt: Date.now(),
    requestedScope: sourceRoots,
  });
  let scannedCount = 0;
  let staleCount = 0;

  if (typeof db.beginBulkUpdate === 'function') db.beginBulkUpdate();
  try {
    for (const root of sourceRoots) {
      const rootEntry = {
        root,
        coverage_state: 'complete',
        observed_games: 0,
        observed_game_ids: [],
      };
      let entries;
      try {
        entries = await fs.promises.readdir(root, { withFileTypes: true });
      } catch (error) {
        logger.warn('[LocalLibrary] Map niet leesbaar', { root, error: error.message });
        rootEntry.coverage_state = 'inaccessible';
        rootEntry.error_code = error.message;
        rootCoverage.push(rootEntry);
        upsertRootCoverage(db, {
          scanRunId,
          root,
          rootState: 'inaccessible',
          volumeId: null,
          observedCount: 0,
          errorCode: error.message,
        });
        continue;
      }

      const rootFingerprint = deriveDeviceFingerprint(root);
      const rootDeviceId = getOrCreateStorageDevice(db, {
        fingerprint: rootFingerprint,
        displayName: rootFingerprint,
        deviceType: 'server',
        availabilityState: 'available',
      });
      const rootVolumeId = getOrCreateStorageVolume(db, {
        deviceId: rootDeviceId,
        volumeKey: deriveVolumeKey(root),
        mountPath: root,
        availabilityState: 'available',
      });

      const candidates = await collectLibraryCandidates(root, rootEntry);
      for (const { entry, fullPath, metadata } of candidates) {
        if (!entry.isDirectory() && !entry.isFile()) continue;
        const localMetadata = metadata || await readLocalMetadata(fullPath, entry.isDirectory(), true);
        const gameId = gameIdFrom(entry.name) || gameIdFrom(localMetadata?.game_id)
          || (entry.isFile() && /\.(pkg|zip)$/i.test(entry.name)
            ? await gameIdFromContainerFile(fullPath)
            : await discoverGameId(fullPath, entry.isDirectory(), entry.name));
        if (!/^(CUSA|PPSA)\d{5}$/.test(gameId)) {
          skipped.push(entry.name);
          continue;
        }
        let size = !refreshSizes ? null : null;
        if (!refreshSizes) {
          const titleId = getOrCreateTitle(db, {
            gameId,
            title: localMetadata?.title || entry.name,
            contentId: localMetadata?.content_id || '',
          });
          const pathCopyType = copyTypeFromPath(fullPath, entry.isDirectory());
          const relativePath = deriveRelativePath(fullPath);
          const existingCopy = getExistingCopy(db, { titleId, volumeId: rootVolumeId, relativePath, copyType: pathCopyType });
          if (existingCopy?.size_bytes != null) size = toInteger(existingCopy.size_bytes);
        }
        if (size == null) {
          if (entry.isDirectory()) size = await directorySize(fullPath);
          else {
            try { size = (await fs.promises.stat(fullPath)).size; } catch (_) {}
          }
        }
        size = Number(size) || 0;
        const titleId = getOrCreateTitle(db, {
          gameId,
          title: localMetadata?.title || entry.name,
          contentId: localMetadata?.content_id || '',
        });
        if (!titleId) continue;
        const copyType = copyTypeFromPath(fullPath, entry.isDirectory());
        const relativePath = deriveRelativePath(fullPath);

        localCopies.upsertLocalCopy({
          titleId,
          volumeId: rootVolumeId,
          relativePath,
          copyType,
          baseVersion: localMetadata?.version || '',
          versionSource: 'scan',
          sizeBytes: size,
          scanRunId,
          generation: startedAt,
          availabilityState: 'available',
          evidenceConfidence: localMetadata?.title ? 'medium' : 'low',
          evidenceJson: JSON.stringify({
            gameId,
            source: 'local-library-scan',
            root,
            path: fullPath,
          }),
        });

        if (localMetadata && (localMetadata.title || localMetadata.version || localMetadata.content_id)) {
          await cacheLocalArtwork({ metadata: localMetadata, gameId, cacheDir });
        }

        found.add(gameId);
        rootEntry.observed_games += 1;
        rootEntry.observed_game_ids.push(gameId);
        const key = `${rootVolumeId}:${relativePath}:${copyType}`;
        if (!seenByVolume.has(rootVolumeId)) seenByVolume.set(rootVolumeId, new Set());
        seenByVolume.get(rootVolumeId).add(key);
        scannedCount += 1;
        await new Promise((resolve) => setImmediate(resolve));
      }

      rootCoverage.push(rootEntry);
      upsertRootCoverage(db, {
        scanRunId,
        root,
        rootState: rootEntry.coverage_state,
        volumeId: rootVolumeId,
        observedCount: rootEntry.observed_games,
        errorCode: null,
      });
    }

    for (const [volumeId, seenEntries] of seenByVolume) {
      if (rootCoverage.some(item => item.coverage_state !== 'complete')) continue;
      const existingRows = db.runQuery(`SELECT id, relative_path, copy_type, availability_state FROM local_copies WHERE volume_id = ${toInteger(volumeId)}`);
      for (const row of existingRows) {
        if (!sourceRoots.some(root => String(row.relative_path).startsWith(deriveRelativePath(root).replace(/\/$/, '') + '/'))) continue;
        const key = `${toInteger(volumeId)}:${String(row.relative_path || '')}:${String(row.copy_type || '')}`;
        if (seenEntries.has(key)) continue;
        if (String(row.availability_state || '') === 'stale') continue;
        db.runMutatingSqlWithParams(`
          UPDATE local_copies
             SET availability_state = 'stale',
                 last_seen_at = @seenAt,
                 scan_run_id = @scanRunId,
                 updated_at = datetime('now')
           WHERE id = @id
        `, {
          seenAt: startedAt,
          scanRunId,
          id: toInteger(row.id),
        });
        staleCount += 1;
      }
    }

    const discovered = [...found];
    return {
      success: true,
      total: discovered.length,
      added: discovered.filter(id => !priorCopies.has(id)).length,
      skippedWithoutGameId: skipped.length,
      roots: sourceRoots,
      found: discovered,
      scan_run_id: scanRunId,
      scan_root_coverage: rootCoverage,
      stale_copies: staleCount,
    };
  } finally {
    if (typeof db.endBulkUpdate === 'function') db.endBulkUpdate();
  }
}

module.exports = {
  GAME_ID,
  gameIdFrom,
  gameIdFromContainerFile,
  discoverGameId,
  parseSfo,
  readLocalMetadata,
  cacheLocalArtwork,
  directorySize,
  scanLocalLibraries,
};
