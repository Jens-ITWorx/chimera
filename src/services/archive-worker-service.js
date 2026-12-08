'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const { sanitizeRelativePath } = require('./import-upload-service');

const DEFAULT_LIMITS = Object.freeze({
  maxArchiveBytes: 512 * 1024 ** 2,
  maxEntries: 100000,
  maxEntryBytes: 32 * 1024 ** 3,
  maxExpandedBytes: 128 * 1024 ** 3,
  maxExpansionRatio: 200,
  maxDepth: 32,
  maxDurationMs: 10 * 60 * 1000,
});

function archiveError(message, statusCode = 400, code = 'ARCHIVE_INVALID') {
  return Object.assign(new Error(message), { statusCode, code });
}

function archiveFormat(relativePath) {
  const name = String(relativePath || '').toLowerCase();
  if (/\.part\d+\.rar$|\.r\d\d$|\.rar$/.test(name)) return 'rar';
  if (/\.7z(?:\.\d+)?$/.test(name)) return '7z';
  if (/\.zip(?:\.\d+)?$/.test(name)) return 'zip';
  return null;
}

function multipartDescriptor(relativePath) {
  const normalized = String(relativePath || '').replace(/\\/g, '/');
  let match = normalized.match(/^(.*)\.part(\d+)\.rar$/i);
  if (match) return { key: `${match[1]}.rar`.toLowerCase(), part: Number(match[2]), format: 'rar', style: 'part', relativePath: normalized };
  match = normalized.match(/^(.*)\.r(\d{2})$/i);
  if (match) return { key: `${match[1]}.rar`.toLowerCase(), part: Number(match[2]) + 2, format: 'rar', style: 'classic', relativePath: normalized };
  match = normalized.match(/^(.*\.(?:7z|zip))\.(\d+)$/i);
  if (match) return { key: match[1].toLowerCase(), part: Number(match[2]), format: archiveFormat(match[1]), style: 'numeric', relativePath: normalized };
  return null;
}

function detectArchiveSets(components) {
  const groups = new Map();
  const singles = [];
  for (const component of components || []) {
    const format = archiveFormat(component.relativePath);
    if (!format) continue;
    const multipart = multipartDescriptor(component.relativePath);
    if (!multipart) { singles.push({ format, multipart: false, parts: [{ ...component, part: 1 }], missingParts: [] }); continue; }
    if (!groups.has(multipart.key)) groups.set(multipart.key, { key: multipart.key, format: multipart.format, style: multipart.style, multipart: true, parts: [], missingParts: [] });
    groups.get(multipart.key).parts.push({ ...component, part: multipart.part });
  }
  for (const group of groups.values()) {
    if (group.style !== 'classic') continue;
    const index = singles.findIndex(single => single.format === 'rar' && single.parts[0].relativePath.toLowerCase() === group.key);
    if (index >= 0) group.parts.push({ ...singles[index].parts[0], part: 1 });
    if (index >= 0) singles.splice(index, 1);
  }
  for (const group of groups.values()) {
    group.parts.sort((a, b) => a.part - b.part);
    const maximum = group.parts.at(-1)?.part || 0;
    const present = new Set(group.parts.map(part => part.part));
    for (let part = 1; part <= maximum; part += 1) if (!present.has(part)) group.missingParts.push(part);
  }
  return [...singles, ...groups.values()];
}

function safeEntryPath(value, isDirectory = false) {
  const original = String(value || '');
  const normalized = original.replace(/\\/g, '/').replace(isDirectory ? /\/+$/ : /$^/, '');
  if (!normalized && isDirectory) return null;
  if (/^[\\/]/.test(original) || /^[A-Za-z]:/.test(original) || /[\0\r\n]/.test(original)) throw archiveError('Archief bevat een absoluut of ongeldig pad.', 422, 'ARCHIVE_PATH');
  try { return sanitizeRelativePath(normalized); }
  catch (_) { throw archiveError('Archiefpad bevat traversal of ongeldige segmenten.', 422, 'ARCHIVE_PATH'); }
}

function entryMode(entry) {
  if (typeof entry.unixPermissions === 'number') return entry.unixPermissions;
  if (typeof entry.unixPermissions === 'string') return Number.parseInt(entry.unixPermissions, 8);
  return 0;
}

function classifyZipError(error) {
  const message = String(error?.message || 'Archief is ongeldig.');
  if (/encrypted|password/i.test(message)) return archiveError('Versleutelde archieven worden niet automatisch uitgepakt.', 422, 'ARCHIVE_ENCRYPTED');
  if (error?.code && String(error.code).startsWith('ARCHIVE_')) return error;
  return archiveError('Archief is beschadigd of niet ondersteund.', 422, 'ARCHIVE_CORRUPT');
}

