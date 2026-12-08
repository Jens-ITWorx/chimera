'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { threadId } = require('worker_threads');

const TOKEN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const heldTokens = new Set();

function lockFailure(code, message) { return Object.assign(new Error(message), { code }); }
function parseMetadata(raw) {
  let value;
  try { value = JSON.parse(raw); } catch (_) { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1 || !Number.isSafeInteger(value.pid) || value.pid <= 0 || !Number.isSafeInteger(value.threadId) || value.threadId < 0 || !TOKEN.test(String(value.token)) || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) return null;
  return value;
}
function inspectLock(lockFile) {
  try {
    const stat = fs.lstatSync(lockFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 2 || stat.size > 1024) return { valid: false };
    const raw = fs.readFileSync(lockFile, 'utf8'); const metadata = parseMetadata(raw);
    return metadata ? { valid: true, raw, metadata } : { valid: false };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { valid: false };
  }
}
function processIsAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}
function restoreQuarantine(lockFile, quarantine) {
  if (fs.existsSync(lockFile)) return;
  try { fs.renameSync(quarantine, lockFile); return; } catch (_) { /* create a fail-closed tombstone below */ }
  try { fs.writeFileSync(lockFile, '{"schemaVersion":0,"recovery":"manual"}', { encoding: 'utf8', mode: 0o600, flag: 'wx' }); } catch (_) { /* caller still fails closed for this attempt */ }
}
function reclaimOrphan(lockFile, observed) {
  if (!observed?.valid) return false;
  const { metadata } = observed;
  if (metadata.pid === process.pid ? metadata.threadId !== threadId || heldTokens.has(metadata.token) : processIsAlive(metadata.pid)) return false;
  const quarantine = `${lockFile}.reclaim.${process.pid}.${crypto.randomUUID()}`;
  try { fs.renameSync(lockFile, quarantine); }
  catch (error) { if (error.code === 'ENOENT') return true; return false; }
  try {
    let moved;
    try { moved = fs.readFileSync(quarantine, 'utf8'); } catch (_) { restoreQuarantine(lockFile, quarantine); return false; }
    if (moved !== observed.raw) {
      restoreQuarantine(lockFile, quarantine);
      return false;
    }
    fs.unlinkSync(quarantine); return true;
  } catch (_) { restoreQuarantine(lockFile, quarantine); return false; }
}

function withExclusiveLock(file, busyCode, label, action) {
  const lockFile = `${file}.lock`; let fd; let token;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fd = fs.openSync(lockFile, 'wx', 0o600); token = crypto.randomUUID();
      const metadata = JSON.stringify({ schemaVersion: 1, pid: process.pid, threadId, token, createdAt: Date.now() });
      fs.writeFileSync(fd, metadata, 'utf8'); fs.fsyncSync(fd); heldTokens.add(token); break;
    } catch (error) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch (_) { /* best effort after incomplete acquisition */ }
        try { fs.unlinkSync(lockFile); } catch (_) { /* invalid partial lock remains fail-closed */ }
        fd = undefined;
      }
      if (error.code !== 'EEXIST') throw error;
      const observed = inspectLock(lockFile);
      if (attempt < 2 && reclaimOrphan(lockFile, observed)) continue;
      throw lockFailure(busyCode, `${label} is locked by another writer.`);
    }
  }
  if (fd === undefined) throw lockFailure(busyCode, `${label} is locked by another writer.`);
  let result; let actionError; let releaseError;
  try { result = action(); } catch (error) { actionError = error; }
  try {
    fs.closeSync(fd);
    const observed = inspectLock(lockFile);
    if (observed?.valid && observed.metadata.pid === process.pid && observed.metadata.threadId === threadId && observed.metadata.token === token) fs.unlinkSync(lockFile);
    else if (observed !== null) releaseError = lockFailure(busyCode, `${label} lock ownership changed before release.`);
  } catch (error) { releaseError = error; }
  finally { heldTokens.delete(token); }
  if (actionError) throw actionError;
  if (releaseError) { releaseError.lockActionCommitted = true; throw releaseError; }
  return result;
}

module.exports = { withExclusiveLock };
