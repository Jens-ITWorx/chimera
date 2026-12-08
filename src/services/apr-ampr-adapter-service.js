'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PINNED_UPSTREAM = Object.freeze({
  adapterId: 'ps5-game-compressor-apr-simulator', adapterVersion: '1.0.3',
  gameCompressorRevision: '98f7aac7c897f8959e2b5ff97036b56602f4db1d',
  amprEmuRevision: '7fbc4fda640510d04cfe529bd798b8d47380e84f',
  sourceUrl: 'https://github.com/juma-sayeh/PS5-Game-Compressor/releases/tag/v1.0.3',
});
const ID = /^[a-z0-9][a-z0-9._-]{0,95}$/i;

function adapterError(code, message) { return Object.assign(new Error(message), { code }); }
function inside(root, candidate) { const relative = path.relative(root, candidate); return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)); }
function allowedRoot(value, roots) { const target = path.resolve(String(value || '')); if (!roots.map(item => path.resolve(String(item))).some(root => inside(root, target))) throw adapterError('APR_LOCATION_UNSUPPORTED', 'Source is outside configured staging roots.'); if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw adapterError('APR_LOCATION_UNSUPPORTED', 'Source staging root is unavailable.'); return target; }
function sha256File(filename) { const digest = crypto.createHash('sha256'); const descriptor = fs.openSync(filename, 'r'); const buffer = Buffer.allocUnsafe(1024 * 1024); try { let size; do { size = fs.readSync(descriptor, buffer, 0, buffer.length, null); if (size) digest.update(buffer.subarray(0, size)); } while (size); } finally { fs.closeSync(descriptor); } return digest.digest('hex'); }
function compareVersion(left, right) { const a = String(left || '').split('.').map(Number); const b = String(right || '').split('.').map(Number); for (let index = 0; index < Math.max(a.length, b.length); index += 1) { const difference = (a[index] || 0) - (b[index] || 0); if (difference) return Math.sign(difference); } return 0; }
function relative(root, filename) { return path.relative(root, filename).split(path.sep).join('/'); }