function createArchiveWorkerService({ stagingStore, adapters = {}, limits = {}, now = () => Date.now(), emit = () => {}, isCancelled = () => false, availableBytes } = {}) {
  if (!stagingStore || typeof stagingStore.openForInspection !== 'function') throw new TypeError('stagingStore.openForInspection is required');
  const policy = Object.freeze({ ...DEFAULT_LIMITS, ...limits });

  function adapterCapability(format) {
    if (format === 'zip') return { available: true, provider: 'jszip', reason: null };
    const adapter = adapters[format];
    const probe = adapter && typeof adapter.capability === 'function' ? adapter.capability() : null;
    return probe && probe.available
      ? { available: true, provider: String(probe.provider || 'configured-adapter'), reason: null }
      : { available: false, provider: null, reason: String(probe?.reason || `${format.toUpperCase()} extraction dependency is not installed.`) };
  }

  function capabilities() {
    return { zip: adapterCapability('zip'), rar: adapterCapability('rar'), sevenZip: adapterCapability('7z'), multipartDetection: { available: true, provider: 'chimera' } };
  }

  async function loadZip(filename) {
    const stat = fs.statSync(filename);
    if (!stat.isFile() || stat.size > policy.maxArchiveBytes) throw archiveError('Archief overschrijdt de invoerlimiet.', 413, 'ARCHIVE_LIMIT');
    try { return { zip: await JSZip.loadAsync(fs.readFileSync(filename), { checkCRC32: true }), archiveBytes: stat.size }; }
    catch (error) { throw classifyZipError(error); }
  }

  function inspectEntries(zip, archiveBytes) {
    const entries = [];
    let expandedBytes = 0;
    for (const entry of Object.values(zip.files)) {
      if (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name) throw archiveError('Archief bevat een gesanitiseerd traversalpad.', 422, 'ARCHIVE_PATH');
      const relativePath = safeEntryPath(entry.unsafeOriginalName || entry.name, entry.dir);
      if (!relativePath) continue;
      const mode = entryMode(entry);
      const type = mode & 0o170000;
      if (type === 0o120000 || (type && type !== 0o100000 && type !== 0o040000)) throw archiveError('Links en speciale bestanden zijn niet toegestaan in imports.', 422, 'ARCHIVE_LINK');
      const size = Number(entry._data?.uncompressedSize || 0);
      if (!Number.isSafeInteger(size) || size < 0 || size > policy.maxEntryBytes) throw archiveError('Archiefentry overschrijdt de bestandlimiet.', 413, 'ARCHIVE_LIMIT');
      if (relativePath.split('/').length > policy.maxDepth) throw archiveError('Archiefpad overschrijdt de maximale diepte.', 413, 'ARCHIVE_LIMIT');
      expandedBytes += size;
      if (!Number.isSafeInteger(expandedBytes) || expandedBytes > policy.maxExpandedBytes) throw archiveError('Archiefexpansie overschrijdt de totale limiet.', 413, 'ARCHIVE_LIMIT');
      entries.push({ relativePath, directory: Boolean(entry.dir), size, compressedSize: Number(entry._data?.compressedSize || 0) });
      if (entries.length > policy.maxEntries) throw archiveError('Archief bevat te veel entries.', 413, 'ARCHIVE_LIMIT');
    }
    if (archiveBytes > 0 && expandedBytes / archiveBytes > policy.maxExpansionRatio) throw archiveError('Archiefexpansieratio overschrijdt de veiligheidslimiet.', 413, 'ARCHIVE_LIMIT');
    return { entries, expandedBytes };
  }

  async function inspectZip(filename) {
    const { zip, archiveBytes } = await loadZip(filename);
    const inspected = inspectEntries(zip, archiveBytes);
    return { state: 'ready', archiveBytes, entryCount: inspected.entries.length, expandedBytes: inspected.expandedBytes, entries: inspected.entries };
  }

  async function inspectJob(jobId, owner) {
    const staging = stagingStore.openForInspection(jobId, owner);
    const sets = detectArchiveSets(staging.components);
    const results = [];
    for (const set of sets) {
      const base = { format: set.format, multipart: set.multipart, parts: set.parts.map(part => ({ relativePath: part.relativePath, part: part.part })), missingParts: set.missingParts };
      if (set.missingParts.length) { results.push({ ...base, state: 'missing-parts', reason: `Missing part(s): ${set.missingParts.join(', ')}` }); continue; }
      if (set.multipart) { results.push({ ...base, state: 'unavailable', reason: `Multipart ${set.format.toUpperCase()} requires a configured extraction adapter.` }); continue; }
      const capability = adapterCapability(set.format);
      if (!capability.available) { results.push({ ...base, state: 'unavailable', reason: capability.reason }); continue; }
      if (set.format !== 'zip') { results.push({ ...base, state: 'available', provider: capability.provider }); continue; }
      try {
        const filename = path.resolve(staging.payloadPath, ...set.parts[0].relativePath.split('/'));
        const inspection = await inspectZip(filename);
        results.push({ ...base, ...inspection, provider: capability.provider });
      } catch (error) {
        const classified = classifyZipError(error);
        results.push({ ...base, state: classified.code === 'ARCHIVE_ENCRYPTED' ? 'encrypted' : classified.code === 'ARCHIVE_CORRUPT' ? 'corrupt' : 'rejected', reason: classified.message, code: classified.code });
      }
    }
    return { jobId, capabilities: capabilities(), archives: results };
  }

  async function hashFile(filename) {
    const digest = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(filename)) digest.update(chunk);
    return digest.digest('hex');
  }

  function freeBytes(folder) {
    if (typeof availableBytes === 'function') return Number(availableBytes(folder));
    const stat = fs.statfsSync(folder);
    return Number(stat.bavail) * Number(stat.bsize);
  }

  async function extract({ jobId, owner, relativePath }) {
    const staging = stagingStore.openForInspection(jobId, owner);
    const normalized = sanitizeRelativePath(relativePath);
    const component = staging.components.find(item => item.relativePath === normalized);
    if (!component) throw archiveError('Archiefbestand hoort niet bij deze stagingjob.', 404, 'ARCHIVE_NOT_FOUND');
    if (archiveFormat(normalized) !== 'zip' || multipartDescriptor(normalized)) throw archiveError('Extractor voor dit archieftype is niet beschikbaar.', 409, 'ARCHIVE_UNAVAILABLE');
    const source = path.resolve(staging.payloadPath, ...normalized.split('/'));
    const { zip, archiveBytes } = await loadZip(source);
    const inspection = inspectEntries(zip, archiveBytes);
    const extractionId = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 24);
    const output = path.join(staging.payloadPath, '.inspection', extractionId);
    fs.mkdirSync(output, { recursive: true, mode: 0o750 });
    if (freeBytes(output) < inspection.expandedBytes) throw archiveError('Onvoldoende vrije stagingruimte voor archiefexpansie.', 507, 'ARCHIVE_SPACE');
    const journalFile = path.join(output, 'extraction.json');
    let journal = { schema: 1, archive: normalized, state: 'extracting', startedAt: now(), updatedAt: now(), completed: {} };
    try {
      const stored = JSON.parse(fs.readFileSync(journalFile, 'utf8'));
      if (stored.schema === 1 && stored.archive === normalized && stored.completed) journal = stored;
    } catch (_) {}
    const deadline = now() + policy.maxDurationMs;
    let resumedEntries = 0;
    const persist = () => {
      const temporary = `${journalFile}.tmp-${crypto.randomUUID()}`;
      fs.writeFileSync(temporary, JSON.stringify(journal), { mode: 0o600 });
      fs.renameSync(temporary, journalFile);
    };
    persist();
    try {
      for (const metadata of inspection.entries) {
        if (now() > deadline) throw archiveError('Archiefextractie overschreed de tijdslimiet.', 408, 'ARCHIVE_TIMEOUT');
        if (isCancelled({ jobId, relativePath: normalized })) throw archiveError('Archiefextractie is onderbroken.', 409, 'ARCHIVE_CANCELLED');
        const target = path.resolve(output, ...metadata.relativePath.split('/'));
        if (!target.startsWith(output + path.sep)) throw archiveError('Archiefpad verlaat extractieroot.', 422, 'ARCHIVE_PATH');
        if (metadata.directory) { fs.mkdirSync(target, { recursive: true, mode: 0o750 }); continue; }
        const completed = journal.completed[metadata.relativePath];
        if (completed && fs.existsSync(target) && fs.statSync(target).size === completed.size && await hashFile(target) === completed.sha256) { resumedEntries += 1; continue; }
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
        const buffer = await zip.files[metadata.relativePath].async('nodebuffer');
        if (buffer.length !== metadata.size || buffer.length > policy.maxEntryBytes) throw archiveError('Uitgepakte entry wijkt af van inspectie.', 422, 'ARCHIVE_SIZE');
        const temporary = `${target}.part-${crypto.randomUUID()}`;
        fs.writeFileSync(temporary, buffer, { mode: 0o600 });
        fs.renameSync(temporary, target);
        journal.completed[metadata.relativePath] = { size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
        journal.updatedAt = now();
        persist();
        emit('import:archive:progress', { jobId, archive: normalized, completedEntries: Object.keys(journal.completed).length, entryCount: inspection.entries.length });
      }
      journal.state = 'complete';
      journal.updatedAt = now();
      persist();
      return { jobId, archive: normalized, state: 'complete', entryCount: inspection.entries.length, expandedBytes: inspection.expandedBytes, resumedEntries, extractionId, originalRetained: fs.existsSync(source) };
    } catch (error) {
      journal.state = 'interrupted';
      journal.updatedAt = now();
      journal.error = { code: error.code || 'ARCHIVE_FAILED', message: String(error.message || '').slice(0, 500) };
      persist();
      throw error;
    }
  }

  return Object.freeze({ capabilities, detectArchiveSets, extract, inspectJob });
}

module.exports = { DEFAULT_LIMITS, archiveFormat, createArchiveWorkerService, detectArchiveSets, safeEntryPath };
