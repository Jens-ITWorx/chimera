'use strict';

const crypto = require('crypto');

const ID = /^[A-Za-z0-9_-]{8,96}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TITLE_ID = /^(?:CUSA|PPSA)\d{5}$/;
const ABI = 'chimera-etahen-link-1';
const FORBIDDEN = new Set(['url', 'host', 'port', 'path', 'rawpath', 'command', 'shell', 'elf', 'payload']);

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function id(value, label) { const result = String(value || ''); if (!ID.test(result)) fail('ETAHEN_SHIM_ID', `Invalid ${label}.`); return result; }
function hash(value, label) { const result = String(value || ''); if (!SHA256.test(result)) fail('ETAHEN_SHIM_HASH', `Invalid ${label}.`); return result; }
function contentId(value) { const result = String(value || ''); if (!/^[A-Z0-9_-]{9,96}$/.test(result)) fail('ETAHEN_SHIM_CONTENT', 'Invalid content ID.'); return result; }
function rejectRaw(value, depth = 0) {
  if (depth > 12) fail('ETAHEN_SHIM_DEPTH', 'Shim input nesting exceeds the configured bound.');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) { if (FORBIDDEN.has(String(key).toLowerCase())) fail('ETAHEN_SHIM_FIELD', `Forbidden shim field: ${key}.`); rejectRaw(child, depth + 1); }
}
function normalizeManifest(input = {}) {
  const revision = String(input.etahenRevision || '');
  if (!/^[a-f0-9]{40}$/.test(revision)) fail('ETAHEN_SHIM_REVISION', 'A full etaHEN revision must be pinned.');
  if (input.abiVersion !== ABI) fail('ETAHEN_SHIM_ABI', 'Unsupported shim ABI.');
  if (!Array.isArray(input.firmwares) || !input.firmwares.length || input.firmwares.some(item => !/^\d{1,2}\.\d{2}$/.test(String(item)))) fail('ETAHEN_SHIM_FIRMWARE', 'Invalid firmware allowlist.');
  const etahenVersion = String(input.etahenVersion || ''); if (!/^[A-Za-z0-9._+-]{1,48}$/.test(etahenVersion)) fail('ETAHEN_SHIM_VERSION', 'Invalid etaHEN version.');
  return Object.freeze({ shimId: id(input.shimId, 'shim ID'), abiVersion: ABI, etahenVersion, etahenRevision: revision, etahenBinarySha256: hash(input.etahenBinarySha256, 'etaHEN binary hash'), shimBinarySha256: hash(input.shimBinarySha256, 'shim binary hash'), firmwares: Object.freeze([...new Set(input.firmwares.map(String))]) });
}
function parseDpiResponse(value, maxBytes = 256) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value || ''), 'utf8');
  if (!bytes.length || bytes.length > maxBytes) fail('ETAHEN_DPI_RESPONSE_SIZE', 'DPI response size is invalid.');
  let parsed; try { parsed = JSON.parse(bytes.toString('utf8')); } catch (_) { fail('ETAHEN_DPI_RESPONSE_JSON', 'DPI response is not valid JSON.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length !== 1 || typeof parsed.res !== 'string' || !/^-?\d{1,6}$/.test(parsed.res)) fail('ETAHEN_DPI_RESPONSE_SCHEMA', 'DPI response schema is invalid.');
  return Object.freeze({ acknowledged: parsed.res === '0', resultCode: parsed.res, installed: false, postScanRequired: true });
}
function createShimSimulator({ manifest, response = '{"res":"0"}' } = {}) {
  const pinned = normalizeManifest(manifest); const requests = [];
  return Object.freeze({
    probe: () => Object.freeze({ transport: 'loopback-broker', abiVersion: pinned.abiVersion, shimId: pinned.shimId, shimBinarySha256: pinned.shimBinarySha256, etahenVersion: pinned.etahenVersion, etahenRevision: pinned.etahenRevision, etahenBinarySha256: pinned.etahenBinarySha256 }),
    submitDpi: request => { rejectRaw(request); requests.push(Object.freeze({ ...request })); return typeof response === 'function' ? response(request) : response; },
    requests: () => requests.map(item => Object.freeze({ ...item })),
  });
}
function createPinnedShim({ manifest, broker } = {}) {
  const pinned = normalizeManifest(manifest);
  if (!broker?.probe || !broker?.submitDpi) fail('ETAHEN_SHIM_BROKER', 'A structured loopback broker is required.');
  function probe(runtime = {}) {
    const reported = broker.probe();
    const exact = reported?.transport === 'loopback-broker' && reported.abiVersion === pinned.abiVersion && reported.shimId === pinned.shimId && reported.shimBinarySha256 === pinned.shimBinarySha256 && reported.etahenVersion === pinned.etahenVersion && reported.etahenRevision === pinned.etahenRevision && reported.etahenBinarySha256 === pinned.etahenBinarySha256 && runtime.version === pinned.etahenVersion && runtime.binarySha256 === pinned.etahenBinarySha256 && pinned.firmwares.includes(runtime.firmware);
    return Object.freeze({ available: exact, reason: exact ? 'exact-pinned-match' : 'unknown-or-mismatched-abi', transport: reported?.transport === 'loopback-broker' ? 'loopback-broker' : 'rejected', manifest: pinned });
  }
  function submitArtifact(input = {}, runtime = {}) {
    rejectRaw(input); const capability = probe(runtime); if (!capability.available) fail('ETAHEN_SHIM_UNAVAILABLE', 'Pinned etaHEN shim is unavailable.');
    const request = Object.freeze({ operation: 'dpi.install-ticket', ticketId: id(input.ticketId, 'artifact ticket'), artifactId: id(input.artifactId, 'artifact ID'), contentId: contentId(input.contentId), size: Number(input.size), sha256: hash(input.sha256, 'artifact hash') });
    if (!Number.isSafeInteger(request.size) || request.size <= 0) fail('ETAHEN_SHIM_SIZE', 'Invalid artifact size.');
    return parseDpiResponse(broker.submitDpi(request));
  }
  return Object.freeze({ manifest: pinned, probe, submitArtifact });
}

function createGuardedInstaller({ shim, now = () => Date.now(), checkpoint = () => {}, audit = () => {} } = {}) {
  if (!shim?.probe || !shim?.submitArtifact) fail('ETAHEN_INSTALLER_SHIM', 'Pinned shim is required.');
  function propose(input = {}) {
    rejectRaw(input); const runtime = input.runtime || {}; const capability = shim.probe(runtime);
    if (!capability.available) fail('ETAHEN_INSTALLER_CAPABILITY', 'Installer capability is unavailable.');
    if (input.artifact?.status !== 'staged' || input.artifact?.installed === true) fail('ETAHEN_INSTALLER_STAGING', 'A staged, uninstalled artifact is required.');
    if (input.recovery?.verified !== true) fail('ETAHEN_INSTALLER_RECOVERY', 'Verified recovery evidence is required.');
    const titleId = String(input.titleId || '').toUpperCase(); if (!TITLE_ID.test(titleId)) fail('ETAHEN_INSTALLER_TITLE', 'Invalid title ID.');
    const consoleId = id(input.consoleId, 'console ID'); const consoleProfileId = id(input.consoleProfileId, 'console profile');
    const runtimeEpoch = id(runtime.runtimeEpoch, 'runtime epoch'); const artifactId = id(input.artifact.artifactId, 'artifact ID');
    const plan = { planId: crypto.randomUUID().replaceAll('-', '_'), status: 'preflighted', consoleId, consoleProfileId, titleId, expectedVersion: String(input.expectedVersion || '').slice(0, 48), runtime: Object.freeze({ ...runtime }), runtimeEpoch, artifact: Object.freeze({ artifactId, ticketId: id(input.artifact.ticketId, 'artifact ticket'), contentId: contentId(input.artifact.contentId), size: Number(input.artifact.size), sha256: hash(input.artifact.sha256, 'artifact hash'), status: 'staged', installed: false }), recoveryReceiptId: id(input.recovery.receiptId, 'recovery receipt'), confirmation: `INSTALL ${titleId} ${artifactId} ${runtimeEpoch}`, installed: false, postScanRequired: true, createdAt: now() };
    if (!Number.isSafeInteger(plan.artifact.size) || plan.artifact.size <= 0) fail('ETAHEN_INSTALLER_SIZE', 'Invalid artifact size.');
    audit(Object.freeze({ type: 'etahen.install.preflighted', planId: plan.planId, consoleId, consoleProfileId, titleId, artifactSha256: plan.artifact.sha256, outcome: 'allowed' }));
    return Object.freeze(plan);
  }
  function confirm(plan, input = {}) {
    if (plan?.status !== 'preflighted' || input.runtimeEpoch !== plan.runtimeEpoch || input.confirmation !== plan.confirmation || input.localIntent !== true) fail('ETAHEN_INSTALLER_CONFIRMATION', 'Fresh exact local confirmation is required.');
    const confirmed = Object.freeze({ ...plan, status: 'confirmed', confirmedAt: now() }); audit(Object.freeze({ type: 'etahen.install.confirmed', planId: plan.planId, consoleId: plan.consoleId, outcome: 'allowed' })); return confirmed;
  }
  function apply(plan, input = {}) {
    if (plan?.status !== 'confirmed' || input.runtimeEpoch !== plan.runtimeEpoch) fail('ETAHEN_INSTALLER_STALE', 'Confirmed installer plan is stale.');
    const applying = Object.freeze({ ...plan, status: 'applying', appliedAt: now() }); checkpoint(applying);
    const result = shim.submitArtifact(applying.artifact, applying.runtime);
    const completed = Object.freeze({ ...applying, status: result.acknowledged ? 'acknowledged' : 'rollback_required', dpiResultCode: result.resultCode, acknowledged: result.acknowledged, installed: false, postScanRequired: true, acknowledgedAt: now() }); checkpoint(completed); audit(Object.freeze({ type: 'etahen.install.acknowledgement', planId: plan.planId, consoleId: plan.consoleId, acknowledged: result.acknowledged, resultCode: result.resultCode, installed: false })); return completed;
  }
  function runtimeLost(plan) {
    if (['applying', 'acknowledged', 'verifying'].includes(String(plan?.status))) return Object.freeze({ ...plan, status: 'outcome_unknown', installed: false, postScanRequired: true, confirmation: null });
    return Object.freeze({ ...plan, status: 'paused', installed: false, confirmation: null });
  }
  function verify(plan, scan = {}) {
    rejectRaw(scan); if (!['acknowledged', 'outcome_unknown', 'verifying', 'recovery_required'].includes(String(plan?.status))) fail('ETAHEN_INSTALLER_VERIFY_STATE', 'Installer plan is not awaiting verification.');
    const observedAt = Number(scan.observedAt);
    const complete = scan.coverage === 'complete' && scan.consoleId === plan.consoleId && scan.consoleProfileId === plan.consoleProfileId && scan.titleId === plan.titleId && scan.installState === 'observed' && Number.isSafeInteger(observedAt) && observedAt >= Number(plan.acknowledgedAt || plan.appliedAt || 0) && observedAt <= now() + 30000 && (!plan.expectedVersion || scan.installedVersion === plan.expectedVersion);
    if (!complete) return Object.freeze({ ...plan, status: 'recovery_required', installed: false, postScanRequired: true, verificationReason: 'complete-matching-post-scan-required' });
    const verified = Object.freeze({ ...plan, status: 'verified', installed: true, postScanRequired: false, verifiedAt: now(), installEvidence: Object.freeze({ source: 'complete-console-post-scan', scanRunId: id(scan.scanRunId, 'scan run ID'), observedAt, installedVersion: String(scan.installedVersion || '') }) }); checkpoint(verified); audit(Object.freeze({ type: 'etahen.install.verified', planId: plan.planId, consoleId: plan.consoleId, scanRunId: verified.installEvidence.scanRunId, installed: true })); return verified;
  }
  return Object.freeze({ propose, confirm, apply, runtimeLost, verify });
}

module.exports = { ABI, normalizeManifest, parseDpiResponse, createShimSimulator, createPinnedShim, createGuardedInstaller };
