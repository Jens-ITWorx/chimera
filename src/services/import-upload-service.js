'use strict';
const { L } = require('../core/localized-message');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const ACTIVE_STATES = new Set(['uploading', 'uploaded']);
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 1024,
  maxFileBytes: 32 * 1024 ** 3,
  maxSessionBytes: 64 * 1024 ** 3,
  maxUserBytes: 128 * 1024 ** 3,
  maxGlobalBytes: 256 * 1024 ** 3,
  maxChunkBytes: 16 * 1024 ** 2,
  ttlMs: 12 * 60 * 60 * 1000,
});

function uploadError(message, statusCode = 400, code = 'UPLOAD_INVALID', extra = {}) {
  return Object.assign(new Error(message), { statusCode, code, ...extra });
}

function sanitizeRelativePath(value) {
  const raw = String(value || '');
  if (!raw || raw.length > 1024 || /[\0\r\n]/.test(raw) || /^[A-Za-z]:/.test(raw) || /^[\\/]/.test(raw)) {
    throw uploadError(L('Invalid relative upload path.', 'Ongeldig relatief uploadpad.'));
  }
  const segments = raw.replace(/\\/g, '/').split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.length > 255 || /[ .]$/.test(segment) || WINDOWS_RESERVED.test(segment))) {
    throw uploadError(L('Invalid relative upload path.', 'Ongeldig relatief uploadpad.'));
  }
  return segments.join('/');
}

function boundedInteger(value, name, maximum) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > maximum) throw uploadError(`${name} valt buiten de toegestane limiet.`, 413, 'UPLOAD_QUOTA');
  return number;
}