function createAprAmprAdapterService({ patchService, sourceRoots = [], artifact, workspaceRoot, supportedFirmwares = [], simulationMode = false, now = Date.now, hooks = {} } = {}) {
  if (!patchService?.apply || !patchService?.rollback) throw new TypeError('Patch bundle staging service is required.');
  const workspace = path.resolve(String(workspaceRoot || '')); fs.mkdirSync(workspace, { recursive: true, mode: 0o750 });
  const firmwareSet = new Set(supportedFirmwares.map(String));

  function probe() {
    return Object.freeze({
      ...PINNED_UPSTREAM, available: simulationMode, mode: simulationMode ? 'simulator' : 'unavailable',
      capabilities: { requirementDetection: true, pinnedArtifactStaging: true, indexLifecycle: true, stagingRollback: true, liveConsoleMutation: false, consoleCompatibleIndex: false },
      requirements: { kstuffLiteMinimum: '1.07', firmwarePolicy: 'explicit-profile-allowlist', supportedFormats: ['folder'], supportedLocations: ['external-staging'] },
      unavailableReason: simulationMode ? null : 'Exact console-compatible AMPR index/image mutation contract is not enabled.',
    });
  }

  function scan(sourceRoot) {
    const source = allowedRoot(sourceRoot, sourceRoots); const queue = [{ folder: source, depth: 0 }]; const files = []; let seen = 0;
    while (queue.length) {
      const current = queue.shift(); if (current.depth > 16) throw adapterError('APR_SCAN_LIMIT', 'APR requirement scan exceeded maximum depth.');
      for (const entry of fs.readdirSync(current.folder, { withFileTypes: true })) {
        if (entry.name === '.chimera') continue;
        const filename = path.join(current.folder, entry.name); const stat = fs.lstatSync(filename); seen += 1; if (seen > 20_000) throw adapterError('APR_SCAN_LIMIT', 'APR requirement scan exceeded maximum entries.');
        if (stat.isSymbolicLink()) throw adapterError('APR_PATH_UNSAFE', 'APR staging trees may not contain symbolic links.');
        if (stat.isDirectory()) queue.push({ folder: filename, depth: current.depth + 1 }); else if (stat.isFile()) files.push({ filename, relativePath: relative(source, filename), size: stat.size }); else throw adapterError('APR_PATH_UNSAFE', 'APR staging trees may contain only regular files.');
      }
    }
    return { source, files };
  }

  function detectRequirements({ sourceRoot }) {
    const scanned = scan(sourceRoot); const modules = scanned.files.filter(item => path.posix.basename(item.relativePath).toLowerCase() === 'libsceampr.sprx'); const indexes = scanned.files.filter(item => path.posix.basename(item.relativePath).toLowerCase() === 'ampr_emu.index');
    if (modules.length > 1 || indexes.length > 1) throw adapterError('APR_AMBIGUOUS', 'Multiple APR modules or indexes require manual review.');
    const module = modules[0]; const index = indexes[0]; let indexState = index ? 'external-unverified' : 'absent'; let indexMetadata = null;
    if (index && index.size <= 4 * 1024 * 1024) try { const parsed = JSON.parse(fs.readFileSync(index.filename, 'utf8')); if (parsed.format === 'chimera-ampr-index-simulator-v1' && parsed.upstream?.gameCompressorRevision === PINNED_UPSTREAM.gameCompressorRevision) { indexState = 'current'; indexMetadata = parsed; } } catch (_) {}
    return Object.freeze({
      required: Boolean(module), sourceRoot: scanned.source,
      evidence: module ? { method: 'bounded-filename-scan', relativePath: module.relativePath, size: module.size, sha256: sha256File(module.filename), observedAt: Number(now()), confidence: 'high' } : { method: 'bounded-filename-scan', observedAt: Number(now()), confidence: 'high', finding: 'module-not-found' },
      module: module ? { ...module, sha256: sha256File(module.filename) } : null,
      index: index ? { ...index, sha256: sha256File(index.filename), state: indexState, metadata: indexMetadata } : { state: 'absent' },
      inventory: scanned.files,
    });
  }

  function preflight(input) {
    const detection = detectRequirements(input); const reasons = []; const format = String(input.format || '').toLowerCase(); const storage = String(input.storage || '').toLowerCase();
    if (!simulationMode) reasons.push({ code: 'APR_LIVE_UNAVAILABLE', detail: probe().unavailableReason });
    if (!detection.required) reasons.push({ code: 'APR_NOT_REQUIRED', detail: 'libSceAmpr.sprx was not found with bounded evidence.' });
    if (!firmwareSet.has(String(input.firmware || ''))) reasons.push({ code: 'APR_FIRMWARE_UNSUPPORTED', detail: `Firmware ${input.firmware || 'unknown'} is not in the pinned adapter profile.` });
    if (compareVersion(input.kstuffVersion, '1.07') < 0) reasons.push({ code: 'APR_KSTUFF_UNSUPPORTED', detail: 'KStuff Lite 1.07 or newer is required by the pinned upstream workflow.' });
    if (format !== 'folder') reasons.push({ code: 'APR_FORMAT_UNSUPPORTED', detail: format === 'exfat' && detection.index.state === 'absent' ? 'Existing exFAT without ampr_emu.index is not an automatic upstream case.' : `Format ${format || 'unknown'} has no safe local staging adapter.` });
    if (storage === 'internal' && detection.index.state === 'absent') reasons.push({ code: 'APR_LOCATION_UNSUPPORTED', detail: 'Create the index from an external staging copy before an internal read-only workflow.' });
    if (!artifact?.path || !artifact.sha256 || !artifact.version) reasons.push({ code: 'APR_ARTIFACT_UNPINNED', detail: 'A versioned APR-EMU artifact with SHA-256 is required.' });
    else if (!fs.existsSync(artifact.path) || sha256File(artifact.path) !== artifact.sha256) reasons.push({ code: 'APR_ARTIFACT_MISMATCH', detail: 'Pinned APR-EMU artifact hash does not match.' });
    return Object.freeze({ supported: reasons.length === 0, reasons, detection, adapter: probe(), mountSettingsProposal: { readOnly: true, sectorSize: 4096, applied: false, source: PINNED_UPSTREAM.sourceUrl } });
  }

  function buildSimulatorIndex(preflightResult, input) {
    const entries = preflightResult.detection.inventory.filter(item => !['ampr_emu.index', 'libsceampr.sprx'].includes(path.posix.basename(item.relativePath).toLowerCase())).map(item => ({ path: item.relativePath, size: item.size, sha256: sha256File(item.filename) })).sort((a, b) => a.path.localeCompare(b.path));
    return { schemaVersion: 1, format: 'chimera-ampr-index-simulator-v1', consoleCompatible: false, titleId: String(input.titleId || '').toUpperCase(), generatedAt: Number(now()), upstream: { ...PINNED_UPSTREAM }, entries };
  }

  async function stage(input) {
    const check = preflight(input); if (!check.supported) throw Object.assign(adapterError('APR_PREFLIGHT', check.reasons.map(item => item.code).join(', ')), { reasons: check.reasons });
    if (!ID.test(String(input.applicationId || ''))) throw adapterError('APR_APPLICATION_ID', 'A safe applicationId is required.');
    if (check.detection.index.state === 'absent') throw adapterError('APR_INDEX_BOOTSTRAP_REQUIRED', 'Simulator rebuild requires an existing index so rollback has exact source evidence.');
    const bundle = path.join(workspace, input.applicationId); if (fs.existsSync(bundle)) throw adapterError('APR_WORKSPACE_COLLISION', 'APR adapter workspace already exists.'); fs.mkdirSync(path.join(bundle, 'files'), { recursive: true, mode: 0o750 });
    const moduleOutput = path.join(bundle, 'files', 'libSceAmpr.sprx'); fs.copyFileSync(artifact.path, moduleOutput, fs.constants.COPYFILE_EXCL);
    const indexDocument = buildSimulatorIndex(check, input); const indexOutput = path.join(bundle, 'files', 'ampr_emu.index'); fs.writeFileSync(indexOutput, `${JSON.stringify(indexDocument)}\n`, { mode: 0o600 });
    const operations = [
      { id: 'apr-emu-module', type: 'replace-file', sourcePath: check.detection.module.relativePath, sourceSha256: check.detection.module.sha256, replacementPath: 'files/libSceAmpr.sprx', replacementSha256: artifact.sha256, outputSha256: artifact.sha256 },
      { id: 'ampr-index', type: 'replace-file', sourcePath: check.detection.index.relativePath, sourceSha256: check.detection.index.sha256, replacementPath: 'files/ampr_emu.index', replacementSha256: sha256File(indexOutput), outputSha256: sha256File(indexOutput) },
    ];
    const manifest = { schemaVersion: 1, bundleId: 'apr-ampr-staging', version: PINNED_UPSTREAM.adapterVersion, revision: `${PINNED_UPSTREAM.gameCompressorRevision}:${PINNED_UPSTREAM.amprEmuRevision}`, applicability: { titleId: input.titleId, version: { min: input.version, max: input.version }, firmware: { min: input.firmware, max: input.firmware }, loaders: [input.loader], storage: [input.storage], formats: [input.format] }, operations };
    hooks.beforeApply?.({ input, check, manifest });
    const result = await patchService.apply({ manifest, sourceRoot: input.sourceRoot, bundleRoot: bundle, context: { titleId: input.titleId, version: input.version, firmware: input.firmware, loader: input.loader, storage: input.storage, format: input.format }, applicationId: input.applicationId });
    const verified = detectRequirements({ sourceRoot: result.outputRoot }); if (verified.index.state !== 'current' || verified.module.sha256 !== artifact.sha256) throw adapterError('APR_POST_VERIFY', 'Staged APR module/index verification failed.');
    return Object.freeze({ ...result, state: 'verified', adapter: probe(), requirementEvidence: check.detection.evidence, index: verified.index, mountSettingsProposal: check.mountSettingsProposal, lifecycle: ['detected', 'preflight-passed', 'index-rebuilding', 'staged', 'verified'] });
  }

  async function rollback(applicationId) { const result = await patchService.rollback(applicationId); return Object.freeze({ ...result, adapter: probe(), lifecycle: ['rollback-preflight', 'rollback-staged', 'rolled-back'] }); }
  return Object.freeze({ probe, detectRequirements, preflight, stage, rollback });
}

module.exports = { createAprAmprAdapterService, PINNED_UPSTREAM };
