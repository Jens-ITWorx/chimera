'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');

const TITLE_ID = /^(?:CUSA|PPSA)\d{5}$/;
const KINDS = new Set(['cover', 'background', 'screenshot', 'video']);
const IMAGE_KINDS = new Set(['cover', 'background', 'screenshot']);
const IMAGE_LIMIT = 16 * 1024 * 1024;
const VIDEO_LIMIT = 2 * 1024 * 1024 * 1024;

function mediaError(message, statusCode = 400, code = 'MEDIA_IMPORT_INVALID') {
  return Object.assign(new Error(message), { statusCode, code });
}

function detectMedia(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (buffer.length < 24) return null;
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    return width > 0 && height > 0 && width <= 16384 && height <= 16384 ? { family: 'image', extension: 'png', mime: 'image/png', width, height } : null;
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { family: 'image', extension: 'jpg', mime: 'image/jpeg', width: null, height: null };
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return { family: 'image', extension: 'webp', mime: 'image/webp', width: null, height: null };
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') return { family: 'video', extension: 'mp4', mime: 'video/mp4', width: null, height: null };
  if (buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { family: 'video', extension: 'webm', mime: 'video/webm', width: null, height: null };
  return null;
}

function normalizeCrop(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw mediaError('Cover crop must be an object.');
  const crop = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Number(value[key])]));
  if (Object.values(crop).some(number => !Number.isFinite(number) || number < 0 || number > 1)
    || crop.width <= 0 || crop.height <= 0 || crop.x + crop.width > 1 || crop.y + crop.height > 1) {
    throw mediaError('Cover crop must stay inside normalized image bounds.');
  }
  return crop;
}

