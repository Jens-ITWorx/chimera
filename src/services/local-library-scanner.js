'use strict';
const { L } = require('../core/localized-message');

const fs = require('fs');
const path = require('path');
const { observeLocalCopy } = require('../core/local-copy-fingerprint');

const { createV3Repositories } = require('./v3-repositories');
const { validatePs5FihFile } = require('./ps5-fih-validator');
const { isFolderOutput } = require('./ps5-folder-output');

// A backup in progress and its evidence live here. Neither is a copy of a game.
const BACKUP_INCOMING_DIRECTORY = '.chimera-incoming';
const BACKUP_MANIFEST_DIRECTORY = '.chimera-manifests';
const isBackupWorkspace = name => name === BACKUP_INCOMING_DIRECTORY || name === BACKUP_MANIFEST_DIRECTORY;

const GAME_ID = /((?:CUSA|PPS[AB])\d{5})/i;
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
      if (entry.isDirectory() && (isBackupWorkspace(entry.name) || isFolderOutput(current.directory, entry.name))) continue;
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
  if (!isDirectory) {
    if (path.extname(fullPath).toLowerCase() !== '.pkg') return null;
    try {
      const stat = await fs.promises.lstat(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      const validation = validatePs5FihFile(fullPath);
      const identity = String(validation.contentId || '').match(/^[A-Z]{2}\d{4}-(PPS[AB]\d{5})_\d{2}-[A-Z0-9]{16}$/);
      if (!validation.structurallyValid || !identity) return null;
      return { game_id: identity[1], title: validation.metadata?.title || path.basename(fullPath), content_id: validation.contentId,
        version: validation.metadata?.version || '', package_format: 'ps5-fih', cryptographic_acceptance: 'unproven' };
    } catch { return null; }
  }
  for (const relative of ['sce_sys/param.json', 'param.json', 'Image0/sce_sys/param.json']) {
    const candidate = path.join(fullPath, relative);
    try {
      const param = JSON.parse((await readBoundedMetadata(fullPath, candidate)).toString('utf8'));
      const gameId = String(param.titleId || '').toUpperCase();
      if (!/^PPS[AB]\d{5}$/.test(gameId)) continue;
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

// Up to this many entries per root; a large Unraid share no longer turns partial by size alone.
const MAX_VISITED = 100_000;

async function collectLibraryCandidates(root, rootEntry) {
  const candidates = [];
  let visited = 0;
  // Why a root is not fully covered, for the user; at most 20 reasons are kept.
  const partial = reason => {
    rootEntry.coverage_state = 'partial';
    rootEntry.partial_reasons = [...(rootEntry.partial_reasons || []), reason].slice(0, 20);
  };
  // A symlink to something inside the same root is skipped without loss: the walk reaches its target
  // by its real path, so following it would only record the same game twice. A link out of the root
  // (or a broken one) leaves content uncovered, so the root is partial and the reason is kept.
  let realRoot = null;
  try { realRoot = await fs.promises.realpath(root); } catch (_) { realRoot = null; }
  const resolveLink = async (directory, entry) => {
    const linkPath = path.join(directory, entry.name);
    let target;
    try { target = await fs.promises.realpath(linkPath); await fs.promises.stat(target); }
    catch (_) { partial({ path: linkPath, reason: 'broken-link' }); return null; }
    const relative = realRoot ? path.relative(realRoot, target) : '..';
    if (relative.startsWith('..') || path.isAbsolute(relative)) partial({ path: linkPath, reason: 'link-outside-root' });
    return null;
  };
  const packagesBeside = async (directory, includeSections = true) => {
    let entries;
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
    catch { partial({ path: directory, reason: 'unreadable' }); return; }
    for (const listed of entries) {
      const entry = listed.isSymbolicLink() ? await resolveLink(directory, listed) : listed;
      if (!entry) continue;
      if (includeSections && entry.isDirectory() && /^(?:base|updates|dlc)$/i.test(entry.name)) {
        await packagesBeside(path.join(directory, entry.name), false);
        continue;
      }
      if (!entry.isFile() || !/\.pkg$/i.test(entry.name)) continue;
      if (++visited > MAX_VISITED) { partial({ path: directory, reason: 'too-many-entries' }); break; }
      const fullPath = path.join(directory, entry.name);
      const metadata = await readLocalMetadata(fullPath, false);
      if (metadata?.game_id && gameIdFrom(entry.name) && gameIdFrom(entry.name) !== metadata.game_id) { partial({ path: fullPath, reason: 'name-and-contents-differ' }); continue; }
      candidates.push({ entry, fullPath, metadata });
    }
  };
  const visit = async (directory, depth) => {
    if (depth > 8) { partial({ path: directory, reason: 'too-deep' }); return; }
    if (++visited > MAX_VISITED) { partial({ path: directory, reason: 'too-many-entries' }); return; }
    let entries;
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
    catch (_) { partial({ path: directory, reason: 'unreadable' }); return; }
    for (const listed of entries) {
      if (++visited > MAX_VISITED) { partial({ path: directory, reason: 'too-many-entries' }); break; }
      const entry = listed.isSymbolicLink() ? await resolveLink(directory, listed) : listed;
      if (!entry) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      if (entry.isDirectory() && (isBackupWorkspace(entry.name) || isFolderOutput(directory, entry.name))) continue;
      const fullPath = path.join(directory, entry.name);
      const metadata = await readLocalMetadata(fullPath, entry.isDirectory(), true);
      if (metadata?.game_id && gameIdFrom(entry.name) && gameIdFrom(entry.name) !== metadata.game_id) {
        partial({ path: fullPath, reason: 'name-and-contents-differ' });
        continue;
      }
      const directId = gameIdFrom(entry.name) || gameIdFrom(metadata?.game_id);
      if (directId || !entry.isDirectory()) { candidates.push({ entry, fullPath, metadata }); if (entry.isDirectory()) await packagesBeside(fullPath); continue; }
      let children;
      try { children = await fs.promises.readdir(fullPath, { withFileTypes: true }); }
      catch (_) { partial({ path: fullPath, reason: 'unreadable' }); continue; }
      let nativePackage = false;
      for (const child of children.slice(0, 4096)) {
        if (child.isFile() && /\.pkg$/i.test(child.name) && (/^PPS[AB]/i.test(child.name) || (await readLocalMetadata(path.join(fullPath, child.name), false))?.game_id)) { nativePackage = true; break; }
      }
      if (nativePackage) { await visit(fullPath, depth + 1); continue; }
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
          const stat = await fs.promises.lstat(source);
          if (!stat.isFile() || !stat.size || stat.size > 8 * 1024 * 1024) continue;
          // A cached copy that is as new as the source and as large is reused: a scan every few minutes
          // would otherwise rewrite every image and change its cache key in the browser.
          let reused = '';
          for (const extension of ['png', 'jpg', 'webp']) {
            const cached = await fs.promises.stat(path.join(destination, `local-${kind}.${extension}`)).catch(() => null);
            if (cached && cached.size === stat.size && cached.mtimeMs >= stat.mtimeMs) { reused = `local-${kind}.${extension}`; break; }
          }
          if (reused) { result[kind] = `/pork-cache/game-metadata/${encodeURIComponent(gameId)}/${reused}`; break; }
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

// A PS5 game folder holds thousands of files; stat them up to 16 at a time instead of one by one.
async function directorySize(root, deadline = Number.POSITIVE_INFINITY) {
  let total = 0;
  const pending = [root];
  const files = [];
  while (pending.length && Date.now() < deadline) {
    const directory = pending.pop();
    let entries = [];
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); } catch (_) { continue; }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  }
  for (let index = 0; index < files.length && Date.now() < deadline; index += 16) {
    const sizes = await Promise.all(files.slice(index, index + 16).map(file => fs.promises.stat(file).then(stat => stat.size, () => 0)));
    for (const size of sizes) total += size;
  }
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

function deriveRelativePath(filePath, root) {
  const relative = path.relative(root, filePath);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(L('Library candidate is outside its source volume.', 'De bibliotheekkopie valt buiten het bronvolume.'));
  return relative.split(path.sep).join('/');
}

function getOrCreateTitle(db, { gameId = '', title = '', contentId = '' }) {
  const normalized = String(gameId || '').toUpperCase().trim();
  if (!/^(?:CUSA|PPS[AB])\d{5}$/i.test(normalized)) return 0;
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
  let normalizedVolumeKey = String(volumeKey || 'legacy:unknown');
  let existing = firstRow(db.runQuery(`
    SELECT id,mount_path FROM storage_volumes
    WHERE device_id = ${toInteger(deviceId)}
      AND stable_volume_key = ${quote(normalizedVolumeKey)}
    LIMIT 1
  `));
  if (existing?.id && (!existing.mount_path || path.resolve(existing.mount_path) !== path.resolve(mountPath))) {
    // A nested/sibling source can share the legacy key. Never retarget copies
    // already registered on that volume to a different physical directory.
    normalizedVolumeKey += `:root:${require('node:crypto').createHash('sha256').update(path.resolve(mountPath)).digest('hex')}`;
    existing = firstRow(db.runQuery(`SELECT id,mount_path FROM storage_volumes WHERE device_id=${toInteger(deviceId)} AND stable_volume_key=${quote(normalizedVolumeKey)} LIMIT 1`));
  }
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
  return firstRow(db.runQuery(`
    SELECT id, size_bytes, last_seen_at, last_verified_at FROM local_copies
    WHERE title_id = ${toInteger(titleId)}
      AND volume_id = ${toInteger(volumeId)}
      AND relative_path = ${quote(relativePath)}
      AND copy_type = ${quote(copyType)}
    LIMIT 1
  `));
}

async function scanLocalLibraries({ roots, db, logger = { info() {}, warn() {} }, cacheDir = null, refreshSizes = false, packageVaultRoot = null }) {
  const sourceRoots = [...new Set((roots || []).filter(Boolean).map(root => path.resolve(String(root))))];
  if (!sourceRoots.length) throw new Error(L('No local game libraries configured.', 'Geen lokale gamebibliotheken geconfigureerd.'));
  const vault = packageVaultRoot ? path.resolve(packageVaultRoot) : null;

  const repos = createV3Repositories(db);
  const { localCopies } = repos;
  const startedAt = Date.now();
  const seenByVolume = new Map();
  const volumeRoots = new Map();
  const found = new Set();
  const skipped = [];
  const internalQuery = sql => (typeof db.runInternalQuery === 'function' ? db.runInternalQuery(sql) : db.runQuery(sql));
  const priorCopies = new Set(
    internalQuery(`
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
    requestedScope: vault && !sourceRoots.includes(vault) ? [...sourceRoots, vault] : sourceRoots,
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
      if (!seenByVolume.has(rootVolumeId)) seenByVolume.set(rootVolumeId, new Set());
      volumeRoots.set(rootVolumeId, root);

      const candidates = await collectLibraryCandidates(root, rootEntry);
      for (const { entry, fullPath, metadata } of candidates) {
        if (!entry.isDirectory() && !entry.isFile()) continue;
        const localMetadata = metadata || await readLocalMetadata(fullPath, entry.isDirectory(), true);
        const gameId = gameIdFrom(entry.name) || gameIdFrom(localMetadata?.game_id)
          || (entry.isFile() && /\.(pkg|zip)$/i.test(entry.name)
            ? await gameIdFromContainerFile(fullPath)
            : await discoverGameId(fullPath, entry.isDirectory(), entry.name));
        if (!/^(CUSA|PPS[AB])\d{5}$/.test(gameId)) {
          skipped.push(entry.name);
          continue;
        }
        const titleId = getOrCreateTitle(db, {
          gameId,
          title: localMetadata?.title || entry.name,
          contentId: localMetadata?.content_id || '',
        });
        if (!titleId) continue;
        const relativePath = deriveRelativePath(fullPath, root);
        const registered = entry.isFile() && /\.pkg$/i.test(entry.name)
          && getExistingCopy(db, { titleId, volumeId: rootVolumeId, relativePath, copyType: 'package-set' });
        const copyType = registered ? 'package-set' : copyTypeFromPath(fullPath, entry.isDirectory());
        const existingCopy = registered || getExistingCopy(db, { titleId, volumeId: rootVolumeId, relativePath, copyType });
        const shouldObserve = !entry.isDirectory() || Boolean(existingCopy?.last_verified_at);
        const observation = shouldObserve ? await observeLocalCopy(fullPath) : null;
        let size = observation?.sizeBytes ?? null;
        // refreshSizes: true measures every folder again; 'changed' reuses a known size when the folder
        // was not changed since the copy was last seen; false always reuses a known size.
        if (size == null && entry.isDirectory() && !existingCopy?.last_verified_at && refreshSizes !== true) {
          if (existingCopy?.size_bytes != null) {
            let unchanged = refreshSizes !== 'changed';
            if (!unchanged) {
              try { unchanged = (await fs.promises.stat(fullPath)).mtimeMs <= toInteger(existingCopy.last_seen_at); } catch (_) { unchanged = false; }
            }
            if (unchanged) size = toInteger(existingCopy.size_bytes);
          }
        }
        if (size == null && entry.isDirectory() && !existingCopy?.last_verified_at) size = await directorySize(fullPath);
        localCopies.upsertLocalCopy({
          titleId,
          volumeId: rootVolumeId,
          relativePath,
          copyType,
          preserveVersion: Boolean(registered),
          baseVersion: localMetadata?.version || '',
          versionSource: localMetadata?.package_format ? 'scan:fih-metadata' : 'scan',
          sizeBytes: size,
          contentFingerprint: observation?.contentFingerprint,
          contentChangedAt: observation?.changedAt,
          observationMissing: shouldObserve && !observation,
          scanRunId,
          generation: startedAt,
          availabilityState: 'available',
          evidenceConfidence: localMetadata?.title ? 'medium' : 'low',
          evidenceJson: JSON.stringify({
            gameId,
            source: 'local-library-scan',
            root,
            path: fullPath,
            ...(localMetadata?.package_format ? { packageFormat: localMetadata.package_format, installation: 'unverified' } : {}),
          }),
        });

        const firmwareObservations = require('./library-firmware-tracker').observeCopyFirmware({fullPath,
          isDirectory:entry.isDirectory(),titleId:gameId,observedAt:startedAt});
        db.runMutatingSqlWithParams(`UPDATE local_copies SET firmware_observations_json=@observations
          WHERE title_id=@titleId AND volume_id=@volumeId AND relative_path=@relativePath AND copy_type=@copyType
            AND scan_run_id=@scanRunId AND last_seen_at=@startedAt`,
        {observations:JSON.stringify(firmwareObservations),titleId,volumeId:rootVolumeId,relativePath,copyType,scanRunId,startedAt});

        if (localMetadata && (localMetadata.title || localMetadata.version || localMetadata.content_id)) {
          const artwork = await cacheLocalArtwork({ metadata: localMetadata, gameId, cacheDir });
          if (Object.keys(artwork).length && typeof db.updateLocalGameArtwork === 'function') db.updateLocalGameArtwork(gameId, artwork);
        }

        found.add(gameId);
        rootEntry.observed_games += 1;
        rootEntry.observed_game_ids.push(gameId);
        const key = `${rootVolumeId}:${relativePath}:${copyType}`;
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
        errorCode: rootEntry.partial_reasons?.[0]?.reason || null,
      });
    }

    if (vault) {
      // The internal vault is registrar-owned. Observe known locations without importing its working files.
      const vaultVolumes = internalQuery("SELECT id, mount_path FROM storage_volumes WHERE availability_state='available'")
        .filter(volume => volume.mount_path && path.resolve(volume.mount_path) === vault);
      for (const { id } of vaultVolumes) {
        if (seenByVolume.has(id)) continue;
        try { await fs.promises.readdir(vault); }
        catch (error) {
          logger.warn('[LocalLibrary] Package vault not readable', { code: error.code });
          continue;
        }
        seenByVolume.set(id, new Set());
        volumeRoots.set(id, vault);
        rootCoverage.push({ root: vault, coverage_state: 'complete', observed_games: 0, observed_game_ids: [] });
        upsertRootCoverage(db, { scanRunId, root: vault, rootState: 'complete', volumeId: id, observedCount: 0, errorCode: null });
      }
    }

    for (const [volumeId, seenEntries] of seenByVolume) {
      const volumeRoot = volumeRoots.get(volumeId);
      const existingRows = internalQuery(`SELECT id, relative_path, copy_type, availability_state, last_seen_at, last_verified_at FROM local_copies WHERE volume_id = ${toInteger(volumeId)}`);
      for (const row of existingRows) {
        const coverage = rootCoverage.find(item => path.resolve(item.root) === path.resolve(volumeRoot));
        if (coverage?.coverage_state !== 'complete' || Number(row.last_seen_at || 0) > startedAt) continue;
        if (volumeRoot === vault && row.copy_type !== 'package-set') continue;
        if (volumeRoot !== vault && row.copy_type === 'package-set' && !/\.pkg$/i.test(row.relative_path)) continue;
        const key = `${toInteger(volumeId)}:${String(row.relative_path || '')}:${String(row.copy_type || '')}`;
        if (seenEntries.has(key)) continue;
        if (String(row.availability_state || '') === 'stale') continue;
        const location = path.resolve(volumeRoot, String(row.relative_path));
        const relative = path.relative(volumeRoot, location);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
        try { fs.lstatSync(location); continue; }
        catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) continue; }
        db.runMutatingSqlWithParams(`
          UPDATE local_copies
             SET availability_state = 'stale',
                 scan_run_id = @scanRunId,
                 updated_at = datetime('now')
           WHERE id = @id AND COALESCE(last_seen_at, 0) <= @startedAt
        `, {
          scanRunId,
          id: toInteger(row.id),
          startedAt,
        });
        staleCount += 1;
      }
    }

    const discovered = [...found];
    return {
      success: rootCoverage.length > 0 && rootCoverage.every(root => root.coverage_state === 'complete'),
      coverage: !rootCoverage.length ? 'not_scanned' : rootCoverage.every(root => root.coverage_state === 'complete') ? 'complete' : 'partial',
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

// Records a proven backup on the same copy a library scan finds at this path.
async function recordVerifiedCopy(db, { root, fullPath, gameId, title = '', sizeBytes, inventoryHash, manifestId, verifiedAt, contentObservation }) {
  const observation = contentObservation ?? await observeLocalCopy(fullPath);
  if (!observation || observation.sizeBytes !== sizeBytes) {
    throw new Error(L('The local copy changed before its verification could be saved.', 'De lokale kopie veranderde voordat de verificatie kon worden opgeslagen.'));
  }
  const titleId = getOrCreateTitle(db, { gameId, title: title || path.basename(fullPath) });
  const fingerprint = deriveDeviceFingerprint(root);
  const deviceId = getOrCreateStorageDevice(db, { fingerprint, displayName: fingerprint, deviceType: 'server', availabilityState: 'available' });
  const volumeId = getOrCreateStorageVolume(db, { deviceId, volumeKey: deriveVolumeKey(root), mountPath: root, availabilityState: 'available' });
  const relativePath = deriveRelativePath(fullPath, root);
  const copyType = copyTypeFromPath(fullPath, true);
  createV3Repositories(db).localCopies.upsertLocalCopy({
    titleId, volumeId, relativePath, copyType, sizeBytes, ...observation,
    generation: verifiedAt, availabilityState: 'available', preserveVersion: true,
    versionSource: 'verified-backup', evidenceConfidence: 'high',
    evidenceJson: JSON.stringify({ gameId, source: 'verified-backup', path: fullPath, manifestId }),
  });
  db.runMutatingSqlWithParams(`UPDATE local_copies
      SET inventory_hash=@inventoryHash, hash_algorithm='sha256', hash_state='recorded', integrity_state='verified',
          last_verified_at=@verifiedAt, manifest_id=@manifestId, size_bytes=@sizeBytes, availability_state='available',
          content_fingerprint=@contentFingerprint
    WHERE title_id=@titleId AND volume_id=@volumeId AND copy_type=@copyType AND relative_path=@relativePath
      AND COALESCE(last_verified_at, 0)<=@verifiedAt
      AND (COALESCE(last_seen_at, 0)<=@verifiedAt OR content_fingerprint=@contentFingerprint)`,
  { inventoryHash, verifiedAt, manifestId, sizeBytes, contentFingerprint: observation.contentFingerprint, titleId, volumeId, copyType, relativePath });
  if (Number(db.runQuery('SELECT changes() AS n')[0]?.n) !== 1) {
    throw Object.assign(new Error(L('Newer copy evidence prevents recording this verification.', 'Nieuwer kopiebewijs verhindert het opslaan van deze verificatie.')), { code: 'BACKUP_VERIFICATION_STALE' });
  }
}

module.exports = {
  BACKUP_INCOMING_DIRECTORY,
  BACKUP_MANIFEST_DIRECTORY,
  recordVerifiedCopy,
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