function createImportUploadService({ root, limits = {}, now = () => Date.now(), emit = () => {} }) {
  const uploadRoot = path.resolve(String(root || ''));
  const policy = Object.freeze({ ...DEFAULT_LIMITS, ...limits });
  const sessions = new Map();
  const activeWrites = new Map();
  const pendingCleanup = new Set();
  fs.mkdirSync(uploadRoot, { recursive: true, mode: 0o750 });

  const sessionDir = id => path.join(uploadRoot, id);
  const journalPath = id => path.join(sessionDir(id), 'session.json');
  const filePath = (id, fileId) => path.join(sessionDir(id), `${fileId}.part`);

  function persist(session) {
    const target = journalPath(session.id);
    const temporary = `${target}.tmp-${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(session), { mode: 0o600 });
      fs.renameSync(temporary, target);
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch (cleanupError) { error.cleanupError = cleanupError; }
      throw error;
    }
  }

  function validStoredSession(value, expectedId) {
    return value && value.schema === 1 && value.id === expectedId && SESSION_ID.test(value.id)
      && typeof value.owner === 'string' && Array.isArray(value.files)
      && value.files.every(file => SESSION_ID.test(file.id) && sanitizeRelativePath(file.relativePath));
  }

  function load(id) {
    if (!SESSION_ID.test(String(id || ''))) throw uploadError(L('Upload session not found.', 'Uploadsessie niet gevonden.'), 404, 'UPLOAD_NOT_FOUND');
    if (sessions.has(id)) return sessions.get(id);
    try {
      const parsed = JSON.parse(fs.readFileSync(journalPath(id), 'utf8'));
      if (!validStoredSession(parsed, id)) throw new Error('invalid');
      sessions.set(id, parsed);
      return parsed;
    } catch (_) {
      throw uploadError(L('Upload session not found.', 'Uploadsessie niet gevonden.'), 404, 'UPLOAD_NOT_FOUND');
    }
  }

  for (const entry of fs.readdirSync(uploadRoot, { withFileTypes: true }).slice(0, 10000)) {
    if (!entry.isDirectory() || !SESSION_ID.test(entry.name)) continue;
    try {
      const session = load(entry.name);
      if (!ACTIVE_STATES.has(session.state) && session.files.some(file => fs.existsSync(filePath(session.id, file.id)))) {
        pendingCleanup.add(session.id);
      }
    } catch (_) {}
  }

  function ownedSession(id, owner) {
    const session = load(id);
    if (session.owner !== String(owner || '')) throw uploadError(L('Upload session not found.', 'Uploadsessie niet gevonden.'), 404, 'UPLOAD_NOT_FOUND');
    expireIfIdle(session);
    return session;
  }

  function assertActive(session) {
    if (!ACTIVE_STATES.has(session.state)) throw uploadError(`Uploadsessie is ${session.state}.`, 409, 'UPLOAD_INACTIVE');
  }

  function publicSession(session) {
    return {
      id: session.id,
      state: session.state,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      expiresAt: session.expiresAt,
      fileCount: session.files.length,
      bytesExpected: session.bytesExpected,
      bytesReceived: session.files.reduce((sum, file) => sum + file.offset, 0),
      files: session.files.map(file => ({
        id: file.id,
        relativePath: file.relativePath,
        size: file.size,
        offset: file.offset,
        complete: file.offset === file.size,
        sha256: file.sha256 || null,
      })),
    };
  }

  function reservedBytes(filter = () => true) {
    return [...sessions.values()]
      .filter(session => (ACTIVE_STATES.has(session.state) || pendingCleanup.has(session.id)) && filter(session))
      .reduce((sum, session) => sum + session.bytesExpected, 0);
  }

  function create({ owner, files }) {
    const normalizedOwner = String(owner || '');
    if (!normalizedOwner) throw uploadError(L('An authenticated owner is required.', 'Een geauthenticeerde eigenaar is vereist.'), 401, 'UPLOAD_AUTH');
    if (!Array.isArray(files) || !files.length || files.length > policy.maxFiles) throw uploadError(L('The number of upload files is outside the quota.', 'Het aantal uploadbestanden valt buiten de quota.'), 413, 'UPLOAD_QUOTA');
    const seen = new Set();
    const normalizedFiles = files.map(input => {
      const relativePath = sanitizeRelativePath(input && input.relativePath);
      const collisionKey = relativePath.toLocaleLowerCase('en-US');
      if (seen.has(collisionKey)) throw uploadError('Dubbel relatief uploadpad.', 409, 'UPLOAD_COLLISION');
      seen.add(collisionKey);
      const size = boundedInteger(input && input.size, 'Bestandsgrootte', policy.maxFileBytes);
      const sha256 = input && input.sha256 ? String(input.sha256).toLowerCase() : null;
      if (sha256 && !SHA256.test(sha256)) throw uploadError(L('Invalid SHA-256 for upload file.', 'Ongeldige SHA-256 voor uploadbestand.'));
      return { id: crypto.randomUUID(), relativePath, size, offset: 0, sha256 };
    });
    const bytesExpected = normalizedFiles.reduce((sum, file) => sum + file.size, 0);
    if (bytesExpected > policy.maxSessionBytes
      || reservedBytes(session => session.owner === normalizedOwner) + bytesExpected > policy.maxUserBytes
      || reservedBytes() + bytesExpected > policy.maxGlobalBytes) {
      throw uploadError('Uploadquota overschreden.', 413, 'UPLOAD_QUOTA');
    }
    const timestamp = now();
    const session = {
      schema: 1,
      id: crypto.randomUUID(),
      owner: normalizedOwner,
      state: normalizedFiles.every(file => file.size === 0) ? 'uploaded' : 'uploading',
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: timestamp + policy.ttlMs,
      bytesExpected,
      files: normalizedFiles,
    };
    fs.mkdirSync(sessionDir(session.id), { recursive: false, mode: 0o750 });
    for (const file of session.files) fs.closeSync(fs.openSync(filePath(session.id, file.id), 'wx', 0o600));
    persist(session);
    sessions.set(session.id, session);
    emit('import:upload:created', publicSession(session));
    return publicSession(session);
  }

  function get(id, owner) {
    return publicSession(ownedSession(id, owner));
  }

  function list(owner) {
    return [...sessions.values()].filter(session => session.owner === String(owner || '')).map(publicSession).sort((a, b) => b.createdAt - a.createdAt);
  }

  function openUploaded(id, owner) {
    const session = ownedSession(id, owner);
    assertActive(session);
    if (session.state !== 'uploaded') throw uploadError(L('Upload session is not complete yet.', 'Uploadsessie is nog niet volledig.'), 409, 'UPLOAD_INCOMPLETE');
    return {
      id: session.id,
      files: session.files.map(file => ({ ...file, path: filePath(session.id, file.id) })),
    };
  }

  async function hashStoredFile(target) {
    const digest = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(target)) digest.update(chunk);
    return digest.digest('hex');
  }

  async function writeChunk({ id, fileId, owner, offset, length, chunkSha256, stream }) {
    const session = ownedSession(id, owner);
    assertActive(session);
    if (session.expiresAt <= now()) throw inactiveWriteError();
    const file = session.files.find(item => item.id === fileId);
    if (!file) throw uploadError(L('Upload file not found.', 'Uploadbestand niet gevonden.'), 404, 'UPLOAD_NOT_FOUND');
    const parsedOffset = boundedInteger(offset, 'Upload-offset', file.size);
    const parsedLength = boundedInteger(length, 'Chunkgrootte', policy.maxChunkBytes);
    if (!parsedLength || parsedOffset !== file.offset || parsedOffset + parsedLength > file.size) {
      throw uploadError(L('Upload offset or chunk size does not match.', 'Upload-offset of chunkgrootte komt niet overeen.'), 409, 'UPLOAD_OFFSET', { expectedOffset: file.offset });
    }
    const expectedChunkHash = String(chunkSha256 || '').toLowerCase();
    if (!SHA256.test(expectedChunkHash)) throw uploadError(L('A valid X-Chunk-SHA256 header is required.', 'Een geldige X-Chunk-SHA256-header is vereist.'), 400, 'UPLOAD_HASH_REQUIRED');
    const writers = activeWrites.get(id) ?? new Set();
    if (writers.has(fileId)) throw uploadError(L('This file is already receiving a chunk.', 'Dit bestand ontvangt al een chunk.'), 409, 'UPLOAD_BUSY', { expectedOffset: file.offset });
    writers.add(fileId);
    activeWrites.set(id, writers);
    const target = filePath(id, fileId);
    let truncated = false;
    let failure;
    try {
      if (fs.statSync(target).size < parsedOffset) {
        throw uploadError(L('Staged upload data is incomplete.', 'De gestagede uploadgegevens zijn onvolledig.'), 409, 'UPLOAD_INCOMPLETE');
      }
      fs.truncateSync(target, parsedOffset);
      truncated = true;
      let received = 0;
      const digest = crypto.createHash('sha256');
      const guard = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          if (received > parsedLength) return callback(uploadError(L('Chunk is larger than announced.', 'Chunk is groter dan aangekondigd.'), 413, 'UPLOAD_QUOTA'));
          digest.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(stream, guard, fs.createWriteStream(target, { flags: 'r+', start: parsedOffset, mode: 0o600, flush: true }));
      if (received !== parsedLength) throw uploadError('Chunk is korter dan aangekondigd.', 400, 'UPLOAD_LENGTH');
      if (digest.digest('hex') !== expectedChunkHash) throw uploadError(L('Chunk hash does not match.', 'Chunk-hash komt niet overeen.'), 422, 'UPLOAD_HASH');
      const nextOffset = parsedOffset + received;
      if (nextOffset === file.size && file.sha256 && await hashStoredFile(target) !== file.sha256) throw uploadError(L('File hash does not match.', 'Bestandshash komt niet overeen.'), 422, 'UPLOAD_FILE_HASH');
      const updatedAt = now();
      if (session.expiresAt <= updatedAt || !ACTIVE_STATES.has(session.state)
        || activeWrites.get(id) !== writers || !writers.has(fileId) || file.offset !== parsedOffset) {
        throw inactiveWriteError();
      }
      const files = session.files.map(item => item === file ? { ...file, offset: nextOffset } : item);
      const state = files.every(item => item.offset === item.size) ? 'uploaded' : 'uploading';
      persist({ ...session, files, state, updatedAt });
      file.offset = nextOffset;
      session.updatedAt = updatedAt;
      session.state = state;
    } catch (error) {
      failure = error;
      if (truncated) {
        try { fs.truncateSync(target, parsedOffset); } catch (rollbackError) { error.rollbackError = rollbackError; }
      }
      throw error;
    } finally {
      writers.delete(fileId);
      if (!writers.size) activeWrites.delete(id);
      if (failure) {
        try { expireIfIdle(session); } catch (cleanupError) { failure.cleanupError = cleanupError; }
      }
    }
    const result = publicSession(session);
    emit('import:upload:progress', result);
    return result;
  }

  function inactiveWriteError() {
    return uploadError(L('Upload session expired before the chunk completed.', 'De uploadsessie verliep voordat de chunk voltooid was.'), 409, 'UPLOAD_INACTIVE');
  }

  function cleanupParts(session) {
    for (const file of session.files) fs.rmSync(filePath(session.id, file.id), { force: true });
    pendingCleanup.delete(session.id);
  }

  function terminate(session, state) {
    const updatedAt = now();
    persist({ ...session, state, updatedAt });
    session.state = state;
    session.updatedAt = updatedAt;
    pendingCleanup.add(session.id);
    cleanupParts(session);
    const result = publicSession(session);
    emit(`import:upload:${state}`, result);
    return result;
  }

  function cancel(id, owner) {
    const session = ownedSession(id, owner);
    assertActive(session);
    if (activeWrites.has(id)) throw uploadError(L('Wait until the active chunk has stopped.', 'Wacht tot de actieve chunk is gestopt.'), 409, 'UPLOAD_BUSY');
    return terminate(session, 'cancelled');
  }

  function expireIfIdle(session) {
    // The original absolute TTL still governs commits. Defer only deletion while a stream owns a part.
    if (!ACTIVE_STATES.has(session.state) || session.expiresAt > now() || activeWrites.has(session.id)) return false;
    terminate(session, 'expired');
    return true;
  }

  function expire() {
    let count = 0;
    const errors = [];
    for (const session of sessions.values()) {
      try {
        if (pendingCleanup.has(session.id)) cleanupParts(session);
        else if (expireIfIdle(session)) count += 1;
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Upload cleanup failed');
    return count;
  }

  return Object.freeze({ cancel, create, expire, get, list, openUploaded, writeChunk });
}

module.exports = { DEFAULT_LIMITS, createImportUploadService, sanitizeRelativePath };
