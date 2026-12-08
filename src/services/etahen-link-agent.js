'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ID = /^[A-Za-z0-9_-]{8,96}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function canonical(value) {
  const ancestors = new Set();
  const visit = (child, depth) => {
    if (depth > 32) fail('ETAHEN_CANONICAL_DEPTH', 'Envelope nesting exceeds the configured bound.');
    if (child === null || typeof child === 'string' || typeof child === 'boolean') return JSON.stringify(child);
    if (typeof child === 'number' && Number.isFinite(child)) return JSON.stringify(child);
    if (typeof child !== 'object') fail('ETAHEN_CANONICAL_VALUE', 'Envelope contains a non-JSON value.');
    if (ancestors.has(child)) fail('ETAHEN_CANONICAL_CYCLE', 'Envelope contains a cycle.');
    if (!Array.isArray(child) && Object.getPrototypeOf(child) !== Object.prototype) fail('ETAHEN_CANONICAL_VALUE', 'Envelope contains a non-plain object.');
    ancestors.add(child);
    const result = Array.isArray(child)
      ? `[${child.map(item => visit(item, depth + 1)).join(',')}]`
      : `{${Object.keys(child).sort().map(key => `${JSON.stringify(key)}:${visit(child[key], depth + 1)}`).join(',')}}`;
    ancestors.delete(child);
    return result;
  };
  return visit(value, 0);
}

function timingSafeHex(left, right) {
  if (!/^[a-f0-9]+$/.test(String(left)) || String(left).length !== String(right).length) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function createPairingService({ now = () => Date.now(), randomBytes = crypto.randomBytes, ttlMs = 120000, maxAttempts = 5, maxChallenges = 32 } = {}) {
  const challenges = new Map();
  const peers = new Map();
  const prune = () => {
    for (const [id, record] of challenges) if (record.used || record.expiresAt <= now()) challenges.delete(id);
    if (challenges.size >= maxChallenges) fail('ETAHEN_PAIRING_QUOTA', 'Pairing challenge quota reached.');
  };
  return Object.freeze({
    begin({ consoleId, runtimeEpoch }) {
      if (!ID.test(String(consoleId)) || !ID.test(String(runtimeEpoch))) fail('ETAHEN_PAIRING_IDENTITY', 'Invalid pairing identity.');
      prune();
      const challengeId = randomBytes(16).toString('hex');
      const nonce = randomBytes(32).toString('hex');
      const code = randomBytes(16).toString('base64url');
      const record = { challengeId, nonce, code, consoleId, runtimeEpoch, expiresAt: now() + ttlMs, used: false, attempts: 0 };
      challenges.set(challengeId, record);
      return Object.freeze({ challengeId, nonce, code, consoleId, runtimeEpoch, expiresAt: record.expiresAt });
    },
    confirm({ challengeId, peerId, peerPublicKeySha256, proof }) {
      const record = challenges.get(String(challengeId));
      if (!record || record.used || record.expiresAt <= now()) fail('ETAHEN_PAIRING_EXPIRED', 'Pairing challenge is unavailable.');
      record.attempts += 1;
      if (record.attempts > maxAttempts) { challenges.delete(record.challengeId); fail('ETAHEN_PAIRING_ATTEMPTS', 'Pairing attempt limit reached.'); }
      if (!ID.test(String(peerId)) || !SHA256.test(String(peerPublicKeySha256))) fail('ETAHEN_PAIRING_PEER', 'Invalid pairing peer.');
      const material = `${record.challengeId}|${record.nonce}|${peerId}|${peerPublicKeySha256}`;
      const expected = crypto.createHmac('sha256', record.code).update(material).digest('hex');
      if (!timingSafeHex(proof, expected)) fail('ETAHEN_PAIRING_PROOF', 'Pairing proof is invalid.');
      record.used = true;
      const sessionKey = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(record.code), Buffer.from(record.nonce, 'hex'), Buffer.from(material), 32)).toString('hex');
      const peer = Object.freeze({ peerId, peerPublicKeySha256, consoleId: record.consoleId, pairedAt: now(), sessionKey });
      peers.set(peerId, peer);
      return peer;
    },
    peer(peerId) {
      const peer = peers.get(String(peerId));
      if (!peer) return null;
      const { sessionKey: _sessionKey, ...publicPeer } = peer;
      return Object.freeze(publicPeer);
    },
  });
}

