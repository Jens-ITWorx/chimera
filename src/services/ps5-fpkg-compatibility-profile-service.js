'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = 'chimera.ps5-fpkg-compatibility-profile.v1';
const STATE_SCHEMA = 'chimera.ps5-fpkg-hardware-ledger.v1';
const TOP_LEVEL_KEYS = Object.freeze(['firmware', 'runtime', 'ps5upload', 'bridge', 'repository', 'capabilities']);
const SENSITIVE_KEY = /(token|secret|password|credential|private.?key|console.?host|ip.?address|origin)/i;

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function canonical(value) { return JSON.stringify(stable(value)); }
function sha256(value) { return crypto.createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex'); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function stateFailure(details) {
  return failure('De PS5-hardwareledger is ongeldig; launchbudget wordt niet vrijgegeven.', 'PS5_FPKG_HARDWARE_LEDGER_CORRUPT', details);
}
function assertNoSensitiveKeys(value, location = 'profile') {
  if (!value || typeof value !== 'object') return;
  for (const [key, nested] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) throw failure('Compatibilityprofielen mogen geen hosts, credentials of secrets bevatten.', 'PS5_FPKG_PROFILE_SECRET', { field: `${location}.${key}` });
    assertNoSensitiveKeys(nested, `${location}.${key}`);
  }
}
function plainObject(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure(`${field} moet een object zijn.`, 'PS5_FPKG_PROFILE_INVALID', { field });
  return stable(clone(value));
}
function exactHash(value, field) {
  const normalized = String(value || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw failure('Compatibilityprofiel mist een exacte runtime-SHA-256.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY', { field });
  return normalized;
}
function assertExactRuntimeIdentity(ps5upload) {
  if (!ps5upload?.runtimeIdentity || typeof ps5upload.runtimeIdentity !== 'object' || Array.isArray(ps5upload.runtimeIdentity)) {
    throw failure('Compatibilityprofiel mist een geattesteerde PS5Upload-runtime-identiteit.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY');
  }
  const identity = plainObject(ps5upload.runtimeIdentity, 'ps5upload.runtimeIdentity');
  if (identity.status !== 'exact' || !['production', 'diagnostic'].includes(identity.lane)) {
    throw failure('Compatibilityprofiel vereist een exact geattesteerde PS5Upload-runtime.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY', { status: identity.status || null, lane: identity.lane || null });
  }
  const engine = plainObject(identity.engine, 'ps5upload.runtimeIdentity.engine');
  const payload = plainObject(identity.payload, 'ps5upload.runtimeIdentity.payload');
  const engineExpected = exactHash(engine.expectedSha256, 'ps5upload.runtimeIdentity.engine.expectedSha256');
  const engineObserved = exactHash(engine.observedSha256, 'ps5upload.runtimeIdentity.engine.observedSha256');
  const payloadExpected = exactHash(payload.expectedSha256, 'ps5upload.runtimeIdentity.payload.expectedSha256');
  const payloadObserved = exactHash(payload.observedSha256, 'ps5upload.runtimeIdentity.payload.observedSha256');
  if (engineExpected !== engineObserved || payloadExpected !== payloadObserved) {
    throw failure('Compatibilityprofiel bevat runtime-hashdrift.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY');
  }
  const binding = identity.lane === 'diagnostic' ? plainObject(ps5upload.diagnostic, 'ps5upload.diagnostic') : ps5upload;
  if (engineObserved !== exactHash(binding.engineSha256, `${identity.lane}.engineSha256`) || payloadObserved !== exactHash(binding.payloadSha256, `${identity.lane}.payloadSha256`)) {
    throw failure('Runtime-identiteit is niet aan de geselecteerde compatibilitylane gebonden.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY');
  }
  if (String(engine.version || '') !== String(ps5upload.version || '') || String(payload.version || '') !== String(ps5upload.version || '')) {
    throw failure('Runtime-identiteit bevat geen exacte engine- en payloadversie.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY');
  }
  if (identity.dpi?.active === true) {
    const dpiExpected = exactHash(identity.dpi.expectedSha256, 'ps5upload.runtimeIdentity.dpi.expectedSha256');
    const dpiObserved = exactHash(identity.dpi.observedSha256, 'ps5upload.runtimeIdentity.dpi.observedSha256');
    if (dpiExpected !== dpiObserved || dpiObserved !== exactHash(ps5upload.dpiSha256, 'ps5upload.dpiSha256')) throw failure('Actieve DPI-bytes wijken af van het compatibilityprofiel.', 'PS5_FPKG_PROFILE_RUNTIME_IDENTITY');
  }
}
function normalizeProfile(input) {
  const source = plainObject(input, 'profile');
  const unexpected = Object.keys(source).filter(key => !TOP_LEVEL_KEYS.includes(key));
  if (unexpected.length) {
    const code = unexpected.some(key => SENSITIVE_KEY.test(key)) ? 'PS5_FPKG_PROFILE_SECRET' : 'PS5_FPKG_PROFILE_INVALID';
    throw failure('Compatibilityprofiel bevat niet-toegestane velden.', code, { unexpected });
  }
  assertNoSensitiveKeys(source);
  const firmware = String(source.firmware || '').trim();
  if (!/^\d{1,2}\.\d{2}$/.test(firmware)) throw failure('Een exacte PS5-firmwareversie is vereist.', 'PS5_FPKG_PROFILE_INVALID', { field: 'firmware' });
  for (const field of TOP_LEVEL_KEYS.slice(1)) plainObject(source[field], field);
  assertExactRuntimeIdentity(source.ps5upload);
  return stable({
    firmware,
    runtime: plainObject(source.runtime, 'runtime'),
    ps5upload: plainObject(source.ps5upload, 'ps5upload'),
    bridge: plainObject(source.bridge, 'bridge'),
    repository: plainObject(source.repository, 'repository'),
    capabilities: plainObject(source.capabilities, 'capabilities'),
  });
}

function createPs5FpkgCompatibilityProfileService({ stateFile, now = Date.now, uuid = () => crypto.randomUUID(), recoverInProgress = true } = {}) {
  const file = path.resolve(String(stateFile || ''));
  const lockFile = `${file}.lock`;
  if (!String(stateFile || '').trim()) throw new TypeError('Een compatibility-profile stateFile is vereist.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  function validateState(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema !== STATE_SCHEMA
        || (parsed.profile !== null && (!parsed.profile || typeof parsed.profile !== 'object' || Array.isArray(parsed.profile)))
        || !Array.isArray(parsed.runs)) throw stateFailure({ reason: 'schema' });
    for (const run of parsed.runs) {
      if (!run || typeof run !== 'object' || Array.isArray(run) || typeof run.id !== 'string'
          || !/^[a-f0-9]{64}$/.test(String(run.profileFingerprint || ''))
          || !/^[a-f0-9]{64}$/.test(String(run.artifactSha256 || ''))
          || !['in_progress', 'launch_verified', 'failed', 'outcome_unknown'].includes(run.status)) {
        throw stateFailure({ reason: 'run-shape' });
      }
    }
    return parsed;
  }
  function readState() {
    try {
      return validateState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      if (error?.code === 'ENOENT') return { schema: STATE_SCHEMA, profile: null, runs: [] };
      if (error?.code === 'PS5_FPKG_HARDWARE_LEDGER_CORRUPT') throw error;
      throw stateFailure({ reason: 'read-or-parse', cause: error?.code || error?.name || 'unknown' });
    }
  }
  let state = readState();
  function persist() {
    const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const descriptor = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(state, null, 2));
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    try {
      fs.renameSync(temporary, file);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch (_) {}
      throw error;
    }
  }
  function withLedgerLock(callback) {
    let descriptor;
    try {
      descriptor = fs.openSync(lockFile, 'wx', 0o600);
    } catch (error) {
      if (error?.code === 'EEXIST') throw failure('Een andere controller wijzigt de hardwareledger.', 'PS5_FPKG_HARDWARE_LEDGER_BUSY');
      throw error;
    }
    try {
      state = readState();
      return callback();
    } finally {
      fs.closeSync(descriptor);
      try { fs.unlinkSync(lockFile); } catch (error) {
        throw failure('Hardwareledger-lock kon niet veilig worden opgeruimd.', 'PS5_FPKG_HARDWARE_LEDGER_BUSY', { cause: error?.code || 'unknown' });
      }
    }
  }
  if (recoverInProgress && state.runs.some(run => run.status === 'in_progress')) {
    withLedgerLock(() => {
      let recovered = false;
      for (const run of state.runs) {
        if (run.status === 'in_progress') {
          run.status = 'outcome_unknown'; run.interruptedAt = now();
          run.errorCode = 'PS5_FPKG_HARDWARE_RUN_INTERRUPTED'; recovered = true;
        }
      }
      if (recovered) persist();
    });
  }
  function current() { state = readState(); return state.profile ? clone(state.profile) : null; }
  function freeze(input) {
    const normalized = normalizeProfile(input);
    const fingerprint = sha256(normalized);
    return withLedgerLock(() => {
      if (state.profile) {
        if (state.profile.fingerprint !== fingerprint) throw failure('Het actieve compatibilityprofiel is immutable; runtime- of bronwijziging vereist een nieuw expliciet P15-profiel.', 'PS5_FPKG_PROFILE_IMMUTABLE', { expected: state.profile.fingerprint, actual: fingerprint });
        return clone(state.profile);
      }
      state.profile = { schema: SCHEMA, id: String(uuid()), frozenAt: now(), fingerprint, ...normalized };
      persist(); return clone(state.profile);
    });
  }
  function assertCurrent(input) {
    state = readState();
    if (!state.profile) throw failure('Er is geen bevroren PS5 fPKG-compatibilityprofiel.', 'PS5_FPKG_PROFILE_MISSING');
    const actual = sha256(normalizeProfile(input));
    if (actual !== state.profile.fingerprint) throw failure('De huidige runtime of bronidentiteit wijkt af van het bevroren compatibilityprofiel.', 'PS5_FPKG_PROFILE_DRIFT', { expected: state.profile.fingerprint, actual });
    return current();
  }
  function runs() { state = readState(); return clone(state.runs); }
  function semanticRunKey(profileFingerprint, _artifactSha256, plan) {
    return sha256({
      profileFingerprint,
      experimentId: String(plan.experimentId || plan.matrixId || '').trim(),
      role: String(plan.role || '').trim().toLowerCase(),
      titleId: String(plan.titleId || '').trim().toUpperCase(),
      route: String(plan.route || '').trim(),
    });
  }
  function beginRun(input = {}) {
    const profileFingerprint = String(input.profileFingerprint || '').toLowerCase();
    const artifactSha256 = String(input.artifactSha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(artifactSha256)) throw failure('Hardwareplan mist een exacte artifact-SHA-256.', 'PS5_FPKG_HARDWARE_PLAN_INVALID');
    const plan = plainObject(input.plan, 'plan'); assertNoSensitiveKeys(plan, 'plan');
    const planSha256 = sha256(plan);
    return withLedgerLock(() => {
      if (!state.profile) throw failure('Hardwarekwalificatie vereist een bevroren compatibilityprofiel.', 'PS5_FPKG_PROFILE_MISSING');
      if (profileFingerprint !== state.profile.fingerprint) throw failure('Hardwareplan wijkt af van het bevroren compatibilityprofiel.', 'PS5_FPKG_PROFILE_DRIFT');
      const semanticKey = semanticRunKey(profileFingerprint, artifactSha256, plan);
      const previous = state.runs.find(run => run.semanticKey === semanticKey
        || semanticRunKey(run.profileFingerprint, run.artifactSha256, run.plan || {}) === semanticKey);
      if (previous) throw failure('Deze experimentrol is al gebruikt; metadatawijziging mag geen retrybudget openen.', 'PS5_FPKG_HARDWARE_RUN_ALREADY_USED', { runId: previous.id, status: previous.status });
      const key = sha256({ profileFingerprint, artifactSha256, planSha256 });
      const run = { id: String(uuid()), key, semanticKey, profileFingerprint, artifactSha256, planSha256, plan, status: 'in_progress', startedAt: now(), completedAt: null, evidence: null };
      state.runs.push(run); persist(); return clone(run);
    });
  }
  function completeRun(id, { status, evidence = null } = {}) {
    if (!['launch_verified', 'failed', 'outcome_unknown'].includes(status)) throw failure('Hardware-run heeft een ongeldige terminale status.', 'PS5_FPKG_HARDWARE_RUN_STATE');
    assertNoSensitiveKeys(evidence, 'evidence');
    return withLedgerLock(() => {
      const run = state.runs.find(item => item.id === String(id || ''));
      if (!run || run.status !== 'in_progress') throw failure('Hardware-run is niet actief of al afgesloten.', 'PS5_FPKG_HARDWARE_RUN_STATE');
      run.status = status; run.completedAt = now(); run.evidence = evidence == null ? null : stable(clone(evidence));
      persist(); return clone(run);
    });
  }
  return Object.freeze({ freeze, current, assertCurrent, beginRun, completeRun, runs });
}

module.exports = { SCHEMA, STATE_SCHEMA, createPs5FpkgCompatibilityProfileService };
