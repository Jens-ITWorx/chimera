'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MANAGED_KINDS = new Set(['cached', 'generated']);
const ALL_KINDS = new Set([...MANAGED_KINDS, 'imported']);
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function boundedText(value, label, max = 2048) {
  const text = String(value || '').trim();
  if (!text || text.length > max || /[\0\r\n]/.test(text)) throw new Error(`${label} is invalid.`);
  return text;
}

function createMediaCacheService({ root, indexPath, now = () => Date.now(), defaultTtlMs = DEFAULT_TTL_MS } = {}) {
  const cacheRoot = path.resolve(boundedText(root, 'Cache root'));
  const manifestPath = path.resolve(indexPath || path.join(path.dirname(cacheRoot), 'media-cache-index.json'));
  const inflight = new Map();
  fs.mkdirSync(cacheRoot, { recursive: true });

  function emptyIndex() {
    return { schema: 1, updatedAt: null, entries: {} };
  }

  function readIndex() {
    try {
      const value = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (value?.schema !== 1 || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) return emptyIndex();
      return value;
    } catch (_) {
      return emptyIndex();
    }
  }

  function writeIndex(index) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    index.updatedAt = now();
    const temporary = `${manifestPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(index)}\n`, { mode: 0o640 });
      fs.renameSync(temporary, manifestPath);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  function safeRelativePath(value) {
    const normalized = boundedText(value, 'Cache path', 512).replace(/\\/g, '/');
    if (path.posix.isAbsolute(normalized) || normalized.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Cache path must stay inside the managed root.');
    const resolved = path.resolve(cacheRoot, ...normalized.split('/'));
    const prefix = `${cacheRoot}${path.sep}`;
    if (resolved !== cacheRoot && !resolved.startsWith(prefix)) throw new Error('Cache path escaped the managed root.');
    return { relativePath: normalized, localPath: resolved };
  }

  function normalizeKind(value) {
    const kind = String(value || 'cached');
    if (!ALL_KINDS.has(kind)) throw new Error('Unsupported media asset kind.');
    return kind;
  }

  function normalizeOrigin(origin) {
    if (!origin || typeof origin !== 'object' || Array.isArray(origin)) throw new Error('Media provenance is required.');
    return {
      type: boundedText(origin.type, 'Origin type', 64),
      provider: boundedText(origin.provider, 'Origin provider', 128),
      locator: boundedText(origin.locator, 'Origin locator', 2048),
      observedAt: Number.isSafeInteger(origin.observedAt) && origin.observedAt > 0 ? origin.observedAt : now(),
    };
  }

  function entryId(key) {
    return crypto.createHash('sha256').update(boundedText(key, 'Cache key', 4096)).digest('hex').slice(0, 32);
  }

  function publicEntry(entry) {
    return {
      id: entry.id,
      kind: entry.kind,
      origin: { ...entry.origin },
      bytes: entry.bytes,
      createdAt: entry.createdAt,
      lastAccessedAt: entry.lastAccessedAt,
      ttlMs: entry.ttlMs,
      pinned: entry.pinned === true,
      available: entry.kind === 'imported' || Boolean(entry.relativePath && fs.existsSync(safeRelativePath(entry.relativePath).localPath)),
    };
  }

  function findEntry(index, identifier) {
    const id = index.entries[identifier] ? identifier : entryId(identifier);
    return index.entries[id] ? { id, entry: index.entries[id] } : null;
  }

  async function ensureCached({ key, relativePath, kind = 'cached', origin, ttlMs = defaultTtlMs, maxBytes = 16 * 1024 * 1024 * 1024, fetchTo }) {
    const normalizedKind = normalizeKind(kind);
    if (!MANAGED_KINDS.has(normalizedKind)) throw new Error('Imported originals cannot be fetched into cache.');
    if (typeof fetchTo !== 'function') throw new Error('A bounded cache fetch adapter is required.');
    const normalizedOrigin = normalizeOrigin(origin);
    const id = entryId(key);
    const target = safeRelativePath(relativePath);
    if (inflight.has(id)) return inflight.get(id);

    const operation = (async () => {
      const index = readIndex();
      const existing = index.entries[id];
      if (existing?.relativePath === target.relativePath && fs.existsSync(target.localPath)) {
        const stat = fs.lstatSync(target.localPath);
        if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) {
          existing.lastAccessedAt = now();
          existing.bytes = stat.size;
          existing.origin = normalizedOrigin;
          writeIndex(index);
          return { ...publicEntry(existing), relativePath: target.relativePath, localPath: target.localPath };
        }
      }

      fs.mkdirSync(path.dirname(target.localPath), { recursive: true });
      const temporary = `${target.localPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.partial`;
      try {
        await fetchTo(temporary);
        const stat = fs.lstatSync(temporary);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > maxBytes) throw new Error('Fetched media did not pass cache bounds.');
        if (fs.existsSync(target.localPath)) fs.rmSync(target.localPath, { force: true });
        fs.renameSync(temporary, target.localPath);
        const timestamp = now();
        index.entries[id] = {
          id,
          key: boundedText(key, 'Cache key', 4096),
          kind: normalizedKind,
          origin: normalizedOrigin,
          relativePath: target.relativePath,
          bytes: stat.size,
          createdAt: existing?.createdAt || timestamp,
          lastAccessedAt: timestamp,
          ttlMs: Math.max(1, Number(ttlMs) || defaultTtlMs),
          pinned: existing?.pinned === true,
        };
        writeIndex(index);
        return { ...publicEntry(index.entries[id]), relativePath: target.relativePath, localPath: target.localPath };
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    })().finally(() => inflight.delete(id));
    inflight.set(id, operation);
    return operation;
  }

  function registerManaged({ key, relativePath, kind = 'generated', origin, ttlMs = defaultTtlMs, pinned = false }) {
    const normalizedKind = normalizeKind(kind);
    if (!MANAGED_KINDS.has(normalizedKind)) throw new Error('Managed media must be cached or generated.');
    const target = safeRelativePath(relativePath);
    const stat = fs.lstatSync(target.localPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) throw new Error('Managed media file is unavailable.');
    const index = readIndex();
    const id = entryId(key);
    const timestamp = now();
    index.entries[id] = {
      id, key: boundedText(key, 'Cache key', 4096), kind: normalizedKind, origin: normalizeOrigin(origin),
      relativePath: target.relativePath, bytes: stat.size, createdAt: index.entries[id]?.createdAt || timestamp,
      lastAccessedAt: timestamp, ttlMs: Math.max(1, Number(ttlMs) || defaultTtlMs), pinned: pinned === true || index.entries[id]?.pinned === true,
    };
    writeIndex(index);
    return publicEntry(index.entries[id]);
  }

  function registerImported({ key, origin, bytes = 0, pinned = true }) {
    const index = readIndex();
    const id = entryId(key);
    const timestamp = now();
    index.entries[id] = {
      id, key: boundedText(key, 'Cache key', 4096), kind: 'imported', origin: normalizeOrigin(origin),
      relativePath: null, bytes: Math.max(0, Number(bytes) || 0), createdAt: index.entries[id]?.createdAt || timestamp,
      lastAccessedAt: timestamp, ttlMs: null, pinned: pinned !== false,
    };
    writeIndex(index);
    return publicEntry(index.entries[id]);
  }

  function setPinned(identifier, pinned = true) {
    const index = readIndex();
    const found = findEntry(index, boundedText(identifier, 'Cache entry'));
    if (!found) throw new Error('Media cache entry not found.');
    found.entry.pinned = pinned === true;
    found.entry.lastAccessedAt = now();
    writeIndex(index);
    return publicEntry(found.entry);
  }

  function clear(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Cache clear options must be an object.');
    const index = readIndex();
    const ids = Array.isArray(options.ids) ? new Set(options.ids.map(String)) : null;
    const timestamp = now();
    const removed = [];
    let bytes = 0;
    for (const [id, entry] of Object.entries(index.entries)) {
      if (!MANAGED_KINDS.has(entry.kind) || entry.pinned === true) continue;
      if (ids && !ids.has(id)) continue;
      if (options.kind && entry.kind !== options.kind) continue;
      if (options.originType && entry.origin?.type !== options.originType) continue;
      const ageMs = Math.max(0, timestamp - Number(entry.lastAccessedAt || entry.createdAt || timestamp));
      if (options.expiredOnly === true && ageMs <= Math.max(1, Number(entry.ttlMs) || defaultTtlMs)) continue;
      if (options.olderThanMs != null && ageMs < Math.max(0, Number(options.olderThanMs) || 0)) continue;
      if (entry.relativePath) fs.rmSync(safeRelativePath(entry.relativePath).localPath, { force: true });
      removed.push(id);
      bytes += Number(entry.bytes || 0);
      delete index.entries[id];
    }
    if (removed.length) writeIndex(index);
    return { removed: removed.length, bytes, ids: removed };
  }

  function applyRetention({ maxBytes = Infinity, maxEntries = Infinity } = {}) {
    clear({ expiredOnly: true });
    const index = readIndex();
    const candidates = Object.values(index.entries)
      .filter(entry => MANAGED_KINDS.has(entry.kind) && entry.pinned !== true)
      .sort((left, right) => Number(left.lastAccessedAt || 0) - Number(right.lastAccessedAt || 0));
    let managed = Object.values(index.entries).filter(entry => MANAGED_KINDS.has(entry.kind));
    let bytes = managed.reduce((total, entry) => total + Number(entry.bytes || 0), 0);
    let count = managed.length;
    const removeIds = [];
    for (const entry of candidates) {
      if (bytes <= Number(maxBytes) && count <= Number(maxEntries)) break;
      removeIds.push(entry.id);
      bytes -= Number(entry.bytes || 0);
      count -= 1;
    }
    return removeIds.length ? clear({ ids: removeIds }) : { removed: 0, bytes: 0, ids: [] };
  }

  function status() {
    const index = readIndex();
    const entries = Object.values(index.entries).map(publicEntry).sort((left, right) => right.lastAccessedAt - left.lastAccessedAt);
    const managed = entries.filter(entry => MANAGED_KINDS.has(entry.kind));
    const accessTimes = entries.map(entry => entry.lastAccessedAt).filter(Number.isFinite);
    const timestamp = now();
    const byKind = Object.fromEntries([...ALL_KINDS].map(kind => [kind, { count: entries.filter(entry => entry.kind === kind).length, bytes: entries.filter(entry => entry.kind === kind).reduce((total, entry) => total + entry.bytes, 0) }]));
    const byOrigin = {};
    for (const entry of entries) {
      const type = entry.origin.type;
      byOrigin[type] ||= { count: 0, bytes: 0 };
      byOrigin[type].count += 1;
      byOrigin[type].bytes += entry.bytes;
    }
    return {
      schema: 1, updatedAt: index.updatedAt, entries,
      metrics: {
        count: entries.length, bytes: entries.reduce((total, entry) => total + entry.bytes, 0),
        managedCount: managed.length, managedBytes: managed.reduce((total, entry) => total + entry.bytes, 0),
        pinnedCount: entries.filter(entry => entry.pinned).length,
        oldestAgeMs: accessTimes.length ? timestamp - Math.min(...accessTimes) : 0,
        newestAgeMs: accessTimes.length ? timestamp - Math.max(...accessTimes) : 0,
        byKind, byOrigin,
      },
    };
  }

  return Object.freeze({ ensureCached, registerManaged, registerImported, setPinned, clear, applyRetention, status });
}

module.exports = { createMediaCacheService, DEFAULT_TTL_MS };