function pairingProof(challenge, { peerId, peerPublicKeySha256 }) {
  const material = `${challenge.challengeId}|${challenge.nonce}|${peerId}|${peerPublicKeySha256}`;
  return crypto.createHmac('sha256', challenge.code).update(material).digest('hex');
}

function signEnvelope(envelope, sessionKey) {
  if (!SHA256.test(String(sessionKey))) fail('ETAHEN_ENVELOPE_KEY', 'Invalid session key.');
  const unsigned = { ...envelope };
  delete unsigned.signature;
  return Object.freeze({ ...unsigned, signature: crypto.createHmac('sha256', Buffer.from(sessionKey, 'hex')).update(canonical(unsigned)).digest('hex') });
}

function createEnvelopeVerifier({ consoleId, runtimeEpoch, sessionKey, now = () => Date.now(), maxClockSkewMs = 30000, maxSeenNonces = 4096 } = {}) {
  const seen = new Map();
  return envelope => {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) fail('ETAHEN_ENVELOPE_INVALID', 'Invalid job envelope.');
    if (envelope.consoleId !== consoleId || envelope.runtimeEpoch !== runtimeEpoch) fail('ETAHEN_ENVELOPE_BINDING', 'Envelope targets another console or runtime.');
    if (!ID.test(String(envelope.jobId)) || !ID.test(String(envelope.nonce))) fail('ETAHEN_ENVELOPE_ID', 'Invalid envelope identity.');
    const issuedAt = Number(envelope.issuedAt); const expiresAt = Number(envelope.expiresAt);
    if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || issuedAt > now() + maxClockSkewMs || expiresAt <= now() || expiresAt - issuedAt > 300000) fail('ETAHEN_ENVELOPE_TIME', 'Envelope time window is invalid.');
    for (const [nonce, expiry] of seen) if (expiry <= now()) seen.delete(nonce);
    if (seen.has(envelope.nonce)) fail('ETAHEN_ENVELOPE_REPLAY', 'Envelope nonce was already used.');
    if (seen.size >= maxSeenNonces) fail('ETAHEN_ENVELOPE_QUOTA', 'Envelope replay cache quota reached.');
    const expected = signEnvelope(envelope, sessionKey).signature;
    if (!timingSafeHex(envelope.signature, expected)) fail('ETAHEN_ENVELOPE_SIGNATURE', 'Envelope signature is invalid.');
    seen.set(envelope.nonce, expiresAt);
    return Object.freeze({ ...envelope });
  };
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, /secret|token|password|sessionkey|code/i.test(key) ? '[REDACTED]' : redact(child)]));
}

