'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonical, redact } = require('./etahen-link-agent');
const { createFileJobJournal, integrityKeyId } = require('./etahen-link-orchestrator');
const { withExclusiveLock } = require('./etahen-link-lock');

const KEY_ID = /^key_[a-f0-9]{24}$/;
const HASH = /^[a-f0-9]{64}$/;
const EVENT = /^[a-z0-9][a-z0-9._-]{2,119}$/;
const DEDUPE = /^[A-Za-z0-9._:-]{1,160}$/;
const ROOT_SECRET = 'etahen.link.keyring.root';
const REGISTRY_SECRET = 'etahen.link.commitment-registry';
const JOURNAL_SECRET_PREFIX = 'etahen.link.journal.';
const JOURNAL_ANCHOR_PREFIX = 'etahen.link.journal-anchor.';
const AUDIT_ANCHOR_PREFIX = 'etahen.link.audit-anchor.';
const MAX_KEYRING_AUDIT_EVIDENCE = 128;
const MAX_AUDIT_DETAIL_BYTES = 64 * 1024;

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function timingSafeHex(left, right) {
  if (!HASH.test(String(left)) || !HASH.test(String(right))) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
function managedFile(file, root, label) {
  if (!file || !path.isAbsolute(file)) fail('ETAHEN_OPERATIONS_PATH', `${label} path must be absolute.`);
  const resolved = path.resolve(file); const managedRoot = path.resolve(root || path.dirname(resolved));
  fs.mkdirSync(managedRoot, { recursive: true, mode: 0o700 }); const realRoot = fs.realpathSync(managedRoot);
  if (path.dirname(resolved) !== realRoot) fail('ETAHEN_OPERATIONS_PATH', `${label} must remain directly inside its managed root.`);
  if (fs.existsSync(resolved)) {
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink() || path.dirname(fs.realpathSync(resolved)) !== realRoot) fail('ETAHEN_OPERATIONS_SYMLINK', `${label} cannot be a symlink or escape its managed root.`);
  }
  return Object.freeze({ file: resolved, root: realRoot });
}
function atomicJson(file, value, maxBytes, mode = 0o600) {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  if (Buffer.byteLength(serialized) > maxBytes) fail('ETAHEN_OPERATIONS_QUOTA', 'Managed etaHEN Link state exceeds its configured bound.');
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, 'wx', mode);
    try { fs.writeFileSync(fd, serialized, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function stateDigest(state, rootKey) { const copy = { ...state }; delete copy.stateHash; return crypto.createHmac('sha256', rootKey).update(canonical(copy)).digest('hex'); }
function secretBuffer(secrets, name, missingCode = 'ETAHEN_KEY_MISSING') {
  const raw = String(secrets.get(name) || '');
  if (!HASH.test(raw)) fail(missingCode, 'Required encrypted etaHEN Link key material is missing or invalid.');
  return Buffer.from(raw, 'hex');
}
function auditSealKey(key) { return crypto.createHmac('sha256', key).update('chimera-etahen-link-audit-seal-v1').digest(); }

function createEtahenLinkKeyring({ secrets, stateFile, root = null, now = () => Date.now(), randomBytes = crypto.randomBytes, audit = () => {}, maxPreviousKeys = 16, maxBytes = 128 * 1024 } = {}) {
  if (!secrets?.get || !secrets?.set || !secrets?.has) fail('ETAHEN_KEYRING_DEPENDENCY', 'Encrypted secrets interface is required.');
  if (typeof randomBytes !== 'function' || typeof audit !== 'function') fail('ETAHEN_KEYRING_DEPENDENCY', 'Key generator and audit sink are required.');
  if (!Number.isSafeInteger(maxPreviousKeys) || maxPreviousKeys < 1 || maxPreviousKeys > 64) fail('ETAHEN_KEYRING_QUOTA', 'Key retention bound is invalid.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 512 || maxBytes > 16 * 1024 * 1024) fail('ETAHEN_KEYRING_QUOTA', 'Keyring state bound is invalid.');
  const target = managedFile(stateFile, root, 'Keyring state');
  const maxRegistryBytes = maxBytes + 1024;
  function timestamp(minimum = 0) { const value = Number(now()); if (!Number.isSafeInteger(value) || value < minimum) fail('ETAHEN_KEYRING_TIME', 'Keyring clock is invalid or moved backwards.'); return value; }
  function material(purpose, revision) {
    const entropy = randomBytes(32); if (!Buffer.isBuffer(entropy) || entropy.length !== 32) fail('ETAHEN_KEYRING_ENTROPY', 'Key generator must return 32 bytes.');
    return crypto.createHash('sha256').update(entropy).update('\0').update(purpose).update('\0').update(String(revision)).digest();
  }
  function durableAudit(event, details, dedupeKey) {
    const type = String(event || ''); const identity = String(dedupeKey || '');
    if (!EVENT.test(type) || !DEDUPE.test(identity)) fail('ETAHEN_KEYRING_AUDIT', 'Keyring audit evidence identity is invalid.');
    let encoded; try { encoded = canonical(details ?? {}); } catch (_) { fail('ETAHEN_KEYRING_AUDIT', 'Keyring audit evidence details are invalid.'); }
    if (Buffer.byteLength(encoded) > MAX_AUDIT_DETAIL_BYTES) fail('ETAHEN_KEYRING_AUDIT', 'Keyring audit evidence exceeds its bound.');
    return { event: type, details: redact(JSON.parse(encoded)), dedupeKey: identity };
  }
  function appendAuditEvidence(next, event, details, dedupeKey) {
    const existing = next.auditEvidence || [];
    if (existing.length >= MAX_KEYRING_AUDIT_EVIDENCE) fail('ETAHEN_KEYRING_AUDIT_QUOTA', 'Keyring audit evidence retention is full.');
    return { ...next, auditEvidence: [...existing, durableAudit(event, details, dedupeKey)] };
  }
  const stateExists = fs.existsSync(target.file); const hasRootSecret = secrets.has(ROOT_SECRET); const hasRegistrySecret = secrets.has(REGISTRY_SECRET);
  let state; let rootKey; let restartRequired = false;
  function persist(next, expectedState = state, beforeWrite = null, afterRegistry = null, afterWrite = null) {
    if (restartRequired) fail('ETAHEN_KEYRING_RESTART_REQUIRED', 'etaHEN Link keyring must be reopened after an interrupted lock release.');
    try {
      return withExclusiveLock(target.file, 'ETAHEN_KEYRING_BUSY', 'etaHEN Link keyring', () => {
        if (expectedState === null) {
          if (fs.existsSync(target.file)) fail('ETAHEN_KEYRING_CONCURRENT', 'etaHEN Link keyring state was created by another writer.');
        } else {
          if (!fs.existsSync(target.file)) fail('ETAHEN_KEYRING_CONCURRENT', 'etaHEN Link keyring state disappeared during an update.');
          let current;
          try { const stat = fs.statSync(target.file); if (stat.size > maxBytes) fail('ETAHEN_KEYRING_CORRUPT', 'etaHEN Link keyring state exceeds its bound.'); current = validate(JSON.parse(fs.readFileSync(target.file, 'utf8'))); }
          catch (error) { if (error.code?.startsWith('ETAHEN_')) throw error; fail('ETAHEN_KEYRING_CORRUPT', 'etaHEN Link keyring state cannot be read.'); }
          if (current.revision !== expectedState.revision || !timingSafeHex(current.stateHash, expectedState.stateHash)) fail('ETAHEN_KEYRING_CONCURRENT', 'etaHEN Link keyring state changed in another writer.');
        }
        next.stateHash = stateDigest(next, rootKey);
        validate(next);
        if (Buffer.byteLength(`${JSON.stringify(next, null, 2)}\n`) > maxBytes) fail('ETAHEN_OPERATIONS_QUOTA', 'Managed etaHEN Link state exceeds its configured bound.');
        if (beforeWrite) beforeWrite();
        const registry = { schemaVersion: 1, previousStateHash: expectedState?.stateHash || '0'.repeat(64), state: clone(next) };
        const encodedRegistry = JSON.stringify(registry);
        if (Buffer.byteLength(encodedRegistry) > maxRegistryBytes) fail('ETAHEN_OPERATIONS_QUOTA', 'Encrypted etaHEN Link registry exceeds its configured bound.');
        secrets.set(REGISTRY_SECRET, encodedRegistry);
        if (afterRegistry) afterRegistry();
        atomicJson(target.file, next, maxBytes); state = next;
        if (afterWrite) {
          try { afterWrite(); }
          catch (error) { error.keyringCommitted = true; throw error; }
        }
      });
    } catch (error) {
      if (error.lockActionCommitted) { restartRequired = true; error.keyringCommitted = true; }
      throw error;
    }
  }
  function validate(raw) {
    const validSlot = slot => slot && KEY_ID.test(String(slot.keyId)) && Number.isSafeInteger(slot.createdAt) && slot.createdAt >= 0;
    const validPending = slot => {
      if (!validSlot(slot) || slot.fromKeyId !== raw.active?.keyId) return false;
      const phase = slot.phase ?? 'prepared';
      return phase === 'prepared' ? slot.targetJournalId == null : phase === 'rekeying' && /^journal_[a-f0-9]{24}$/.test(String(slot.targetJournalId));
    };
    const previous = raw?.previous;
    const auditAnchors = raw?.auditAnchors ?? {};
    const journalAnchors = raw?.journalAnchors ?? {};
    const auditEvidence = raw?.auditEvidence ?? [];
    const validAnchor = ([id, anchor]) => /^audit_[a-f0-9]{24}$/.test(id) && anchor && anchor.anchorId === id && Number.isSafeInteger(anchor.entryCount) && anchor.entryCount >= 0 && HASH.test(String(anchor.headHash)) && HASH.test(String(anchor.ledgerHash));
    const validJournalAnchor = ([id, anchor]) => /^journal_[a-f0-9]{24}$/.test(id) && anchor && anchor.anchorId === id && Number.isSafeInteger(anchor.generation) && anchor.generation >= 0 && HASH.test(String(anchor.fileHash)) && KEY_ID.test(String(anchor.keyId));
    const validEvidence = item => {
      if (!item || !EVENT.test(String(item.event)) || !DEDUPE.test(String(item.dedupeKey)) || !item.details || typeof item.details !== 'object' || Array.isArray(item.details) || !Object.keys(item).every(key => ['event', 'details', 'dedupeKey'].includes(key))) return false;
      try { const encoded = canonical(item.details); return Buffer.byteLength(encoded) <= MAX_AUDIT_DETAIL_BYTES && canonical(redact(JSON.parse(encoded))) === encoded; } catch (_) { return false; }
    };
    if (!raw || raw.schemaVersion !== 1 || !Number.isSafeInteger(raw.revision) || raw.revision < 1 || !validSlot(raw.active) || !Array.isArray(previous) || previous.length > maxPreviousKeys || !previous.every(slot => validSlot(slot) && Number.isSafeInteger(slot.retiredAt) && slot.retiredAt >= slot.createdAt) || (raw.pending !== null && !validPending(raw.pending)) || !auditAnchors || typeof auditAnchors !== 'object' || Array.isArray(auditAnchors) || Object.keys(auditAnchors).length > 32 || !Object.entries(auditAnchors).every(validAnchor) || !journalAnchors || typeof journalAnchors !== 'object' || Array.isArray(journalAnchors) || Object.keys(journalAnchors).length > 32 || !Object.entries(journalAnchors).every(validJournalAnchor) || !Array.isArray(auditEvidence) || auditEvidence.length > MAX_KEYRING_AUDIT_EVIDENCE || !auditEvidence.every(validEvidence) || new Set(auditEvidence.map(item => item.dedupeKey)).size !== auditEvidence.length || !Number.isSafeInteger(raw.updatedAt) || !timingSafeHex(raw.stateHash, stateDigest(raw, rootKey))) fail('ETAHEN_KEYRING_CORRUPT', 'etaHEN Link keyring state is invalid or unauthenticated.');
    const ids = [raw.active.keyId, ...(raw.pending ? [raw.pending.keyId] : []), ...previous.map(item => item.keyId)];
    if (new Set(ids).size !== ids.length) fail('ETAHEN_KEYRING_CORRUPT', 'etaHEN Link key identifiers are duplicated.');
    return raw;
  }
  function readState() {
    try { const stat = fs.statSync(target.file); if (stat.size > maxBytes) fail('ETAHEN_KEYRING_CORRUPT', 'etaHEN Link keyring state exceeds its bound.'); return validate(JSON.parse(fs.readFileSync(target.file, 'utf8'))); }
    catch (error) { if (error.code?.startsWith('ETAHEN_')) throw error; fail('ETAHEN_KEYRING_CORRUPT', 'etaHEN Link keyring state cannot be read.'); }
  }
  function readRegistry() {
    let encoded; let registry;
    try { encoded = String(secrets.get(REGISTRY_SECRET) || ''); if (!encoded || Buffer.byteLength(encoded) > maxRegistryBytes) fail('ETAHEN_KEYRING_REGISTRY', 'Encrypted etaHEN Link registry is missing or exceeds its bound.'); registry = JSON.parse(encoded); }
    catch (error) { if (error.code === 'ETAHEN_KEYRING_REGISTRY') throw error; fail('ETAHEN_KEYRING_REGISTRY', 'Encrypted etaHEN Link registry cannot be authenticated.'); }
    if (!registry || registry.schemaVersion !== 1 || !HASH.test(String(registry.previousStateHash))) fail('ETAHEN_KEYRING_REGISTRY', 'Encrypted etaHEN Link registry is invalid.');
    try { registry.state = validate(registry.state); }
    catch (_) { fail('ETAHEN_KEYRING_REGISTRY', 'Encrypted etaHEN Link registry state is invalid.'); }
    return registry;
  }
  if (stateExists) {
    if (!hasRootSecret) fail('ETAHEN_KEYRING_ROOT', 'Existing etaHEN Link keyring state requires its encrypted root key.');
    if (!hasRegistrySecret) fail('ETAHEN_KEYRING_REGISTRY', 'Existing etaHEN Link keyring state requires its encrypted commitment registry.');
    rootKey = secretBuffer(secrets, ROOT_SECRET, 'ETAHEN_KEYRING_ROOT');
    const publicState = readState(); const registry = readRegistry();
    if (registry.state.revision === publicState.revision && timingSafeHex(registry.state.stateHash, publicState.stateHash)) state = publicState;
    else if (registry.state.revision === publicState.revision + 1 && timingSafeHex(registry.previousStateHash, publicState.stateHash)) {
      withExclusiveLock(target.file, 'ETAHEN_KEYRING_BUSY', 'etaHEN Link keyring', () => {
        const current = readState();
        if (current.revision !== publicState.revision || !timingSafeHex(current.stateHash, publicState.stateHash)) fail('ETAHEN_KEYRING_CONCURRENT', 'etaHEN Link keyring state changed during registry recovery.');
        atomicJson(target.file, registry.state, maxBytes);
      });
      state = registry.state;
    } else fail('ETAHEN_KEYRING_REGISTRY', 'Encrypted etaHEN Link registry detected a public state rollback or fork.');
  } else if (hasRootSecret || hasRegistrySecret) {
    if (!hasRootSecret) fail('ETAHEN_KEYRING_ROOT', 'Encrypted etaHEN Link registry exists without its root key.');
    if (!hasRegistrySecret) fail('ETAHEN_KEYRING_REGISTRY', 'Encrypted etaHEN Link keys exist without their commitment registry.');
    rootKey = secretBuffer(secrets, ROOT_SECRET, 'ETAHEN_KEYRING_ROOT'); const registry = readRegistry();
    withExclusiveLock(target.file, 'ETAHEN_KEYRING_BUSY', 'etaHEN Link keyring', () => {
      if (fs.existsSync(target.file)) fail('ETAHEN_KEYRING_CONCURRENT', 'etaHEN Link keyring state was created by another writer.');
      atomicJson(target.file, registry.state, maxBytes);
    });
    state = registry.state;
  } else {
    rootKey = material('keyring-root', 0);
    const createdAt = timestamp(); const key = material('journal-active', 1); const keyId = integrityKeyId(key);
    state = appendAuditEvidence({ schemaVersion: 1, revision: 1, active: { keyId, createdAt }, pending: null, previous: [], auditAnchors: {}, journalAnchors: {}, auditEvidence: [], updatedAt: createdAt, stateHash: '0'.repeat(64) }, 'etahen.link.keyring.bootstrapped', { keyId, outcome: 'allowed' }, `keyring_bootstrapped_${keyId}`);
    persist(state, null, () => secrets.set(`${JOURNAL_SECRET_PREFIX}${keyId}`, key.toString('hex')), () => secrets.set(ROOT_SECRET, rootKey.toString('hex')));
  }
  const deliveredAuditEvidence = new Set();
  function flushAuditEvidence() {
    let delivered = 0;
    for (const item of state.auditEvidence || []) {
      if (deliveredAuditEvidence.has(item.dedupeKey)) continue;
      audit(item.event, Object.freeze(clone(item.details)), Object.freeze({ dedupeKey: item.dedupeKey })); deliveredAuditEvidence.add(item.dedupeKey); delivered += 1;
    }
    return Object.freeze({ delivered });
  }
  flushAuditEvidence();
  function descriptor(slot, purpose) {
    if (!slot) fail('ETAHEN_KEY_UNKNOWN', 'Unknown etaHEN Link key identifier.');
    const key = secretBuffer(secrets, `${JOURNAL_SECRET_PREFIX}${slot.keyId}`);
    if (integrityKeyId(key) !== slot.keyId) fail('ETAHEN_KEY_MISMATCH', 'Encrypted etaHEN Link key does not match its identifier.');
    return Object.freeze({ keyId: slot.keyId, key, purpose });
  }
  function status() { return Object.freeze({ schemaVersion: state.schemaVersion, revision: state.revision, activeKeyId: state.active.keyId, pending: state.pending ? Object.freeze({ keyId: state.pending.keyId, createdAt: state.pending.createdAt, fromKeyId: state.pending.fromKeyId, reason: state.pending.reason, phase: state.pending.phase ?? 'prepared', targetJournalId: state.pending.targetJournalId ?? null }) : null, previousKeyIds: Object.freeze(state.previous.map(item => item.keyId)), updatedAt: state.updatedAt }); }
  function prepareRotation(input = {}) {
    if (state.pending) fail('ETAHEN_KEY_ROTATION_PENDING', 'A journal key rotation is already pending.');
    if (Object.keys(state.journalAnchors || {}).length > 1) fail('ETAHEN_KEYRING_JOURNAL', 'Key rotation requires exactly one durable managed journal.');
    if (state.previous.length >= maxPreviousKeys) fail('ETAHEN_KEYRING_RETENTION', 'Retained audit keys must be archived before another rotation.');
    const reason = String(input.reason || '').replace(/[\0\r\n]+/g, ' ').trim().slice(0, 160);
    if (reason.length < 3) fail('ETAHEN_KEY_ROTATION_REASON', 'Journal key rotation requires a bounded reason.');
    const createdAt = timestamp(state.updatedAt); const key = material('journal-rotation', state.revision + 1); const keyId = integrityKeyId(key);
    if (keyId === state.active.keyId) fail('ETAHEN_KEYRING_ENTROPY', 'Replacement key must differ from the active key.');
    const next = appendAuditEvidence({ ...state, revision: state.revision + 1, pending: { keyId, createdAt, fromKeyId: state.active.keyId, reason, phase: 'prepared', targetJournalId: null }, updatedAt: createdAt }, 'etahen.link.keyring.rotation-prepared', { keyId, fromKeyId: state.active.keyId, reason, outcome: 'allowed' }, `keyring_rotation_prepared_${keyId}_r${state.revision + 1}`);
    persist(next, state, () => secrets.set(`${JOURNAL_SECRET_PREFIX}${keyId}`, key.toString('hex')));
    state = next; flushAuditEvidence();
    return Object.freeze({ keyId, fromKeyId: state.active.keyId, createdAt, reason });
  }
  function finalizePending(outcome) {
    if (!state.pending) fail('ETAHEN_KEY_ROTATION_STATE', 'No journal key rotation is pending.');
    const completedAt = timestamp(state.updatedAt); const pending = state.pending; const retired = { ...state.active, retiredAt: completedAt };
    if ((pending.phase ?? 'prepared') !== 'rekeying') fail('ETAHEN_KEYRING_JOURNAL', 'A prepared rotation cannot commit before its journal target is durably bound.');
    const anchors = Object.keys(state.journalAnchors || {}); const targetAnchor = state.journalAnchors?.[pending.targetJournalId];
    if (anchors.length !== 1 || anchors[0] !== pending.targetJournalId || targetAnchor?.keyId !== pending.keyId) fail('ETAHEN_KEYRING_JOURNAL', 'Target journal rekey is not durably committed.');
    const next = appendAuditEvidence({ ...state, revision: state.revision + 1, active: { keyId: pending.keyId, createdAt: pending.createdAt }, pending: null, previous: [...state.previous, retired], updatedAt: completedAt }, 'etahen.link.keyring.rotation-committed', { keyId: pending.keyId, retiredKeyId: retired.keyId, outcome }, `keyring_rotation_committed_${pending.keyId}_r${state.revision + 1}`);
    persist(next); state = next; flushAuditEvidence();
    return Object.freeze({ ...status(), outcome });
  }
  function commitRotation(journal) {
    if (!state.pending) fail('ETAHEN_KEY_ROTATION_STATE', 'No journal key rotation is pending.');
    if (!journal?.rotateIntegrityKey || !journal?.integrity) fail('ETAHEN_KEYRING_JOURNAL', 'A rekey-capable journal is required.');
    const integrity = journal.integrity(); const anchorIds = Object.keys(state.journalAnchors || {});
    const commitmentId = String(integrity.commitmentId || ''); const phase = state.pending.phase ?? 'prepared';
    if (!/^journal_[a-f0-9]{24}$/.test(commitmentId) || anchorIds.length > 1 || anchorIds.length === 1 && anchorIds[0] !== commitmentId) fail('ETAHEN_KEYRING_JOURNAL', 'Journal is not the sole managed journal bound to the active key.');
    if (phase === 'rekeying' && state.pending.targetJournalId !== commitmentId) fail('ETAHEN_KEYRING_JOURNAL', 'A rotation target cannot be changed after its durable binding checkpoint.');
    if (integrity.keyId !== state.active.keyId && !(phase === 'rekeying' && integrity.keyId === state.pending.keyId)) fail('ETAHEN_KEYRING_JOURNAL', 'Journal key does not match the in-flight rotation state.');
    if (phase === 'prepared') {
      const rekeyAt = timestamp(state.updatedAt); const pendingKeyId = state.pending.keyId;
      const rekeying = appendAuditEvidence({ ...state, revision: state.revision + 1, pending: { ...state.pending, phase: 'rekeying', targetJournalId: commitmentId }, updatedAt: rekeyAt }, 'etahen.link.keyring.rotation-rekeying', { keyId: pendingKeyId, fromKeyId: state.active.keyId, targetJournalId: commitmentId, outcome: 'checkpointed' }, `keyring_rotation_rekeying_${pendingKeyId}_r${state.revision + 1}`);
      persist(rekeying); state = rekeying; flushAuditEvidence();
    }
    if (integrity.keyId === state.active.keyId) journal.rotateIntegrityKey(descriptor(state.pending, 'journal-pending'));
    return finalizePending('rotation-committed');
  }
  function reconcileJournalKey(keyId, journalId = null) {
    const current = String(keyId || ''); if (!KEY_ID.test(current)) fail('ETAHEN_KEY_UNKNOWN', 'Journal key identifier is invalid.');
    if (!state.pending) {
      if (current !== state.active.keyId) fail('ETAHEN_KEYRING_JOURNAL', 'Journal key does not match the active keyring state.');
      return Object.freeze({ outcome: 'already-consistent', activeKeyId: current });
    }
    if ((state.pending.phase ?? 'prepared') === 'rekeying') {
      if (String(journalId || '') !== state.pending.targetJournalId) fail('ETAHEN_KEYRING_JOURNAL', 'Only the bound rotation target may reconcile an in-flight rekey.');
      const targetAnchor = state.journalAnchors?.[state.pending.targetJournalId];
      if (targetAnchor && targetAnchor.keyId !== current) fail('ETAHEN_KEYRING_JOURNAL', 'Reported journal key conflicts with the durable target commitment.');
    }
    if (current === state.pending.keyId) return finalizePending('pending-committed');
    if (current === state.active.keyId) {
      const pending = state.pending; const completedAt = timestamp(state.updatedAt);
      const next = appendAuditEvidence({ ...state, revision: state.revision + 1, pending: null, updatedAt: completedAt }, 'etahen.link.keyring.rotation-aborted', { keyId: pending.keyId, activeKeyId: state.active.keyId, outcome: 'pending-aborted' }, `keyring_rotation_aborted_${pending.keyId}_r${state.revision + 1}`);
      try { persist(next, state, null, null, () => secrets.set(`${JOURNAL_SECRET_PREFIX}${pending.keyId}`, '')); }
      catch (error) { if (error.keyringCommitted) state = next; throw error; }
      state = next; flushAuditEvidence();
      return Object.freeze({ outcome: 'pending-aborted', activeKeyId: state.active.keyId });
    }
    fail('ETAHEN_KEYRING_JOURNAL', 'Journal key matches neither active nor pending key state.');
  }
  function resolveJournalKey(keyId) {
    const current = String(keyId || '');
    if (current === state.active.keyId) return descriptor(state.active, 'journal-active');
    if (state.pending?.keyId === current) return descriptor(state.pending, 'journal-pending');
    if (state.previous.some(item => item.keyId === current)) fail('ETAHEN_KEY_RETIRED', 'Retired journal keys cannot reopen the active journal.');
    fail('ETAHEN_KEY_UNKNOWN', 'Unknown etaHEN Link journal key.');
  }
  function resolvePendingKey(keyId) {
    if (state.pending?.keyId !== String(keyId || '')) fail('ETAHEN_KEY_UNKNOWN', 'Unknown pending etaHEN Link key.');
    return descriptor(state.pending, 'journal-pending');
  }
  function resolveAuditKey(keyId) {
    const current = String(keyId || ''); const slot = current === state.active.keyId ? state.active : state.pending?.keyId === current ? state.pending : state.previous.find(item => item.keyId === current);
    return descriptor(slot, 'audit');
  }
  function journalAnchor(anchorId) {
    const id = String(anchorId || ''); if (!/^journal_[a-f0-9]{24}$/.test(id)) fail('ETAHEN_JOURNAL_ANCHOR', 'Journal anchor identifier is invalid.');
    const authoritative = state.journalAnchors?.[id] || null; let mirrored = null;
    try { const raw = String(secrets.get(`${JOURNAL_ANCHOR_PREFIX}${id}`) || ''); if (raw) mirrored = JSON.parse(raw); }
    catch (error) { fail('ETAHEN_JOURNAL_ANCHOR', 'Encrypted journal commitment cannot be authenticated.'); }
    if (mirrored && (mirrored.schemaVersion !== 1 || mirrored.anchorId !== id || !Number.isSafeInteger(mirrored.generation) || mirrored.generation < 0 || !HASH.test(String(mirrored.previousFileHash)) || !HASH.test(String(mirrored.fileHash)) || !KEY_ID.test(String(mirrored.keyId)))) fail('ETAHEN_JOURNAL_ANCHOR', 'Encrypted journal commitment is invalid.');
    if (!authoritative) return mirrored ? Object.freeze({ ...clone(mirrored), pending: true }) : null;
    const anchor = { schemaVersion: 1, ...authoritative };
    if (!mirrored) fail('ETAHEN_JOURNAL_ANCHOR', 'Encrypted journal commitment is missing for durable replay evidence.');
    if (mirrored.generation === anchor.generation && mirrored.fileHash === anchor.fileHash && mirrored.keyId === anchor.keyId) return Object.freeze({ ...clone(anchor), pending: false });
    if (mirrored.generation === anchor.generation + 1 && mirrored.previousFileHash === anchor.fileHash) return Object.freeze({ ...clone(mirrored), pending: true });
    fail('ETAHEN_JOURNAL_ANCHOR', 'Journal commitment rollback or fork was detected.');
  }
  function writeJournalAnchor(anchorId, value) {
    const id = String(anchorId || '');
    if (!/^journal_[a-f0-9]{24}$/.test(id) || !value || !Number.isSafeInteger(value.generation) || value.generation < 0 || !HASH.test(String(value.previousFileHash)) || !HASH.test(String(value.fileHash)) || !KEY_ID.test(String(value.keyId))) fail('ETAHEN_JOURNAL_ANCHOR', 'Journal commitment value is invalid.');
    const phase = state.pending?.phase ?? 'prepared'; const pendingTargetWrite = phase === 'rekeying' && state.pending.targetJournalId === id && value.keyId === state.pending.keyId;
    if (value.keyId !== state.active.keyId && !pendingTargetWrite) fail('ETAHEN_KEYRING_JOURNAL', 'Journal commitments require the active key or the bound pending rotation key.');
    if (phase === 'rekeying' && state.pending.targetJournalId !== id) fail('ETAHEN_KEYRING_JOURNAL', 'Unrelated journal commitments are blocked during an in-flight rekey.');
    const anchor = { schemaVersion: 1, anchorId: id, generation: value.generation, fileHash: value.fileHash, keyId: value.keyId }; const current = state.journalAnchors?.[id] || null;
    if (!current && Object.keys(state.journalAnchors || {}).length >= 32) fail('ETAHEN_KEYRING_RETENTION', 'Managed journal commitment retention is full.');
    if (current && current.generation === anchor.generation && current.fileHash === anchor.fileHash && current.keyId === anchor.keyId) {
      const observed = journalAnchor(id); if (observed.pending) fail('ETAHEN_JOURNAL_ANCHOR', 'A newer journal commitment is already staged.'); return Object.freeze(anchor);
    }
    const staged = journalAnchor(id);
    if (staged?.pending && (staged.generation !== anchor.generation || staged.fileHash !== anchor.fileHash || staged.keyId !== anchor.keyId || staged.previousFileHash !== value.previousFileHash)) fail('ETAHEN_JOURNAL_ANCHOR', 'A different journal commitment is already staged.');
    const validAdvance = current ? anchor.generation === current.generation + 1 && value.previousFileHash === current.fileHash : value.previousFileHash === '0'.repeat(64);
    if (!validAdvance) fail('ETAHEN_JOURNAL_ANCHOR', 'Journal commitment must advance the authenticated file chain.');
    const updatedAt = timestamp(state.updatedAt); const next = { ...state, revision: state.revision + 1, journalAnchors: { ...(state.journalAnchors || {}), [id]: { anchorId: id, generation: anchor.generation, fileHash: anchor.fileHash, keyId: anchor.keyId } }, updatedAt };
    const mirror = { schemaVersion: 1, anchorId: id, generation: anchor.generation, previousFileHash: value.previousFileHash, fileHash: anchor.fileHash, keyId: anchor.keyId };
    persist(next, state, () => secrets.set(`${JOURNAL_ANCHOR_PREFIX}${id}`, JSON.stringify(mirror))); state = next; return Object.freeze(anchor);
  }
  function auditAnchor(anchorId) {
    const id = String(anchorId || ''); if (!/^audit_[a-f0-9]{24}$/.test(id)) fail('ETAHEN_AUDIT_ANCHOR', 'Audit anchor identifier is invalid.');
    const authoritative = state.auditAnchors?.[id] || null;
    let mirrored = null;
    try { const raw = String(secrets.get(`${AUDIT_ANCHOR_PREFIX}${id}`) || ''); if (raw) mirrored = JSON.parse(raw); }
    catch (error) { fail('ETAHEN_AUDIT_ANCHOR', 'Encrypted audit anchor mirror cannot be authenticated.'); }
    const stagedMirror = mirrored?.schemaVersion === 2 && HASH.test(String(mirrored.previousHeadHash));
    if (mirrored && (![1, 2].includes(mirrored.schemaVersion) || mirrored.anchorId !== id || !Number.isSafeInteger(mirrored.entryCount) || mirrored.entryCount < 1 || !HASH.test(String(mirrored.headHash)) || !HASH.test(String(mirrored.ledgerHash)) || mirrored.schemaVersion === 2 && !stagedMirror)) fail('ETAHEN_AUDIT_ANCHOR', 'Encrypted audit anchor mirror is invalid.');
    if (!authoritative) {
      if (stagedMirror && mirrored.entryCount === 1 && mirrored.previousHeadHash === '0'.repeat(64)) return Object.freeze({ ...clone(mirrored), pending: true });
      if (mirrored) fail('ETAHEN_AUDIT_ANCHOR', 'Encrypted audit anchor has no authenticated keyring commitment.');
      return null;
    }
    const anchor = { schemaVersion: 1, ...authoritative };
    if (!mirrored) fail('ETAHEN_AUDIT_ANCHOR', 'Encrypted audit anchor mirror is missing for committed evidence.');
    if (mirrored.entryCount === anchor.entryCount && mirrored.headHash === anchor.headHash && mirrored.ledgerHash === anchor.ledgerHash) return Object.freeze({ ...clone(anchor), pending: false });
    if (stagedMirror && mirrored.entryCount === anchor.entryCount + 1 && mirrored.previousHeadHash === anchor.headHash) return Object.freeze({ ...clone(mirrored), pending: true });
    fail('ETAHEN_AUDIT_ANCHOR', 'Authenticated audit anchor rollback or fork was detected.');
  }
  function writeAuditAnchor(anchorId, value) {
    const id = String(anchorId || ''); if (!/^audit_[a-f0-9]{24}$/.test(id) || !value || !Number.isSafeInteger(value.entryCount) || value.entryCount < 1 || !HASH.test(String(value.previousHeadHash)) || !HASH.test(String(value.headHash)) || !HASH.test(String(value.ledgerHash))) fail('ETAHEN_AUDIT_ANCHOR', 'Audit anchor value is invalid.');
    const anchor = { schemaVersion: 1, anchorId: id, entryCount: value.entryCount, headHash: value.headHash, ledgerHash: value.ledgerHash };
    const current = state.auditAnchors?.[id] || null;
    if (!current && Object.keys(state.auditAnchors || {}).length >= 32) fail('ETAHEN_KEYRING_RETENTION', 'Authenticated audit commitment retention is full.');
    if (current && current.entryCount === anchor.entryCount && current.headHash === anchor.headHash && current.ledgerHash === anchor.ledgerHash) {
      const observed = auditAnchor(id); if (observed.pending) fail('ETAHEN_AUDIT_ANCHOR', 'A newer audit anchor is already staged.'); return Object.freeze(anchor);
    }
    const staged = auditAnchor(id);
    if (staged?.pending && (staged.entryCount !== anchor.entryCount || staged.previousHeadHash !== value.previousHeadHash || staged.headHash !== anchor.headHash || staged.ledgerHash !== anchor.ledgerHash)) fail('ETAHEN_AUDIT_ANCHOR', 'A different audit anchor is already staged.');
    const validAdvance = current
      ? anchor.entryCount === current.entryCount + 1 && value.previousHeadHash === current.headHash
      : anchor.entryCount === 1 && value.previousHeadHash === '0'.repeat(64);
    if (!validAdvance) fail('ETAHEN_AUDIT_ANCHOR', 'Audit anchor must advance exactly one authenticated record.');
    const updatedAt = timestamp(state.updatedAt); const next = { ...state, revision: state.revision + 1, auditAnchors: { ...(state.auditAnchors || {}), [id]: { anchorId: id, entryCount: anchor.entryCount, headHash: anchor.headHash, ledgerHash: anchor.ledgerHash } }, updatedAt };
    const mirror = { schemaVersion: 2, anchorId: id, entryCount: anchor.entryCount, previousHeadHash: value.previousHeadHash, headHash: anchor.headHash, ledgerHash: anchor.ledgerHash };
    persist(next, state, () => secrets.set(`${AUDIT_ANCHOR_PREFIX}${id}`, JSON.stringify(mirror))); state = next; return Object.freeze(anchor);
  }
  return Object.freeze({ status, prepareRotation, commitRotation, reconcileJournalKey, resolveJournalKey, resolvePendingKey, resolveAuditKey, journalAnchor, writeJournalAnchor, auditAnchor, writeAuditAnchor, reconcileAudit: flushAuditEvidence, activeKey: () => descriptor(state.active, 'journal-active') });
}

function inspectJournalKeyId(file, root, maxBytes = 8 * 1024 * 1024) {
  const target = managedFile(file, root, 'Job journal'); if (!fs.existsSync(target.file)) return null;
  const stat = fs.statSync(target.file); if (stat.size > maxBytes) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal exceeds its configured bound.');
  let parsed; try { parsed = JSON.parse(fs.readFileSync(target.file, 'utf8')); } catch (_) { fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal cannot be read.'); }
  if (parsed?.schemaVersion === 2) return null;
  if (parsed?.schemaVersion !== 3 || parsed.integrity?.algorithm !== 'hmac-sha256' || !KEY_ID.test(String(parsed.integrity?.keyId))) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal integrity header is invalid.');
  return parsed.integrity.keyId;
}
function openManagedEtahenLinkJournal({ file, root = null, keyring, now = () => Date.now(), maxJobs, maxBytes } = {}) {
  if (!keyring?.status || !keyring?.resolveJournalKey || !keyring?.reconcileJournalKey || !keyring?.journalAnchor || !keyring?.writeJournalAnchor) fail('ETAHEN_KEYRING_DEPENDENCY', 'Managed journal requires an etaHEN Link keyring and durable commitment store.');
  const target = managedFile(file, root, 'Job journal'); const anchorId = `journal_${crypto.createHash('sha256').update(target.file).digest('hex').slice(0, 24)}`;
  const headerKeyId = inspectJournalKeyId(target.file, target.root, maxBytes); let anchor = keyring.journalAnchor(anchorId); const keyId = headerKeyId || anchor?.keyId || keyring.status().activeKeyId;
  const descriptor = keyring.resolveJournalKey(keyId);
  if (!headerKeyId && !anchor && !fs.existsSync(target.file)) {
    const emptyHash = '0'.repeat(64);
    keyring.writeJournalAnchor(anchorId, { generation: 0, previousFileHash: emptyHash, fileHash: emptyHash, keyId: descriptor.keyId });
    anchor = keyring.journalAnchor(anchorId);
    if (!anchor || anchor.pending || anchor.generation !== 0 || anchor.fileHash !== emptyHash || anchor.keyId !== descriptor.keyId) fail('ETAHEN_JOURNAL_ANCHOR', 'Empty managed journal registration did not commit durably.');
  }
  const commitment = { read: () => keyring.journalAnchor(anchorId), write: value => keyring.writeJournalAnchor(anchorId, value) };
  const journal = createFileJobJournal({ file: target.file, root: target.root, integrityKey: descriptor.key, integrityKeyId: descriptor.keyId, commitment, commitmentId: anchorId, now, maxJobs, maxBytes });
  const reconciliation = keyring.reconcileJournalKey(journal.integrity().keyId, anchorId);
  return Object.freeze({ journal, reconciliation });
}

function createEtahenLinkAuditLedger({ file, root = null, keyring, now = () => Date.now(), maxEntries = 4096, maxBytes = 8 * 1024 * 1024, maxDetailBytes = 64 * 1024 } = {}) {
  if (!keyring?.activeKey || !keyring?.resolveAuditKey || !keyring?.auditAnchor || !keyring?.writeAuditAnchor) fail('ETAHEN_AUDIT_DEPENDENCY', 'Authenticated audit requires an etaHEN Link keyring.');
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 65536 || !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || !Number.isSafeInteger(maxDetailBytes) || maxDetailBytes < 256) fail('ETAHEN_AUDIT_QUOTA', 'Audit bounds are invalid.');
  const target = managedFile(file, root, 'Audit ledger');
  const anchorId = `audit_${crypto.createHash('sha256').update(target.file).digest('hex').slice(0, 24)}`;
  function digest(entry, key) { const copy = { ...entry }; delete copy.recordHash; return crypto.createHmac('sha256', key).update(canonical(copy)).digest('hex'); }
  function ledgerDigest(ledger, key) { const copy = { ...ledger }; delete copy.ledgerHash; return crypto.createHmac('sha256', key).update(canonical(copy)).digest('hex'); }
  function validate(state) {
    if (!state || state.schemaVersion !== 1 || !Array.isArray(state.entries) || state.entries.length > maxEntries || state.entryCount !== state.entries.length || !HASH.test(String(state.headHash)) || !KEY_ID.test(String(state.ledgerKeyId)) || !HASH.test(String(state.ledgerHash))) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger is invalid.');
    const ledgerKey = auditSealKey(keyring.resolveAuditKey(state.ledgerKeyId).key);
    if (!timingSafeHex(state.ledgerHash, ledgerDigest(state, ledgerKey))) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger header or tail has been tampered with.');
    let previousHash = '0'.repeat(64); const dedupe = new Set();
    for (let index = 0; index < state.entries.length; index += 1) {
      const entry = state.entries[index];
      if (!entry || entry.sequence !== index + 1 || !EVENT.test(String(entry.event)) || !KEY_ID.test(String(entry.keyId)) || !Number.isSafeInteger(entry.at) || entry.at < 0 || entry.previousHash !== previousHash || !HASH.test(String(entry.recordHash)) || (entry.dedupeKey !== null && !DEDUPE.test(String(entry.dedupeKey))) || (entry.dedupeKey && dedupe.has(entry.dedupeKey))) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit entry is invalid.');
      const key = auditSealKey(keyring.resolveAuditKey(entry.keyId).key); if (!timingSafeHex(entry.recordHash, digest(entry, key))) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit record has been tampered with.');
      if (entry.dedupeKey) dedupe.add(entry.dedupeKey); previousHash = entry.recordHash;
    }
    if (state.headHash !== previousHash) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger tail was truncated.');
    return state;
  }
  let state = { schemaVersion: 1, entryCount: 0, headHash: '0'.repeat(64), ledgerKeyId: null, ledgerHash: null, entries: [] }; let restartRequired = false;
  function anchorValue(value) { const last = value.entries.at(-1); return { entryCount: value.entryCount, previousHeadHash: last?.previousHash, headHash: value.headHash, ledgerHash: value.ledgerHash }; }
  function reconcileAnchor(value) {
    const anchor = keyring.auditAnchor(anchorId);
    if (!anchor) { if (value.entryCount > 0) keyring.writeAuditAnchor(anchorId, anchorValue(value)); return; }
    if (anchor.pending) {
      if (anchor.entryCount === value.entryCount && anchor.headHash === value.headHash && anchor.ledgerHash === value.ledgerHash) { keyring.writeAuditAnchor(anchorId, anchorValue(value)); return; }
      fail('ETAHEN_AUDIT_ANCHOR', 'Staged audit anchor does not match the authenticated ledger.');
    }
    if (anchor.entryCount === value.entryCount && anchor.headHash === value.headHash && anchor.ledgerHash === value.ledgerHash) return;
    const last = value.entries.at(-1);
    if (value.entryCount === anchor.entryCount + 1 && last?.previousHash === anchor.headHash) { keyring.writeAuditAnchor(anchorId, anchorValue(value)); return; }
    fail('ETAHEN_AUDIT_ANCHOR', 'Authenticated audit ledger conflicts with its encrypted anchor.');
  }
  if (fs.existsSync(target.file)) {
    try { const stat = fs.statSync(target.file); if (stat.size > maxBytes) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger exceeds its bound.'); state = validate(JSON.parse(fs.readFileSync(target.file, 'utf8'))); reconcileAnchor(state); }
    catch (error) { if (error.code?.startsWith('ETAHEN_')) throw error; fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger cannot be read.'); }
  } else if (keyring.auditAnchor(anchorId)?.entryCount > 0) fail('ETAHEN_AUDIT_ANCHOR', 'Authenticated audit ledger is missing while its encrypted anchor retains evidence.');
  function assertFreshState() {
    if (restartRequired) fail('ETAHEN_AUDIT_RESTART_REQUIRED', 'Authenticated audit ledger must be reopened after an interrupted anchor commit.');
    const anchor = keyring.auditAnchor(anchorId);
    if (state.entryCount === 0) {
      if (fs.existsSync(target.file) || anchor) fail('ETAHEN_AUDIT_CONCURRENT', 'Authenticated audit state changed in another writer.');
      return;
    }
    if (!fs.existsSync(target.file)) fail('ETAHEN_AUDIT_CONCURRENT', 'Authenticated audit state changed in another writer.');
    let persisted;
    try { const stat = fs.statSync(target.file); if (stat.size > maxBytes) fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger exceeds its bound.'); persisted = validate(JSON.parse(fs.readFileSync(target.file, 'utf8'))); }
    catch (error) { if (error.code?.startsWith('ETAHEN_')) throw error; fail('ETAHEN_AUDIT_CORRUPT', 'Authenticated audit ledger cannot be read.'); }
    if (persisted.entryCount !== state.entryCount || persisted.headHash !== state.headHash || persisted.ledgerHash !== state.ledgerHash || !anchor || anchor.entryCount !== state.entryCount || anchor.headHash !== state.headHash || anchor.ledgerHash !== state.ledgerHash) fail('ETAHEN_AUDIT_CONCURRENT', 'Authenticated audit state changed in another writer.');
  }
  function append(event, detail = {}, options = {}) {
    const type = String(event || ''); if (!EVENT.test(type)) fail('ETAHEN_AUDIT_EVENT', 'Audit event type is invalid.');
    const dedupeKey = options.dedupeKey == null ? null : String(options.dedupeKey); if (dedupeKey !== null && !DEDUPE.test(dedupeKey)) fail('ETAHEN_AUDIT_DEDUPE', 'Audit dedupe key is invalid.');
    return withExclusiveLock(target.file, 'ETAHEN_AUDIT_BUSY', 'Authenticated audit ledger', () => {
      assertFreshState();
      if (dedupeKey) { const existing = state.entries.find(item => item.dedupeKey === dedupeKey); if (existing) return Object.freeze(clone(existing)); }
      if (state.entries.length >= maxEntries) fail('ETAHEN_AUDIT_QUOTA', 'Authenticated audit retention is full.');
      const encoded = canonical(detail); if (Buffer.byteLength(encoded) > maxDetailBytes) fail('ETAHEN_AUDIT_QUOTA', 'Audit event details exceed their bound.');
      const details = redact(JSON.parse(encoded)); const publicDetails = canonical(details); const descriptor = keyring.activeKey(); const sequence = state.entries.length + 1; const at = Number(now());
      if (!Number.isSafeInteger(at) || at < 0) fail('ETAHEN_AUDIT_TIME', 'Audit clock is invalid.');
      const eventId = `audit_${sequence}_${crypto.createHash('sha256').update(type).update(publicDetails).digest('hex').slice(0, 16)}`;
      const entry = { sequence, eventId, at, event: type, keyId: descriptor.keyId, dedupeKey, previousHash: state.headHash, details, recordHash: '0'.repeat(64) };
      const sealKey = auditSealKey(descriptor.key); entry.recordHash = digest(entry, sealKey); const next = { schemaVersion: 1, entryCount: sequence, headHash: entry.recordHash, ledgerKeyId: descriptor.keyId, ledgerHash: '0'.repeat(64), entries: [...state.entries, entry] };
      next.ledgerHash = ledgerDigest(next, sealKey);
      atomicJson(target.file, next, maxBytes); state = next;
      try { keyring.writeAuditAnchor(anchorId, anchorValue(next)); }
      catch (error) { restartRequired = true; throw error; }
      return Object.freeze(clone(entry));
    });
  }
  function verify() { assertFreshState(); if (state.entryCount > 0) validate(state); return Object.freeze({ entries: state.entryCount, headHash: state.headHash, keyIds: Object.freeze([...new Set(state.entries.map(item => item.keyId))]) }); }
  function list() { assertFreshState(); return state.entries.map(item => Object.freeze(clone(item))); }
  return Object.freeze({ append, verify, list });
}

function createEtahenLinkRecoverySupervisor({ journal, audit = () => {}, now = () => Date.now(), alertAfterMs = 5 * 60 * 1000, escalateAfterMs = 30 * 60 * 1000, maxAlerts = 100 } = {}) {
  if (!journal?.list || typeof audit !== 'function') fail('ETAHEN_RECOVERY_DEPENDENCY', 'Recovery supervisor requires a journal and audit sink.');
  if (!Number.isSafeInteger(alertAfterMs) || alertAfterMs < 0 || !Number.isSafeInteger(escalateAfterMs) || escalateAfterMs <= alertAfterMs) fail('ETAHEN_RECOVERY_POLICY', 'Recovery timing policy is invalid.');
  if (!Number.isSafeInteger(maxAlerts) || maxAlerts < 1 || maxAlerts > 1000) fail('ETAHEN_RECOVERY_POLICY', 'Recovery alert bound is invalid.');
  function inspect() {
    const observedAt = Number(now()); if (!Number.isSafeInteger(observedAt) || observedAt < 0) fail('ETAHEN_RECOVERY_TIME', 'Recovery clock is invalid.');
    const ambiguous = journal.list().filter(item => item?.status === 'outcome_unknown').map(item => {
      const enteredAt = Number([...(item.history || [])].reverse().find(event => event.status === 'outcome_unknown')?.at ?? item.updatedAt);
      if (!Number.isSafeInteger(enteredAt) || enteredAt < 0) fail('ETAHEN_RECOVERY_STATE', 'Ambiguous recovery state has an invalid transition timestamp.');
      const ageMs = Math.max(0, observedAt - enteredAt); const severity = ageMs >= escalateAfterMs ? 'expired' : ageMs >= alertAfterMs ? 'attention' : null;
      return { jobId: String(item.jobId), revision: Number(item.revision), status: 'outcome_unknown', enteredAt, ageMs, severity, installed: false, requiresPostScan: true };
    }).sort((left, right) => right.ageMs - left.ageMs || left.jobId.localeCompare(right.jobId));
    const eligible = ambiguous.filter(item => item.severity); const alerts = eligible.slice(0, maxAlerts).map(item => {
      const dedupeKey = `recovery_${item.jobId}_${item.severity}_r${item.revision}`;
      audit('etahen.link.recovery.alert', { jobId: item.jobId, status: item.status, severity: item.severity, enteredAt: item.enteredAt, ageMs: item.ageMs, installed: false, requiresPostScan: true, outcome: 'operator-action-required' }, { dedupeKey });
      return Object.freeze({ ...item });
    });
    return Object.freeze({ observedAt, totalAmbiguous: ambiguous.length, alerts: Object.freeze(alerts), truncated: eligible.length > maxAlerts, autoRetry: false, installedChanged: false });
  }
  return Object.freeze({ inspect });
}

module.exports = { createEtahenLinkKeyring, createEtahenLinkAuditLedger, createEtahenLinkRecoverySupervisor, openManagedEtahenLinkJournal, inspectJournalKeyId };
