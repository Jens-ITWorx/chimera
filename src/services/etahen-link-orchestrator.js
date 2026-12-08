'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonical } = require('./etahen-link-agent');
const { redact } = require('./etahen-link-agent');
const { validateJob, reconcileRuntimeLoss } = require('./etahen-link-contract');
const { withExclusiveLock } = require('./etahen-link-lock');

const ID = /^[A-Za-z0-9_-]{8,96}$/;
const KEY_ID = /^key_[a-f0-9]{24}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const CURSOR = /^[A-Za-z0-9._:-]{1,128}$/;
const AUDIT_EVENT = /^[a-z0-9][a-z0-9._-]{2,119}$/;
const AUDIT_DEDUPE = /^[A-Za-z0-9._:-]{1,160}$/;
const MAX_RESULT_BYTES = 512 * 1024;
const MAX_AUDIT_DETAIL_BYTES = 64 * 1024;
const MAX_STANDALONE_AUDIT = 4096;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'verified', 'recovery_required', 'outcome_unknown']);
const MUTATION_STATES = new Set(['applying', 'acknowledged', 'verifying']);
const SAFE_RESUME_STATES = new Set(['accepted', 'preflighted', 'confirmed', 'paused']);
const TRANSITIONS = Object.freeze({
  accepted: new Set(['preflighted', 'applying', 'completed', 'failed', 'cancelled']),
  preflighted: new Set(['confirmed', 'paused', 'failed', 'cancelled']),
  confirmed: new Set(['applying', 'paused', 'failed', 'cancelled']),
  applying: new Set(['acknowledged', 'completed', 'failed', 'outcome_unknown', 'rollback_required']),
  acknowledged: new Set(['verifying', 'completed', 'outcome_unknown', 'recovery_required']),
  verifying: new Set(['verified', 'recovery_required', 'outcome_unknown']),
  paused: new Set(['accepted', 'preflighted', 'cancelled']),
  rollback_required: new Set(['recovery_required', 'failed']),
  outcome_unknown: new Set(['verifying', 'recovery_required']),
  recovery_required: new Set(['verifying']),
});
const KNOWN_STATES = new Set([...Object.keys(TRANSITIONS), ...TERMINAL]);

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function exactId(value, label) { const result = String(value || ''); if (!ID.test(result)) fail('ETAHEN_ORCHESTRATOR_ID', `Invalid ${label}.`); return result; }
function digestJob(job) { return crypto.createHash('sha256').update(canonical(job)).digest('hex'); }
function normalizeIntegrityKey(value) {
  const key = Buffer.isBuffer(value) ? Buffer.from(value) : SHA256.test(String(value || '')) ? Buffer.from(String(value), 'hex') : null;
  if (!key || key.length < 32) fail('ETAHEN_JOURNAL_KEY', 'Journal integrity requires a 256-bit key.');
  return key;
}
function integrityKeyId(value) { return `key_${crypto.createHash('sha256').update(normalizeIntegrityKey(value)).digest('hex').slice(0, 24)}`; }
function digestRecord(item, integrityKey) { const copy = { ...item }; delete copy.recordHash; return crypto.createHmac('sha256', integrityKey).update(canonical(copy)).digest('hex'); }
function digestJournal(integrity, jobs, integrityKey, auditEvidence = undefined) {
  const value = { schemaVersion: 3, integrity, jobs }; if (auditEvidence !== undefined) value.auditEvidence = auditEvidence;
  return crypto.createHmac('sha256', integrityKey).update(canonical(value)).digest('hex');
}
function validateTypedInput(type, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) fail('ETAHEN_JOB_INPUT', 'Typed job input must be a plain object.');
  const schemas = {
    'runtime.status': new Set(), 'storage.list': new Set(),
    'inventory.scan': new Set(['volumeKeys']), 'logs.export': new Set(['cursor', 'limit']),
    'artifact.stage': new Set(['artifactId', 'size', 'sha256']), 'artifact.hash': new Set(['artifactId']),
    'package.preflight': new Set(['artifactId', 'titleId', 'expectedVersion', 'planId']),
    'package.install': new Set(['artifactId', 'titleId', 'expectedVersion', 'planId']),
  };
  const allowed = schemas[type]; if (!allowed) fail('ETAHEN_JOB_TYPE', 'Typed job schema is unavailable.');
  const unknown = Object.keys(input).filter(key => !allowed.has(key)); if (unknown.length) fail('ETAHEN_JOB_INPUT_FIELD', `Unknown typed job field: ${unknown[0]}.`);
  for (const key of ['artifactId', 'planId']) if (input[key] !== undefined) exactId(input[key], key);
  if (input.titleId !== undefined && !/^(?:CUSA|PPSA)\d{5}$/.test(String(input.titleId))) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid title ID.');
  if (input.sha256 !== undefined && !SHA256.test(String(input.sha256))) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid artifact hash.');
  if (input.size !== undefined && (!Number.isSafeInteger(input.size) || input.size <= 0)) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid artifact size.');
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 1000)) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid log limit.');
  if (input.cursor !== undefined && !CURSOR.test(String(input.cursor))) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid log cursor.');
  if (input.expectedVersion !== undefined && !VERSION.test(String(input.expectedVersion))) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid expected version.');
  if (input.volumeKeys !== undefined && (!Array.isArray(input.volumeKeys) || input.volumeKeys.length > 16 || input.volumeKeys.some(value => !ID.test(String(value))))) fail('ETAHEN_JOB_INPUT_VALUE', 'Invalid semantic volume keys.');
  return Object.freeze({ ...input });
}
function publicResult(value) {
  const encoded = canonical(value);
  if (Buffer.byteLength(encoded) > MAX_RESULT_BYTES) fail('ETAHEN_HANDLER_RESULT', 'Handler result exceeds its configured bound.');
  const sanitized = redact(JSON.parse(encoded));
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return sanitized;
  const result = { ...sanitized };
  if (result.installed === true && (result.status !== 'verified' || result.postScanRequired === true)) result.installed = false;
  return Object.freeze(result);
}
function normalizeAuditEvidence(value) {
  if (value == null) return null;
  const event = String(value.event || ''); const dedupeKey = String(value.dedupeKey || '');
  if (!AUDIT_EVENT.test(event) || !AUDIT_DEDUPE.test(dedupeKey)) fail('ETAHEN_JOURNAL_AUDIT', 'Durable audit evidence identity is invalid.');
  let encoded;
  try { encoded = canonical(value.details ?? {}); } catch (_) { fail('ETAHEN_JOURNAL_AUDIT', 'Durable audit evidence details are invalid.'); }
  if (Buffer.byteLength(encoded) > MAX_AUDIT_DETAIL_BYTES) fail('ETAHEN_JOURNAL_AUDIT', 'Durable audit evidence exceeds its configured bound.');
  const details = redact(JSON.parse(encoded));
  if (!details || typeof details !== 'object' || Array.isArray(details)) fail('ETAHEN_JOURNAL_AUDIT', 'Durable audit evidence details must be a plain object.');
  return { event, dedupeKey, details };
}
function validAuditEvidence(value) {
  if (value === undefined) return true;
  if (!value || !AUDIT_EVENT.test(String(value.event)) || !AUDIT_DEDUPE.test(String(value.dedupeKey)) || !value.details || typeof value.details !== 'object' || Array.isArray(value.details)) return false;
  try {
    const encoded = canonical(value.details);
    return Buffer.byteLength(encoded) <= MAX_AUDIT_DETAIL_BYTES && canonical(redact(JSON.parse(encoded))) === encoded;
  } catch (_) { return false; }
}
function resultForState(status, value) {
  const sanitized = publicResult(value);
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return sanitized;
  const result = { ...sanitized };
  if (status !== 'verified') result.installed = false;
  if (['applying', 'acknowledged', 'verifying', 'rollback_required', 'outcome_unknown', 'recovery_required'].includes(status)) result.postScanRequired = true;
  return Object.freeze(result);
}