function createStagingService({ root, stateFile = path.join(root, 'sessions.json'), maxArtifactBytes = 128 * 1024 * 1024 * 1024, maxTotalBytes = 256 * 1024 * 1024 * 1024, maxChunkBytes = 8 * 1024 * 1024, maxSessions = 4, now = () => Date.now() } = {}) {
  if (!path.isAbsolute(root)) fail('ETAHEN_STAGING_ROOT', 'Staging root must be absolute.');
  for (const limit of [maxArtifactBytes, maxTotalBytes, maxChunkBytes, maxSessions]) if (!Number.isSafeInteger(limit) || limit <= 0) fail('ETAHEN_STAGING_QUOTA', 'Staging quotas must be positive safe integers.');
  fs.mkdirSync(root, { recursive: true });
  const rootReal = fs.realpathSync(root);
  const resolvedStateFile = path.resolve(stateFile);
  if (path.dirname(resolvedStateFile) !== rootReal) fail('ETAHEN_STAGING_STATE', 'Staging state must remain inside its managed root.');
  if (fs.existsSync(resolvedStateFile) && fs.lstatSync(resolvedStateFile).isSymbolicLink()) fail('ETAHEN_STAGING_STATE', 'Staging state cannot be a symlink.');
  const load = () => { try { const parsed = JSON.parse(fs.readFileSync(resolvedStateFile, 'utf8')); return Array.isArray(parsed.sessions) ? parsed.sessions : []; } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
  let sessions = load();
  const persist = () => {
    const tmp = `${resolvedStateFile}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, sessions }, null, 2), { flag: 'wx' }); fs.renameSync(tmp, resolvedStateFile); }
    finally { try { fs.unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  };
  const safeFile = (id, suffix) => path.join(rootReal, `${id}${suffix}`);
  const find = id => { const item = sessions.find(entry => entry.sessionId === id); if (!item) fail('ETAHEN_STAGING_SESSION', 'Unknown staging session.'); return item; };
  const assertPartial = item => {
    const expected = safeFile(item.artifactId, `.${item.sessionId}.part`);
    const expectedFinal = safeFile(item.artifactId, '.bin');
    if (item.partialPath !== expected || item.finalPath !== expectedFinal || !ID.test(String(item.artifactId)) || !ID.test(String(item.sessionId))) fail('ETAHEN_STAGING_PATH', 'Staging path identity is invalid.');
    const stat = fs.lstatSync(expected);
    if (!stat.isFile() || stat.isSymbolicLink() || path.dirname(fs.realpathSync(expected)) !== rootReal) fail('ETAHEN_STAGING_PATH', 'Staging partial escaped its managed root.');
    return { partialPath: expected, stat };
  };
  const assertFinal = item => {
    const expected = safeFile(item.artifactId, '.bin');
    if (item.finalPath !== expected || !ID.test(String(item.artifactId))) fail('ETAHEN_STAGING_PATH', 'Final staging path identity is invalid.');
    const stat = fs.lstatSync(expected);
    if (!stat.isFile() || stat.isSymbolicLink() || path.dirname(fs.realpathSync(expected)) !== rootReal) fail('ETAHEN_STAGING_PATH', 'Final artifact escaped its managed root.');
    return { finalPath: expected, stat };
  };
  const hashFile = file => {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(maxChunkBytes, 8 * 1024 * 1024));
    const fd = fs.openSync(file, 'r');
    try { let count; while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count)); }
    finally { fs.closeSync(fd); }
    return hash.digest('hex');
  };
  return Object.freeze({
    create({ artifactId, size, sha256 }) {
      if (!ID.test(String(artifactId)) || !Number.isSafeInteger(size) || size <= 0 || size > maxArtifactBytes || !SHA256.test(String(sha256))) fail('ETAHEN_STAGING_ARTIFACT', 'Invalid staging artifact.');
      if (sessions.filter(item => !['staged', 'failed', 'cancelled'].includes(item.status)).length >= maxSessions) fail('ETAHEN_STAGING_QUOTA', 'Staging session quota reached.');
      if (sessions.filter(item => !['failed', 'cancelled'].includes(item.status)).reduce((total, item) => total + Number(item.size || 0), 0) + size > maxTotalBytes) fail('ETAHEN_STAGING_QUOTA', 'Staging byte quota reached.');
      const sessionId = crypto.randomUUID().replaceAll('-', '_');
      const partialPath = safeFile(artifactId, `.${sessionId}.part`);
      fs.writeFileSync(partialPath, Buffer.alloc(0), { flag: 'wx' });
      const item = { sessionId, artifactId, size, sha256, offset: 0, status: 'receiving', partialPath, finalPath: safeFile(artifactId, '.bin') };
      sessions.push(item); persist(); return Object.freeze({ ...item });
    },
    append({ sessionId, offset, bytes, chunkSha256 }) {
      const item = find(sessionId);
      if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail('ETAHEN_STAGING_CHUNK', 'Chunk must contain bytes.');
      const buffer = Buffer.from(bytes);
      if (buffer.length > maxChunkBytes) fail('ETAHEN_STAGING_CHUNK', 'Chunk exceeds the configured bound.');
      if (item.status !== 'receiving' || offset !== item.offset || !buffer.length || item.offset + buffer.length > item.size) fail('ETAHEN_STAGING_OFFSET', 'Invalid staging chunk.');
      const actual = crypto.createHash('sha256').update(buffer).digest('hex');
      if (!timingSafeHex(chunkSha256, actual)) fail('ETAHEN_STAGING_CHUNK_HASH', 'Chunk hash mismatch.');
      const checked = assertPartial(item);
      if (checked.stat.size !== item.offset) fail('ETAHEN_STAGING_OFFSET', 'Persisted staging offset does not match file evidence.');
      const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0);
      const fd = fs.openSync(checked.partialPath, flags);
      try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.size !== item.offset) fail('ETAHEN_STAGING_PATH', 'Staging partial changed during validation.');
        let written = 0;
        while (written < buffer.length) written += fs.writeSync(fd, buffer, written, buffer.length - written);
      } finally { fs.closeSync(fd); }
      item.offset += buffer.length; persist(); return Object.freeze({ sessionId, offset: item.offset, complete: item.offset === item.size });
    },
    finalize({ sessionId }) {
      const item = find(sessionId);
      if (item.status !== 'receiving' || item.offset !== item.size) fail('ETAHEN_STAGING_INCOMPLETE', 'Artifact is incomplete.');
      const checked = assertPartial(item);
      if (checked.stat.size !== item.size) fail('ETAHEN_STAGING_INCOMPLETE', 'Artifact size evidence is incomplete.');
      const partialPath = checked.partialPath; const actual = hashFile(partialPath);
      if (!timingSafeHex(actual, item.sha256)) { item.status = 'failed'; persist(); fail('ETAHEN_STAGING_HASH', 'Artifact hash mismatch.'); }
      if (fs.existsSync(item.finalPath)) fail('ETAHEN_STAGING_EXISTS', 'Final artifact already exists.');
      fs.renameSync(partialPath, item.finalPath); item.status = 'staged'; item.stagedAt = now(); persist(); return Object.freeze({ ...item, installed: false });
    },
    recover() {
      sessions = load().map(item => {
        if (item.status !== 'receiving') return item;
        try { const { stat } = assertPartial(item); if (stat.size > item.size) return { ...item, status: 'failed' }; return { ...item, offset: stat.size, status: 'interrupted' }; }
        catch (_) {
          try {
            const { stat } = assertFinal(item);
            if (stat.size === item.size && timingSafeHex(hashFile(item.finalPath), item.sha256)) return { ...item, offset: item.size, status: 'staged', stagedAt: now() };
          } catch (_) {}
          return { ...item, status: 'failed' };
        }
      }); persist(); return sessions.map(item => Object.freeze({ ...item }));
    },
    resume({ sessionId }) {
      const item = find(sessionId);
      if (item.status !== 'interrupted') fail('ETAHEN_STAGING_RESUME', 'Only an interrupted staging session can resume.');
      const { stat } = assertPartial(item);
      if (stat.size > item.size) fail('ETAHEN_STAGING_RESUME', 'Partial artifact exceeds its declared size.');
      item.offset = stat.size; item.status = 'receiving'; persist();
      return Object.freeze({ ...item });
    },
    list() { return sessions.map(item => Object.freeze({ ...item })); },
  });
}

module.exports = { canonical, createPairingService, pairingProof, signEnvelope, createEnvelopeVerifier, redact, createStagingService };
