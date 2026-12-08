'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA = 1;
const SECRET = /"(?:password|passwd|secret|token|authorization|cookie)"\s*:/i;
const INSTALL_CAPABILITIES = Object.freeze(['installRequest', 'idempotency', 'postScanRequired']);

function lifecycleError(message, code, details = {}) {
  return Object.assign(new Error(message), { code, details });
}

function safeClone(value) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > 512 * 1024) throw lifecycleError('Update lifecycle evidence is too large.', 'UPDATE_EVIDENCE_SIZE');
  if (SECRET.test(json)) throw lifecycleError('Secrets are forbidden in update lifecycle evidence.', 'UPDATE_EVIDENCE_SECRET');
  return JSON.parse(json);
}

function createUpdateLifecycleService({
  storageFile,
  downloader,
  stager,
  installers = {},
  scanner,
  preflight,
  audit = () => {},
  now = () => Date.now(),
  uuid = () => crypto.randomUUID(),
} = {}) {
  if (!storageFile || !downloader?.probe || !downloader?.download || !stager?.probe || !stager?.stage || !scanner?.query || !preflight?.check) {
    throw new TypeError('Durable storage and explicit downloader, stager, scanner and preflight adapters are required.');
  }
  let jobs = [];

  function persist() {
    fs.mkdirSync(path.dirname(storageFile), { recursive: true, mode: 0o750 });
    const temporary = `${storageFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify({ schema: SCHEMA, savedAt: now(), jobs }, null, 2)}\n`, { mode: 0o640 });
    fs.renameSync(temporary, storageFile);
  }

  function restore() {
    if (!fs.existsSync(storageFile)) return;
    const stored = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
    if (stored.schema !== SCHEMA || !Array.isArray(stored.jobs)) throw lifecycleError('Unknown update lifecycle journal.', 'UPDATE_JOURNAL_SCHEMA');
    jobs = stored.jobs.map(job => {
      if (job.status === 'downloading') return { ...job, status: 'available', error: 'Download interrupted by restart; retry required.', interruptedPhase: 'download' };
      if (job.status === 'staging') return { ...job, status: 'downloaded', error: 'Staging interrupted by restart; retry required.', interruptedPhase: 'stage' };
      return safeClone(job);
    });
    persist();
  }

  function getInternal(id) {
    const job = jobs.find(item => item.id === String(id || ''));
    if (!job) throw lifecycleError('Update lifecycle job not found.', 'UPDATE_JOB_NOT_FOUND');
    return job;
  }
  function get(id) { return safeClone(getInternal(id)); }
  function list() { return jobs.map(safeClone); }
  function save(job, status, fields = {}) {
    Object.assign(job, fields, { status, updatedAt: now() });
    job.history.push({ status, at: job.updatedAt });
    persist();
    return safeClone(job);
  }

  function create(input = {}) {
    const idempotencyKey = String(input.idempotencyKey || '').trim();
    const titleId = String(input.titleId || '').trim().toUpperCase();
    const expectedVersion = String(input.expectedVersion || '').trim();
    const platform = String(input.platform || '').trim().toLowerCase();
    const requiredAdapter = String(input.requiredAdapter || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 200) throw lifecycleError('A bounded idempotency key is required.', 'UPDATE_IDEMPOTENCY');
    const duplicate = jobs.find(job => job.idempotencyKey === idempotencyKey);
    if (duplicate) return { job: safeClone(duplicate), deduplicated: true };
    if (!/^(?:CUSA|PPSA)[0-9]{5}$/.test(titleId) || !/^\d+(?:\.\d+)*$/.test(expectedVersion)) throw lifecycleError('A valid title and numeric expected version are required.', 'UPDATE_EXPECTATION');
    if (!['ps4', 'ps5'].includes(platform) || !requiredAdapter) throw lifecycleError('Platform and required installer adapter are required.', 'UPDATE_ADAPTER_REQUIRED');
    const createdAt = now();
    const job = {
      id: uuid(), idempotencyKey, titleId, expectedVersion, platform, requiredAdapter,
      target: safeClone(input.target || {}), officialEvidence: safeClone(input.officialEvidence || {}), expectedSha256: input.expectedSha256 || null,
      status: 'available', downloadEvidence: null, stageEvidence: null, installEvidence: null, finalEvidence: null,
      error: null, failedPhase: null, createdAt, updatedAt: createdAt, history: [{ status: 'available', at: createdAt }],
    };
    jobs.push(job); persist(); audit('update-lifecycle-created', { jobId: job.id, titleId, expectedVersion, requiredAdapter });
    return { job: safeClone(job), deduplicated: false };
  }

  async function download(id) {
    const job = getInternal(id);
    if (job.status === 'downloaded' || job.status === 'staged' || job.status === 'install-requested' || job.status === 'verifying' || job.status === 'verified') return safeClone(job);
    if (job.status !== 'available') throw lifecycleError(`Cannot download from ${job.status}.`, 'UPDATE_DOWNLOAD_STATE');
    const capability = await downloader.probe({ titleId: job.titleId, expectedVersion: job.expectedVersion });
    if (capability?.available !== true || capability?.verifiedHash !== true) throw lifecycleError('Verified update downloader is unavailable.', 'UPDATE_DOWNLOADER_UNAVAILABLE');
    save(job, 'downloading', { error: null, failedPhase: null });
    try {
      const evidence = safeClone(await downloader.download({ jobId: job.id, titleId: job.titleId, expectedVersion: job.expectedVersion, officialEvidence: safeClone(job.officialEvidence) }));
      if (evidence?.verified !== true || !/^[a-f0-9]{64}$/.test(String(evidence.sha256 || '')) || !Number.isSafeInteger(Number(evidence.bytes)) || Number(evidence.bytes) <= 0) throw lifecycleError('Downloader returned incomplete hash evidence.', 'UPDATE_DOWNLOAD_EVIDENCE');
      if (job.expectedSha256 && evidence.sha256 !== job.expectedSha256) throw lifecycleError('Downloaded update hash differs from expected evidence.', 'UPDATE_DOWNLOAD_HASH');
      audit('update-downloaded', { jobId: job.id, sha256: evidence.sha256, bytes: evidence.bytes });
      return save(job, 'downloaded', { downloadEvidence: evidence, error: null });
    } catch (error) {
      save(job, 'available', { error: String(error.message || error), failedPhase: 'download' });
      throw error;
    }
  }

  async function stage(id) {
    const job = getInternal(id);
    if (['staged', 'install-requested', 'verifying', 'verified'].includes(job.status)) return safeClone(job);
    if (job.status !== 'downloaded' || !job.downloadEvidence?.verified) throw lifecycleError('Only a hash-verified download can be staged.', 'UPDATE_STAGE_STATE');
    const capability = await stager.probe({ target: safeClone(job.target), platform: job.platform });
    if (capability?.available !== true || capability?.capabilities?.hashBoundStage !== true) throw lifecycleError('Hash-bound staging adapter is unavailable.', 'UPDATE_STAGER_UNAVAILABLE');
    save(job, 'staging', { error: null, failedPhase: null });
    try {
      const evidence = safeClone(await stager.stage({ jobId: job.id, titleId: job.titleId, target: safeClone(job.target), downloadEvidence: safeClone(job.downloadEvidence), idempotencyKey: `${job.idempotencyKey}:stage` }));
      if (evidence?.staged !== true || evidence?.sha256 !== job.downloadEvidence.sha256) throw lifecycleError('Staging did not preserve download hash evidence.', 'UPDATE_STAGE_EVIDENCE');
      audit('update-staged', { jobId: job.id, sha256: evidence.sha256 });
      return save(job, 'staged', { stageEvidence: evidence, error: null });
    } catch (error) {
      save(job, 'downloaded', { error: String(error.message || error), failedPhase: 'stage' });
      throw error;
    }
  }

  function installerFor(job) {
    const adapter = installers[job.requiredAdapter];
    if (!adapter?.probe || !adapter?.requestInstall) throw lifecycleError(`Required installer ${job.requiredAdapter} is unavailable.`, 'UPDATE_INSTALLER_UNAVAILABLE');
    return adapter;
  }

  async function requestInstall(id) {
    const job = getInternal(id);
    if (job.status === 'verifying' || job.status === 'verified') return safeClone(job);
    if (!['staged', 'install-requested'].includes(job.status)) throw lifecycleError('Only staged updates can request installation.', 'UPDATE_INSTALL_STATE');
    const adapter = installerFor(job);
    const capability = await adapter.probe({ target: safeClone(job.target), platform: job.platform });
    const compatible = capability?.available === true && capability?.id === job.requiredAdapter && capability?.platform === job.platform && INSTALL_CAPABILITIES.every(key => capability?.capabilities?.[key] === true);
    if (!compatible) throw lifecycleError('Installer identity, platform or capabilities do not match the lifecycle contract.', 'UPDATE_INSTALLER_MISMATCH');
    const check = safeClone(await preflight.check({ job: safeClone(job), capability: safeClone(capability) }));
    if (check?.ok !== true) throw lifecycleError('Update install preflight failed.', 'UPDATE_PREFLIGHT', { checks: check });
    save(job, 'install-requested', { error: null, failedPhase: null, preflightEvidence: check });
    try {
      const evidence = safeClone(await adapter.requestInstall({ jobId: job.id, titleId: job.titleId, expectedVersion: job.expectedVersion, target: safeClone(job.target), stageEvidence: safeClone(job.stageEvidence), idempotencyKey: `${job.idempotencyKey}:install` }));
      if (evidence?.accepted !== true) throw lifecycleError('Installer did not accept the update handoff.', 'UPDATE_INSTALL_REJECTED');
      audit('update-install-requested', { jobId: job.id, adapter: job.requiredAdapter, accepted: true });
      return save(job, 'verifying', { installEvidence: evidence, error: null });
    } catch (error) {
      return save(job, 'needs_attention', { error: String(error.message || error), failedPhase: 'install' });
    }
  }

  async function verify(id) {
    const job = getInternal(id);
    if (job.status === 'verified') return safeClone(job);
    if (job.status !== 'verifying') throw lifecycleError('Only an accepted install request can be scan-verified.', 'UPDATE_VERIFY_STATE');
    const evidence = safeClone(await scanner.query({ jobId: job.id, titleId: job.titleId, expectedVersion: job.expectedVersion, consoleProfileId: job.target.consoleProfileId, volumeId: job.target.volumeId }));
    const matching = evidence?.available === true && evidence?.coverageComplete === true && Array.isArray(evidence.installs) && evidence.installs.some(row => String(row.titleId).toUpperCase() === job.titleId && String(row.version) === job.expectedVersion && String(row.volumeId) === String(job.target.volumeId) && ['observed', 'confirmed', 'installed'].includes(String(row.installState).toLowerCase()));
    if (!matching) return save(job, 'needs_attention', { finalEvidence: evidence, error: 'Post-install scan did not confirm the expected update version and volume.', failedPhase: 'verify' });
    audit('update-verified', { jobId: job.id, titleId: job.titleId, version: job.expectedVersion, scanRunId: evidence.scanRunId || null });
    return save(job, 'verified', { finalEvidence: evidence, error: null, failedPhase: null, verifiedAt: now() });
  }

  async function retry(id) {
    const job = getInternal(id);
    if (job.status !== 'needs_attention') throw lifecycleError('Only needs-attention jobs can retry.', 'UPDATE_RETRY_STATE');
    if (job.failedPhase === 'verify') { save(job, 'verifying', { error: null }); return verify(id); }
    if (job.failedPhase === 'install') { save(job, 'staged', { error: null }); return requestInstall(id); }
    throw lifecycleError('Retry phase is not recoverable from this state.', 'UPDATE_RETRY_PHASE');
  }

  restore();
  return Object.freeze({ create, download, stage, requestInstall, verify, retry, get, list });
}

module.exports = { createUpdateLifecycleService, INSTALL_CAPABILITIES };