function createFileJobJournal({ file, root = null, integrityKey, integrityKeyId: requestedKeyId = null, commitment = null, commitmentId = null, now = () => Date.now(), maxJobs = 2048, maxBytes = 8 * 1024 * 1024 } = {}) {
  if (!file || !path.isAbsolute(file)) fail('ETAHEN_JOURNAL_PATH', 'Journal file must be absolute.');
  if (!Number.isSafeInteger(maxJobs) || maxJobs <= 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 1024) fail('ETAHEN_JOURNAL_QUOTA', 'Journal quota is invalid.');
  if (commitment !== null && (typeof commitment?.read !== 'function' || typeof commitment?.write !== 'function')) fail('ETAHEN_JOURNAL_ANCHOR', 'Managed journal commitment is invalid.');
  if (commitment === null ? commitmentId !== null : !/^journal_[a-f0-9]{24}$/.test(String(commitmentId))) fail('ETAHEN_JOURNAL_ANCHOR', 'Managed journal commitment identity is invalid.');
  let journalKey = normalizeIntegrityKey(integrityKey);
  let journalKeyId = requestedKeyId == null ? integrityKeyId(journalKey) : String(requestedKeyId);
  if (!KEY_ID.test(journalKeyId) || journalKeyId !== integrityKeyId(journalKey)) fail('ETAHEN_JOURNAL_KEY_ID', 'Journal key identifier does not match its key.');
  const resolved = path.resolve(file); const managedRoot = root ? path.resolve(root) : path.dirname(resolved);
  fs.mkdirSync(managedRoot, { recursive: true }); const rootReal = fs.realpathSync(managedRoot);
  if (path.dirname(resolved) !== rootReal) fail('ETAHEN_JOURNAL_PATH', 'Journal must remain directly inside its managed root.');
  if (fs.existsSync(resolved)) { const stat = fs.lstatSync(resolved); if (!stat.isFile() || stat.isSymbolicLink() || path.dirname(fs.realpathSync(resolved)) !== rootReal) fail('ETAHEN_JOURNAL_PATH', 'Journal escaped its managed root.'); }
  const timestamp = (minimum = 0) => { const value = Number(now()); if (!Number.isSafeInteger(value) || value < minimum) fail('ETAHEN_JOURNAL_TIME', 'Journal clock is invalid or moved backwards.'); return value; };
  const load = () => {
    try {
      if (fs.statSync(resolved).size > maxBytes) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal exceeds its configured bound.');
      const serialized = fs.readFileSync(resolved, 'utf8'); const parsed = JSON.parse(serialized);
      if (!parsed || ![2, 3].includes(parsed.schemaVersion) || !Array.isArray(parsed.jobs) || parsed.jobs.length > maxJobs) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal is invalid.');
      if (parsed.schemaVersion === 3 && (!parsed.integrity || parsed.integrity.algorithm !== 'hmac-sha256' || parsed.integrity.keyId !== journalKeyId)) fail('ETAHEN_JOURNAL_KEY_MISMATCH', 'Job journal requires a different integrity key.');
      const sealed = parsed.schemaVersion === 3 && Object.prototype.hasOwnProperty.call(parsed.integrity, 'fileMac');
      const hasStandaloneAudit = parsed.schemaVersion === 3 && Object.prototype.hasOwnProperty.call(parsed, 'auditEvidence'); const auditEvidence = hasStandaloneAudit ? parsed.auditEvidence : [];
      const generation = sealed ? parsed.integrity.generation : 0; const previousFileHash = sealed ? parsed.integrity.previousFileHash : '0'.repeat(64);
      if (sealed && (!Number.isSafeInteger(generation) || generation < 1 || !SHA256.test(String(previousFileHash)) || !SHA256.test(String(parsed.integrity.fileMac)))) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal file seal is invalid.');
      if (!sealed && parsed.schemaVersion === 3 && (parsed.integrity.generation !== undefined || parsed.integrity.previousFileHash !== undefined)) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal file seal is incomplete.');
      if (!Array.isArray(auditEvidence) || auditEvidence.length > MAX_STANDALONE_AUDIT) fail('ETAHEN_JOURNAL_CORRUPT', 'Standalone audit evidence is invalid.');
      const standaloneDedupe = new Set();
      for (let index = 0; index < auditEvidence.length; index += 1) {
        const entry = auditEvidence[index]; const durable = entry && { event: entry.event, dedupeKey: entry.dedupeKey, details: entry.details };
        if (!entry || entry.sequence !== index + 1 || !Number.isSafeInteger(entry.at) || entry.at < 0 || !validAuditEvidence(durable) || standaloneDedupe.has(entry.dedupeKey) || !Object.keys(entry).every(key => ['sequence', 'at', 'event', 'dedupeKey', 'details'].includes(key))) fail('ETAHEN_JOURNAL_CORRUPT', 'Standalone audit evidence is invalid.');
        standaloneDedupe.add(entry.dedupeKey);
      }
      const seen = new Set();
      for (const item of parsed.jobs) {
        const validHistory = Array.isArray(item?.history) && item.history.length > 0 && item.history.length <= 256 && item.history.every(event => event && KNOWN_STATES.has(event.status) && Number.isSafeInteger(event.at) && event.at >= 0 && (event.source === undefined || event.source === 'runtime-recovery') && validAuditEvidence(event.audit) && Object.keys(event).every(key => ['status', 'at', 'source', 'audit'].includes(key)));
        const installedTruth = item.result?.installed !== true || item.status === 'verified' && item.result?.status === 'verified' && item.postScanRequired === false;
        if (!item || !ID.test(String(item.jobId)) || seen.has(item.jobId) || !SHA256.test(String(item.semanticHash)) || !SHA256.test(String(item.recordHash)) || !item.job || item.job.jobId !== item.jobId || !ID.test(String(item.job.runtimeEpoch)) || !KNOWN_STATES.has(item.status) || typeof item.postScanRequired !== 'boolean' || !installedTruth || !Number.isSafeInteger(item.revision) || item.revision !== item.history?.length || !validHistory || item.history.at(-1).status !== item.status || !Number.isSafeInteger(item.createdAt) || !Number.isSafeInteger(item.updatedAt) || item.updatedAt < item.createdAt || !crypto.timingSafeEqual(Buffer.from(item.recordHash, 'hex'), Buffer.from(digestRecord(item, journalKey), 'hex'))) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal entry is invalid.');
        seen.add(item.jobId);
      }
      if (sealed) {
        const integrity = { algorithm: 'hmac-sha256', keyId: journalKeyId, generation, previousFileHash };
        const expected = digestJournal(integrity, parsed.jobs, journalKey, hasStandaloneAudit ? auditEvidence : undefined); if (!crypto.timingSafeEqual(Buffer.from(parsed.integrity.fileMac, 'hex'), Buffer.from(expected, 'hex'))) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal file seal has been tampered with.');
      }
      return { jobs: parsed.jobs, auditEvidence, fingerprint: crypto.createHash('sha256').update(serialized).digest('hex'), generation, previousFileHash };
    } catch (error) { if (error.code === 'ENOENT') return { jobs: [], auditEvidence: [], fingerprint: null, generation: 0, previousFileHash: '0'.repeat(64) }; if (String(error.code || '').startsWith('ETAHEN_JOURNAL_')) throw error; fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal cannot be read.'); }
  };
  const loaded = load(); let jobs = loaded.jobs; let standaloneAudit = loaded.auditEvidence; let persistedFingerprint = loaded.fingerprint; let journalGeneration = loaded.generation; let journalPreviousFileHash = loaded.previousFileHash; let restartRequired = false;
  const ensureHealthy = () => { if (restartRequired) fail('ETAHEN_JOURNAL_RESTART_REQUIRED', 'Job journal must be reopened after an interrupted commitment.'); };
  const currentFingerprint = () => {
    try {
      const stat = fs.lstatSync(resolved);
      if (!stat.isFile() || stat.isSymbolicLink() || path.dirname(fs.realpathSync(resolved)) !== rootReal) fail('ETAHEN_JOURNAL_PATH', 'Journal escaped its managed root.');
      if (stat.size > maxBytes) fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal exceeds its configured bound.');
      return crypto.createHash('sha256').update(fs.readFileSync(resolved)).digest('hex');
    } catch (error) { if (error.code === 'ENOENT') return null; if (String(error.code || '').startsWith('ETAHEN_JOURNAL_')) throw error; fail('ETAHEN_JOURNAL_CORRUPT', 'Job journal cannot be read.'); }
  };
  const assertFresh = () => { ensureHealthy(); if (currentFingerprint() !== persistedFingerprint) fail('ETAHEN_JOURNAL_CONCURRENT', 'Job journal changed in another writer.'); };
  const persist = () => {
    try {
      return withExclusiveLock(resolved, 'ETAHEN_JOURNAL_BUSY', 'Job journal', () => {
        assertFresh();
        const tmp = `${resolved}.${crypto.randomUUID()}.tmp`; const priorFileHash = persistedFingerprint || '0'.repeat(64); const nextGeneration = journalGeneration + 1;
        for (const item of jobs) item.recordHash = digestRecord(item, journalKey);
        const integrity = { algorithm: 'hmac-sha256', keyId: journalKeyId, generation: nextGeneration, previousFileHash: priorFileHash };
        const fileMac = digestJournal(integrity, jobs, journalKey, standaloneAudit); const serialized = JSON.stringify({ schemaVersion: 3, integrity: { ...integrity, fileMac }, auditEvidence: standaloneAudit, jobs }, null, 2); if (Buffer.byteLength(serialized) > maxBytes) fail('ETAHEN_JOURNAL_QUOTA', 'Job journal exceeds its configured bound.');
        try {
          fs.writeFileSync(tmp, serialized, { flag: 'wx', mode: 0o600 }); const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
          fs.renameSync(tmp, resolved); persistedFingerprint = crypto.createHash('sha256').update(serialized).digest('hex'); journalGeneration = nextGeneration; journalPreviousFileHash = priorFileHash;
        }
        finally { try { fs.unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
        if (commitment) {
          try { commitment.write({ generation: journalGeneration, previousFileHash: journalPreviousFileHash, fileHash: persistedFingerprint, keyId: journalKeyId }); }
          catch (error) { restartRequired = true; error.journalCommitted = true; throw error; }
        }
      });
    } catch (error) {
      if (error.lockActionCommitted) { restartRequired = true; error.journalCommitted = true; }
      throw error;
    }
  };
  const reconcileCommitment = () => {
    if (!commitment) return;
    const anchor = commitment.read();
    if (persistedFingerprint === null) {
      const emptyHash = '0'.repeat(64); const registeredEmpty = anchor && anchor.generation === 0 && anchor.fileHash === emptyHash && anchor.keyId === journalKeyId;
      if (registeredEmpty && anchor.pending) {
        commitment.write({ generation: 0, previousFileHash: emptyHash, fileHash: emptyHash, keyId: journalKeyId });
        const committed = commitment.read();
        if (!committed || committed.pending || committed.generation !== 0 || committed.fileHash !== emptyHash || committed.keyId !== journalKeyId) fail('ETAHEN_JOURNAL_ANCHOR', 'Staged empty journal registration did not reconcile durably.');
        return;
      }
      if (anchor && !(registeredEmpty && anchor.pending === false)) fail('ETAHEN_JOURNAL_ANCHOR', 'Job journal is missing while its commitment retains replay evidence.');
      return;
    }
    const value = { generation: journalGeneration, previousFileHash: journalPreviousFileHash, fileHash: persistedFingerprint, keyId: journalKeyId };
    if (!anchor) {
      if (!(journalGeneration === 0 || journalGeneration === 1 && journalPreviousFileHash === '0'.repeat(64))) fail('ETAHEN_JOURNAL_ANCHOR', 'Uncommitted journal generation cannot be adopted.');
      commitment.write({ ...value, previousFileHash: '0'.repeat(64) }); return;
    }
    if (anchor.pending) {
      if (anchor.generation === value.generation && anchor.fileHash === value.fileHash && anchor.keyId === value.keyId) { commitment.write(value); return; }
      fail('ETAHEN_JOURNAL_ANCHOR', 'Staged journal commitment does not match the durable file.');
    }
    if (anchor.generation === value.generation && anchor.fileHash === value.fileHash && anchor.keyId === value.keyId) return;
    if (value.generation === anchor.generation + 1 && value.previousFileHash === anchor.fileHash) { commitment.write(value); return; }
    fail('ETAHEN_JOURNAL_ANCHOR', 'Job journal conflicts with its authenticated commitment.');
  };
  reconcileCommitment();
  const find = jobId => jobs.find(item => item.jobId === String(jobId)) || null;
  const snapshot = item => item ? Object.freeze(JSON.parse(JSON.stringify(item))) : null;
  const cloneJobs = () => JSON.parse(JSON.stringify(jobs));
  const cloneStandaloneAudit = () => JSON.parse(JSON.stringify(standaloneAudit));
  return Object.freeze({
    integrity: () => { assertFresh(); return Object.freeze({ algorithm: 'hmac-sha256', keyId: journalKeyId, generation: journalGeneration, commitmentId }); },
    get: jobId => { assertFresh(); return snapshot(find(jobId)); },
    list: () => { assertFresh(); return jobs.map(snapshot); },
    auditEvidence: () => { assertFresh(); return standaloneAudit.map(snapshot); },
    recordAudit(value) {
      assertFresh(); const durable = normalizeAuditEvidence(value); if (!durable) fail('ETAHEN_JOURNAL_AUDIT', 'Standalone audit evidence is required.');
      const existing = standaloneAudit.find(item => item.dedupeKey === durable.dedupeKey);
      if (existing) {
        if (existing.event !== durable.event || canonical(existing.details) !== canonical(durable.details)) fail('ETAHEN_JOURNAL_AUDIT_DEDUPE', 'Standalone audit dedupe identity was reused with different evidence.');
        return snapshot(existing);
      }
      if (standaloneAudit.length >= MAX_STANDALONE_AUDIT) fail('ETAHEN_JOURNAL_AUDIT_QUOTA', 'Standalone audit evidence retention is full.');
      const previousAudit = cloneStandaloneAudit(); const at = timestamp(standaloneAudit.at(-1)?.at || 0); const entry = { sequence: standaloneAudit.length + 1, at, ...durable }; standaloneAudit.push(entry);
      try { persist(); } catch (error) { if (!error.journalCommitted) standaloneAudit = previousAudit; throw error; } return snapshot(entry);
    },
    begin(job, semanticHash, auditEvidence = null) {
      const jobId = exactId(job?.jobId, 'job ID'); if (!SHA256.test(String(semanticHash))) fail('ETAHEN_JOURNAL_HASH', 'Invalid semantic hash.');
      if (typeof job?.toJSON === 'function') fail('ETAHEN_JOURNAL_JOB', 'Journal job serialization hooks are not permitted.');
      let durableJob; try { durableJob = redact(JSON.parse(canonical(job))); } catch (_) { fail('ETAHEN_JOURNAL_JOB', 'Journal job must be bounded plain JSON.'); }
      if (!durableJob || typeof durableJob !== 'object' || Array.isArray(durableJob) || durableJob.jobId !== jobId || !ID.test(String(durableJob.runtimeEpoch))) fail('ETAHEN_JOURNAL_JOB', 'Journal job identity is invalid after serialization.');
      assertFresh();
      const existing = find(jobId); if (existing) { if (existing.semanticHash !== semanticHash) fail('ETAHEN_JOB_ID_REUSE', 'Job ID was reused with a different semantic payload.'); return snapshot(existing); }
      if (jobs.length >= maxJobs) fail('ETAHEN_JOURNAL_QUOTA', 'Job journal quota reached.');
      const previousJobs = cloneJobs();
      const createdAt = timestamp(); const historyEvent = { status: 'accepted', at: createdAt }; const durableAudit = normalizeAuditEvidence(auditEvidence); if (durableAudit) historyEvent.audit = durableAudit;
      const item = { jobId, semanticHash, status: 'accepted', job: durableJob, result: null, postScanRequired: false, revision: 1, createdAt, updatedAt: createdAt, history: [historyEvent], recordHash: '0'.repeat(64) };
      jobs.push(item); try { persist(); } catch (error) { if (!error.journalCommitted) jobs = previousJobs; throw error; } return snapshot(item);
    },
    transition(jobId, status, result = null, auditEvidence = null) {
      assertFresh();
      const item = find(jobId); if (!item) fail('ETAHEN_JOURNAL_JOB', 'Unknown journal job.');
      if (status === item.status || !TRANSITIONS[item.status]?.has(status)) fail('ETAHEN_JOURNAL_TRANSITION', `Invalid job transition: ${item.status} -> ${status}.`);
      if (item.history.length >= 256) fail('ETAHEN_JOURNAL_QUOTA', 'Job history quota reached.');
      const previousJobs = cloneJobs(); const updatedAt = timestamp(item.updatedAt); const nextResult = resultForState(status, result); const durableAudit = normalizeAuditEvidence(auditEvidence);
      item.status = status; item.result = nextResult; item.postScanRequired = status === 'outcome_unknown' || Boolean(item.result?.postScanRequired); item.revision += 1; item.updatedAt = updatedAt;
      const historyEvent = { status, at: item.updatedAt }; if (durableAudit) historyEvent.audit = durableAudit; item.history.push(historyEvent);
      try { persist(); } catch (error) { if (!error.journalCommitted) jobs = previousJobs; throw error; } return snapshot(item);
    },
    recover(currentRuntimeEpoch) {
      const epoch = exactId(currentRuntimeEpoch, 'runtime epoch'); assertFresh(); const previousJobs = cloneJobs(); let changed = false;
      jobs = jobs.map(item => {
        if (TERMINAL.has(item.status)) return item;
        if (MUTATION_STATES.has(item.status)) { if (item.history.length >= 256) fail('ETAHEN_JOURNAL_QUOTA', 'Job history quota reached.'); changed = true; const at = timestamp(item.updatedAt); const revision = item.revision + 1; const status = 'outcome_unknown'; const result = resultForState(status, { ...(item.result || {}), installed: false, postScanRequired: true }); const audit = normalizeAuditEvidence({ event: 'etahen.link.runtime.recovered', dedupeKey: `runtime_recovered_${item.jobId}_r${revision}`, details: { jobId: item.jobId, fromStatus: item.status, status, runtimeEpoch: epoch, outcome: status, installed: false, postScanRequired: true } }); return { ...item, status, job: { ...item.job, confirmationEpoch: null }, result, postScanRequired: true, revision, updatedAt: at, history: [...item.history, { status, at, source: 'runtime-recovery', audit }] }; }
        if (item.status === 'rollback_required') { if (item.history.length >= 256) fail('ETAHEN_JOURNAL_QUOTA', 'Job history quota reached.'); changed = true; const at = timestamp(item.updatedAt); const revision = item.revision + 1; const status = 'recovery_required'; const result = resultForState(status, { ...(item.result || {}), installed: false, postScanRequired: true }); const audit = normalizeAuditEvidence({ event: 'etahen.link.runtime.recovered', dedupeKey: `runtime_recovered_${item.jobId}_r${revision}`, details: { jobId: item.jobId, fromStatus: item.status, status, runtimeEpoch: epoch, outcome: status, installed: false, postScanRequired: true } }); return { ...item, status, job: { ...item.job, confirmationEpoch: null }, result, postScanRequired: true, revision, updatedAt: at, history: [...item.history, { status, at, source: 'runtime-recovery', audit }] }; }
        if (item.job?.runtimeEpoch !== epoch || SAFE_RESUME_STATES.has(item.status)) {
          if (item.status === 'paused' && item.job?.confirmationEpoch === null) return item;
          if (item.history.length >= 256) fail('ETAHEN_JOURNAL_QUOTA', 'Job history quota reached.');
          changed = true;
          const reconciled = reconcileRuntimeLoss({ ...item.job, status: item.status });
          const status = reconciled.status === 'accepted' ? 'paused' : reconciled.status; const at = timestamp(item.updatedAt);
          const revision = item.revision + 1; const result = resultForState(status, item.result); const audit = normalizeAuditEvidence({ event: 'etahen.link.runtime.recovered', dedupeKey: `runtime_recovered_${item.jobId}_r${revision}`, details: { jobId: item.jobId, fromStatus: item.status, status, runtimeEpoch: epoch, outcome: status, installed: false, postScanRequired: Boolean(item.postScanRequired) } });
          return { ...item, status, job: { ...item.job, confirmationEpoch: null }, result, revision, updatedAt: at, history: [...item.history, { status, at, source: 'runtime-recovery', audit }] };
        }
        return item;
      });
      if (!changed) return jobs.map(snapshot);
      try { persist(); } catch (error) { if (!error.journalCommitted) jobs = previousJobs; throw error; } return jobs.map(snapshot);
    },
    rotateIntegrityKey(descriptor = {}) {
      const nextKey = normalizeIntegrityKey(descriptor.key); const nextKeyId = String(descriptor.keyId || '');
      if (!KEY_ID.test(nextKeyId) || nextKeyId !== integrityKeyId(nextKey)) fail('ETAHEN_JOURNAL_KEY_ID', 'Replacement journal key identifier does not match its key.');
      assertFresh();
      if (nextKeyId === journalKeyId) return Object.freeze({ algorithm: 'hmac-sha256', keyId: journalKeyId, changed: false });
      const previousKey = journalKey; const previousKeyId = journalKeyId;
      journalKey = nextKey; journalKeyId = nextKeyId;
      try { persist(); }
      catch (error) {
        if (!error.journalCommitted) { journalKey = previousKey; journalKeyId = previousKeyId; for (const item of jobs) item.recordHash = digestRecord(item, journalKey); }
        throw error;
      }
      return Object.freeze({ algorithm: 'hmac-sha256', keyId: journalKeyId, previousKeyId, changed: true });
    },
  });
}

function createEtahenLinkOrchestrator({ consoleId, runtimeEpoch, capabilities = [], verifyEnvelope, journal, handlers = {}, verifyInstallation = null, audit = () => {}, now = () => Date.now() } = {}) {
  const expectedConsole = exactId(consoleId, 'console ID'); const expectedEpoch = exactId(runtimeEpoch, 'runtime epoch');
  if (typeof verifyEnvelope !== 'function' || !journal?.begin || !journal?.transition || !journal?.list || !journal?.recordAudit || !journal?.auditEvidence || typeof audit !== 'function') fail('ETAHEN_ORCHESTRATOR_DEPENDENCY', 'Verifier, journal and audit sink are required.');
  const emit = (event, details, options = {}) => audit(event, Object.freeze(details), Object.freeze(options));
  const deliveredEvidence = new Set();
  const evidence = (event, details, dedupeKey) => ({ event, details, dedupeKey });
  function reconcileAudit() {
    let delivered = 0;
    for (const durable of journal.auditEvidence()) {
      const identity = `standalone:${durable.sequence}:${durable.dedupeKey}`; if (deliveredEvidence.has(identity)) continue;
      try { emit(durable.event, durable.details, { dedupeKey: durable.dedupeKey }); }
      catch (error) { error.auditDelivery = true; throw error; }
      deliveredEvidence.add(identity); delivered += 1;
    }
    for (const item of journal.list()) {
      for (let index = 0; index < (item.history || []).length; index += 1) {
        const durable = item.history[index]?.audit; if (!durable) continue;
        const identity = `${item.jobId}:${index + 1}:${durable.dedupeKey}`; if (deliveredEvidence.has(identity)) continue;
        try { emit(durable.event, durable.details, { dedupeKey: durable.dedupeKey }); }
        catch (error) { error.auditDelivery = true; throw error; }
        deliveredEvidence.add(identity); delivered += 1;
      }
    }
    return Object.freeze({ delivered });
  }
  function decisionKey(prefix, details) { return `${prefix}_${crypto.createHash('sha256').update(canonical(redact(details))).digest('hex').slice(0, 24)}`; }
  function recordDecision(event, details, dedupeKey = decisionKey('decision', details)) {
    journal.recordAudit(evidence(event, details, dedupeKey)); reconcileAudit();
  }
  function checkpoint(jobId, status, result, durable) {
    const receipt = journal.transition(jobId, status, result, durable); reconcileAudit(); return receipt;
  }
  function dispatch(envelope) {
    reconcileAudit();
    let authenticated; let semantic;
    try {
      authenticated = verifyEnvelope(envelope);
      if (authenticated.consoleId !== expectedConsole || authenticated.runtimeEpoch !== expectedEpoch) fail('ETAHEN_ORCHESTRATOR_BINDING', 'Authenticated envelope binding is stale.');
      if (!authenticated.job || authenticated.job.jobId !== authenticated.jobId) fail('ETAHEN_ORCHESTRATOR_BINDING', 'Envelope and semantic job identity differ.');
      semantic = validateJob(authenticated.job, { runtimeEpoch: expectedEpoch, capabilities });
      validateTypedInput(semantic.type, semantic.input);
    } catch (error) {
      const candidateJobId = ID.test(String(envelope?.jobId || '')) ? String(envelope.jobId) : null;
      const details = { jobId: candidateJobId, consoleId: expectedConsole, runtimeEpoch: expectedEpoch, reasonId: String(error.code || 'ETAHEN_DISPATCH_DENIED'), outcome: 'denied', installed: false };
      recordDecision('etahen.link.dispatch.denied', details, decisionKey('dispatch_denied', details));
      throw error;
    }
    const semanticHash = digestJob(authenticated.job); const existing = journal.get(authenticated.jobId);
    if (existing) {
      if (existing.semanticHash !== semanticHash) { const details = { jobId: semantic.jobId, type: semantic.type, risk: semantic.risk, reasonId: 'ETAHEN_JOB_ID_REUSE', outcome: 'denied', installed: false }; recordDecision('etahen.link.dispatch.denied', details, decisionKey('dispatch_denied', details)); fail('ETAHEN_JOB_ID_REUSE', 'Job ID was reused with a different semantic payload.'); }
      recordDecision('etahen.link.dispatch.duplicate', { jobId: semantic.jobId, type: semantic.type, risk: semantic.risk, status: existing.status, outcome: 'deduplicated', installed: existing.result?.installed === true }, `dispatch_duplicate_${semantic.jobId}_r${existing.revision}`);
      return existing;
    }
    journal.begin(authenticated.job, semanticHash, evidence('etahen.link.dispatch.accepted', { jobId: semantic.jobId, type: semantic.type, risk: semantic.risk, semanticHash, outcome: 'allowed', installed: false }, `dispatch_accepted_${semantic.jobId}`)); reconcileAudit();
    const handler = handlers[semantic.type];
    if (typeof handler !== 'function') {
      const current = journal.get(semantic.jobId); const revision = current.revision + 1;
      checkpoint(semantic.jobId, 'failed', { code: 'ETAHEN_HANDLER_UNAVAILABLE', installed: false }, evidence('etahen.link.dispatch.failed', { jobId: semantic.jobId, type: semantic.type, status: 'failed', reasonId: 'ETAHEN_HANDLER_UNAVAILABLE', outcome: 'failed', installed: false }, `dispatch_failed_${semantic.jobId}_r${revision}`));
      fail('ETAHEN_HANDLER_UNAVAILABLE', 'No handler is registered for the typed job.');
    }
    try {
      if (semantic.risk === 'mutating') {
        const current = journal.get(semantic.jobId); const revision = current.revision + 1;
        checkpoint(semantic.jobId, 'applying', { installed: false, postScanRequired: true }, evidence('etahen.link.mutation.applying', { jobId: semantic.jobId, type: semantic.type, status: 'applying', outcome: 'checkpointed', installed: false }, `mutation_applying_${semantic.jobId}_r${revision}`));
      }
      const handled = handler(semantic, Object.freeze({ consoleId: expectedConsole, runtimeEpoch: expectedEpoch, receivedAt: now() }));
      if (handled && typeof handled.then === 'function') fail('ETAHEN_HANDLER_ASYNC', 'Asynchronous handlers are unavailable in the checkpointed orchestrator.');
      const result = publicResult(handled);
      if (semantic.risk === 'mutating' && result?.status !== 'acknowledged' && result?.status !== 'rollback_required') fail('ETAHEN_HANDLER_RESULT', 'Mutating handlers must return an explicit acknowledgement or rollback requirement.');
      if (semantic.risk === 'mutating' && result.status === 'acknowledged' && result.acknowledged !== true) fail('ETAHEN_HANDLER_RESULT', 'Mutating acknowledgement is incomplete.');
      const target = semantic.risk === 'mutating' && result.status === 'acknowledged' ? 'acknowledged'
        : semantic.risk === 'mutating' ? 'rollback_required' : 'completed';
      const checkpointResult = semantic.risk === 'mutating' ? { ...result, installed: false, postScanRequired: true } : result;
      const current = journal.get(semantic.jobId); const revision = current.revision + 1; const event = target === 'acknowledged' ? 'etahen.link.mutation.acknowledged' : target === 'rollback_required' ? 'etahen.link.mutation.rollback-required' : 'etahen.link.dispatch.completed';
      const receipt = checkpoint(semantic.jobId, target, checkpointResult, evidence(event, { jobId: semantic.jobId, type: semantic.type, status: target, outcome: target, installed: false, postScanRequired: Boolean(checkpointResult?.postScanRequired) }, `dispatch_${target}_${semantic.jobId}_r${revision}`));
      return receipt;
    } catch (error) {
      if (error.auditDelivery) throw error;
      const current = journal.get(semantic.jobId);
      let failed = current;
      if (current && !TERMINAL.has(current.status)) {
        const status = current.status === 'accepted' ? 'failed' : MUTATION_STATES.has(current.status) ? 'outcome_unknown' : 'failed'; const revision = current.revision + 1; const reasonId = String(error.code || 'ETAHEN_HANDLER_FAILED'); const ambiguous = status === 'outcome_unknown';
        const failureResult = ambiguous ? { ...(current.result || {}), reasonId, installed: false, postScanRequired: true } : { code: reasonId, installed: false };
        failed = checkpoint(semantic.jobId, status, failureResult, evidence('etahen.link.dispatch.failed', { jobId: semantic.jobId, type: semantic.type, status, reasonId, outcome: ambiguous ? 'outcome-pending-recovery' : 'failed', installed: false, postScanRequired: ambiguous }, `dispatch_failed_${semantic.jobId}_r${revision}`));
      }
      throw error;
    }
  }
  function applyPostScan(jobId, scan) {
    reconcileAudit();
    const exactJobId = exactId(jobId, 'job ID'); const current = journal.get(exactJobId);
    if (!current || !['acknowledged', 'outcome_unknown', 'recovery_required'].includes(current.status)) { recordDecision('etahen.link.post-scan.denied', { jobId: exactJobId, status: current?.status || 'unknown', reasonId: 'ETAHEN_POST_SCAN_STATE', outcome: 'denied', installed: false }, `postscan_denied_${exactJobId}_${current?.revision || 0}_state`); fail('ETAHEN_POST_SCAN_STATE', 'Job is not awaiting a console post-scan.'); }
    if (typeof verifyInstallation !== 'function') { recordDecision('etahen.link.post-scan.denied', { jobId: exactJobId, status: current.status, reasonId: 'ETAHEN_POST_SCAN_UNAVAILABLE', outcome: 'denied', installed: false }, `postscan_denied_${exactJobId}_${current.revision}_verifier`); fail('ETAHEN_POST_SCAN_UNAVAILABLE', 'Post-scan verifier is unavailable.'); }
    const verifyingRevision = current.revision + 1;
    const verifying = checkpoint(current.jobId, 'verifying', { ...(current.result || {}), installed: false, postScanRequired: true }, evidence('etahen.link.post-scan.started', { jobId: current.jobId, status: 'verifying', outcome: 'verifying', installed: false }, `postscan_started_${current.jobId}_r${verifyingRevision}`));
    let verified;
    try {
      const evidence = verifyInstallation(current.result, scan);
      if (evidence && typeof evidence.then === 'function') fail('ETAHEN_POST_SCAN_ASYNC', 'Asynchronous post-scan verification is unavailable.');
      verified = publicResult(evidence);
    } catch (error) {
      const revision = verifying.revision + 1;
      checkpoint(current.jobId, 'outcome_unknown', { ...(verifying.result || {}), reasonId: String(error.code || 'ETAHEN_POST_SCAN_FAILED'), installed: false, postScanRequired: true }, evidence('etahen.link.post-scan.failed', { jobId: current.jobId, status: 'outcome_unknown', reasonId: String(error.code || 'ETAHEN_POST_SCAN_FAILED'), outcome: 'outcome-pending-recovery', installed: false, postScanRequired: true }, `postscan_failed_${current.jobId}_r${revision}`));
      throw error;
    }
    if (verified?.installed === true && verified?.status !== 'verified') {
      const revision = journal.get(current.jobId).revision + 1;
      checkpoint(current.jobId, 'recovery_required', { ...(verifying.result || {}), installed: false, postScanRequired: true }, evidence('etahen.link.post-scan.denied', { jobId: current.jobId, status: 'recovery_required', reasonId: 'ETAHEN_POST_SCAN_EVIDENCE', outcome: 'denied', installed: false, postScanRequired: true }, `postscan_denied_${current.jobId}_r${revision}_evidence`));
      fail('ETAHEN_POST_SCAN_EVIDENCE', 'Installed evidence must be explicitly verified.');
    }
    const target = verified?.status === 'verified' && verified.installed === true ? 'verified' : 'recovery_required';
    const transitionRevision = journal.get(current.jobId).revision + 1;
    const receipt = checkpoint(current.jobId, target, { ...verified, installed: target === 'verified', postScanRequired: target !== 'verified' }, evidence(target === 'verified' ? 'etahen.link.post-scan.verified' : 'etahen.link.post-scan.recovery-required', { jobId: current.jobId, status: target, outcome: target, installed: target === 'verified', postScanRequired: target !== 'verified' }, `postscan_${target}_${current.jobId}_r${transitionRevision}`));
    return receipt;
  }
  function recover() {
    reconcileAudit(); const recovered = journal.recover(expectedEpoch); reconcileAudit();
    return recovered;
  }
  return Object.freeze({ dispatch, applyPostScan, recover, reconcileAudit, status: jobId => journal.get(jobId) });
}

module.exports = { createFileJobJournal, createEtahenLinkOrchestrator, digestJob, publicResult, integrityKeyId };