function createMediaImportService({ root, db = null, now = () => Date.now() } = {}) {
  const libraryRoot = path.resolve(String(root || ''));
  const catalogPath = path.join(libraryRoot, 'catalog.json');
  fs.mkdirSync(libraryRoot, { recursive: true, mode: 0o750 });

  const emptyCatalog = () => ({ schema: 1, updatedAt: null, assets: [] });
  function readCatalog() {
    try {
      const value = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
      return value?.schema === 1 && Array.isArray(value.assets) ? value : emptyCatalog();
    } catch (_) { return emptyCatalog(); }
  }
  function writeCatalog(catalog) {
    catalog.updatedAt = now();
    const temporary = `${catalogPath}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(catalog)}\n`, { mode: 0o640 });
      fs.renameSync(temporary, catalogPath);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  function normalizeTitleId(value, { requireExisting = true } = {}) {
    const titleId = String(value || '').trim().toUpperCase();
    if (!TITLE_ID.test(titleId)) throw mediaError('A valid PS4 or PS5 title ID is required.');
    if (requireExisting && db?.getGame && !db.getGame(titleId)) throw mediaError('The title is not present in the library.', 404, 'MEDIA_TITLE_NOT_FOUND');
    return titleId;
  }
  function publicAsset(asset) {
    return { ...asset, storageName: undefined };
  }
  function parseOverride(row) {
    try {
      const value = JSON.parse(String(row?.metadata_override || '{}'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (_) { return {}; }
  }
  function applyPreferredCover(titleId, asset) {
    if (!db?.getGame || !db?.updateGame) return;
    const game = db.getGame(titleId);
    if (!game) throw mediaError('The title is not present in the library.', 404, 'MEDIA_TITLE_NOT_FOUND');
    const override = parseOverride(game);
    if (asset) override.coverUrl = asset.url;
    else delete override.coverUrl;
    db.updateGame(titleId, { metadata_override: Object.keys(override).length ? JSON.stringify(override) : null });
  }

  async function finalizeFromUpload({ uploadStore, sessionId, fileId, owner, titleId: rawTitleId, kind: rawKind, crop, preferred = false }) {
    if (!uploadStore?.openUploaded) throw mediaError('Upload staging is unavailable.', 503, 'MEDIA_UPLOAD_UNAVAILABLE');
    const titleId = normalizeTitleId(rawTitleId);
    const kind = String(rawKind || '').trim().toLowerCase();
    if (!KINDS.has(kind)) throw mediaError('Unsupported media import kind.');
    const uploaded = uploadStore.openUploaded(sessionId, owner);
    const file = uploaded.files.find(item => item.id === String(fileId || ''));
    if (!file) throw mediaError('Uploaded media file was not found.', 404, 'MEDIA_UPLOAD_NOT_FOUND');
    const maximum = IMAGE_KINDS.has(kind) ? IMAGE_LIMIT : VIDEO_LIMIT;
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maximum) throw mediaError('Media file exceeds the type quota.', 413, 'MEDIA_IMPORT_QUOTA');
    const handle = fs.openSync(file.path, 'r');
    const header = Buffer.alloc(Math.min(64 * 1024, file.size));
    try { fs.readSync(handle, header, 0, header.length, 0); } finally { fs.closeSync(handle); }
    const detected = detectMedia(header);
    const expectedFamily = IMAGE_KINDS.has(kind) ? 'image' : 'video';
    if (!detected || detected.family !== expectedFamily) throw mediaError(`Uploaded bytes are not a supported ${expectedFamily}.`, 415, 'MEDIA_IMPORT_FORMAT');
    const normalizedCrop = kind === 'cover' ? normalizeCrop(crop) : null;
    const id = crypto.randomUUID();
    const storageName = `${id}.${detected.extension}`;
    const titleRoot = path.join(libraryRoot, titleId);
    const destination = path.join(titleRoot, storageName);
    const temporary = `${destination}.partial-${process.pid}`;
    fs.mkdirSync(titleRoot, { recursive: true, mode: 0o750 });
    const digest = crypto.createHash('sha256');
    try {
      await pipeline(fs.createReadStream(file.path), new (require('stream').Transform)({ transform(chunk, _encoding, callback) { digest.update(chunk); callback(null, chunk); } }), fs.createWriteStream(temporary, { flags: 'wx', mode: 0o640 }));
      const copied = fs.lstatSync(temporary);
      if (!copied.isFile() || copied.isSymbolicLink() || copied.size !== file.size) throw mediaError('Media copy verification failed.', 422, 'MEDIA_IMPORT_COPY');
      fs.renameSync(temporary, destination);
      const importedAt = now();
      const asset = {
        id, titleId, kind, mime: detected.mime, bytes: file.size, width: detected.width, height: detected.height,
        crop: normalizedCrop, preferred: false, sha256: digest.digest('hex'), storageName,
        url: `/api/imported-media/${encodeURIComponent(titleId)}/${encodeURIComponent(storageName)}`,
        originalName: path.basename(file.relativePath), importedAt,
        provenance: { type: 'imported', provider: 'managed-media-import', uploadSessionId: uploaded.id, importedBy: String(owner || ''), importedAt },
      };
      const catalog = readCatalog();
      if (preferred && kind === 'cover') for (const item of catalog.assets) if (item.titleId === titleId && item.kind === 'cover') item.preferred = false;
      asset.preferred = preferred === true && kind === 'cover';
      catalog.assets.push(asset);
      writeCatalog(catalog);
      if (asset.preferred) applyPreferredCover(titleId, asset);
      return publicAsset(asset);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      if (!fs.existsSync(destination)) throw error;
      throw error;
    }
  }

  function setPreferred({ titleId: rawTitleId, assetId = null }) {
    const titleId = normalizeTitleId(rawTitleId);
    const catalog = readCatalog();
    const selected = assetId == null || assetId === '' ? null : catalog.assets.find(item => item.id === assetId && item.titleId === titleId && item.kind === 'cover');
    if (assetId && !selected) throw mediaError('Cover variant was not found.', 404, 'MEDIA_ASSET_NOT_FOUND');
    for (const item of catalog.assets) if (item.titleId === titleId && item.kind === 'cover') item.preferred = Boolean(selected && item.id === selected.id);
    writeCatalog(catalog);
    applyPreferredCover(titleId, selected);
    return list(titleId);
  }

  function list(rawTitleId = null) {
    const titleId = rawTitleId ? normalizeTitleId(rawTitleId, { requireExisting: false }) : null;
    const catalog = readCatalog();
    const assets = catalog.assets.filter(asset => !titleId || asset.titleId === titleId).map(publicAsset);
    const game = titleId && db?.getGame ? db.getGame(titleId) : null;
    return {
      schema: 1, titleId, items: assets, preferredAssetId: assets.find(asset => asset.preferred)?.id || null,
      providerArtwork: game ? { coverUrl: game.prospero_cover_url || '', iconUrl: game.prospero_icon_url || '', bannerUrl: game.prospero_banner_url || '', recoverable: true } : null,
    };
  }

  function resolvePublicPath(relative) {
    let decoded;
    try { decoded = decodeURIComponent(String(relative || '')).replace(/\\/g, '/'); } catch (_) { return null; }
    const parts = decoded.split('/').filter(Boolean);
    if (parts.length !== 2 || !TITLE_ID.test(parts[0]) || !/^[0-9a-f-]{36}\.(?:png|jpg|webp|mp4|webm)$/i.test(parts[1])) return null;
    const target = path.resolve(libraryRoot, parts[0], parts[1]);
    return target.startsWith(`${libraryRoot}${path.sep}`) ? target : null;
  }

  return Object.freeze({ finalizeFromUpload, list, resolvePublicPath, setPreferred });
}

module.exports = { IMAGE_LIMIT, VIDEO_LIMIT, createMediaImportService, detectMedia, normalizeCrop };
