'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn: nodeSpawn } = require('node:child_process');
const nodeFetch = require('node-fetch');
const { classifyPs5UploadRuntimeIdentity } = require('./ps5upload-runtime-identity');
const {
  LINUX_LISTENER_PROCESS_EVIDENCE,
  LINUX_PROCESS_EVIDENCE,
  LINUX_PROCESS_GUARD_PATH,
  createLinuxListenerProcessInspector,
  createLinuxProcessInspector,
  createPidfdProcessTerminator,
  sameLinuxListenerProcess,
  sameLinuxProcessIdentity,
  verifyLinuxProcessGuard,
} = require('./linux-listener-process');

const PS5UPLOAD_RUNTIME = Object.freeze({
  version: '5.4.19',
  revision: 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41',
  enginePort: 19113,
  transferPort: 9113,
  managementPort: 9114,
  loaderPort: 9021,
  engineSha256: 'd4055f43a57b36d1d2dec3e70ec03f73c9c47bc311d2b2f87145509ed53c8ba5',
  payloadSha256: '33665dd87ede0dd020522222e9240405bac5036157132ba5fa92624378f94c7c',
  dpiSha256: '643947b41516eea2c6b74fc24d40e465f918c9601a10fe09bb1c1b38ecc47419',
  enginePath: '/payloads/ps5upload/5.4.19/ps5upload-engine-static',
  payloadPath: '/payloads/ps5upload/5.4.19/ps5upload.elf',
  dpiPath: '/payloads/ps5upload/5.4.19/ezremote-dpi.elf',
  dpiPort: 9040,
});

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function validHost(value) {
  const host = String(value || '').trim();
  return Boolean(host && host.length <= 253 && /^[A-Za-z0-9.-]+$/.test(host) && !host.startsWith('.') && !host.endsWith('.'));
}
function fileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  try {
    for (;;) {
      const length = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (!length) break;
      hash.update(buffer.subarray(0, length));
    }
  } finally { fs.closeSync(descriptor); }
  return hash.digest('hex');
}
function inspectArtifact(filePath, expectedSha256, { executable = false } = {}) {
  const resolved = path.resolve(String(filePath || ''));
  if (!fs.existsSync(resolved)) return { path: resolved, verified: false, reason: 'missing', expectedSha256 };
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) return { path: resolved, verified: false, reason: 'not-a-file', expectedSha256 };
  const sha256 = fileSha256(resolved);
  if (sha256 !== expectedSha256) return { path: resolved, verified: false, reason: 'sha256-mismatch', expectedSha256, sha256, size: stat.size };
  if (executable && process.platform !== 'win32') {
    try { fs.accessSync(resolved, fs.constants.X_OK); }
    catch (_) { return { path: resolved, verified: false, reason: 'not-executable', expectedSha256, sha256, size: stat.size }; }
  }
  return { path: resolved, verified: true, expectedSha256, sha256, size: stat.size };
}
function defaultTcpProbe({ host, port, timeoutMs = 1_500 }) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = value => { if (settled) return; settled = true; socket.destroy(); resolve(value); };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}
function defaultTcpSend({ host, port, bytes, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let connected = false;
    socket.setTimeout(timeoutMs);
    socket.once('timeout', () => socket.destroy(failure('De PS5 ELF-loader reageerde niet tijdig.', 'PS5UPLOAD_LOADER_TIMEOUT')));
    socket.once('error', reject);
    socket.once('connect', () => {
      connected = true;
      socket.setTimeout(0);
      socket.end(bytes, error => error ? reject(error) : resolve({ ok: true, bytes: bytes.length }));
    });
    socket.once('close', hadError => {
      if (!connected && !hadError) reject(failure('De PS5 ELF-loader sloot de verbinding.', 'PS5UPLOAD_LOADER_CLOSED'));
    });
  });
}

function createPs5UploadRuntimeService({
  enginePath = PS5UPLOAD_RUNTIME.enginePath,
  payloadPath = PS5UPLOAD_RUNTIME.payloadPath,
  dpiPath = PS5UPLOAD_RUNTIME.dpiPath,
  expectedEngineSha256 = PS5UPLOAD_RUNTIME.engineSha256,
  expectedPayloadSha256 = PS5UPLOAD_RUNTIME.payloadSha256,
  expectedDpiSha256 = PS5UPLOAD_RUNTIME.dpiSha256,
  diagnostic = null,
  consoleHost = () => '',
  fetch = nodeFetch,
  spawn = nodeSpawn,
  tcpProbe = defaultTcpProbe,
  enginePortProbe = defaultTcpProbe,
  tcpSend = defaultTcpSend,
  inspectExistingEngine = null,
  inspectSpawnedProcess = null,
  terminateProvenProcess = null,
  processPlatform = process.platform,
  processGuardPath = LINUX_PROCESS_GUARD_PATH,
  verifyProcessGuard = null,
  waitForEngine,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)),
  logger = { info() {}, warn() {}, error() {} },
} = {}) {
  const diagnosticProfile = diagnostic == null ? null : Object.freeze({
    identity: String(diagnostic.identity || ''),
    baseRevision: String(diagnostic.baseRevision || '').toLowerCase(),
    observationSchema: String(diagnostic.observationSchema || ''),
    sourceSha256: String(diagnostic.sourceSha256 || '').toLowerCase(),
    diffSha256: String(diagnostic.diffSha256 || '').toLowerCase(),
  });
  if (diagnosticProfile && (!/^[a-z0-9][a-z0-9._-]{1,127}$/.test(diagnosticProfile.identity)
      || diagnosticProfile.baseRevision !== PS5UPLOAD_RUNTIME.revision
      || !/^[a-z0-9][a-z0-9._-]{1,127}$/.test(diagnosticProfile.observationSchema)
      || !/^[a-f0-9]{64}$/.test(diagnosticProfile.sourceSha256)
      || !/^[a-f0-9]{64}$/.test(diagnosticProfile.diffSha256))) {
    throw new TypeError('Het PS5Upload-diagnosticprofiel mist exacte begrensde provenance.');
  }
  let child = null;
  let spawnedProcess = null;
  let adoptedProcess = null;
  let lastExit = null;
  let stderrTail = '';
  let engineAttestation = null;
  let payloadAttestation = null;
  let dpiAttestation = null;
  const origin = `http://127.0.0.1:${PS5UPLOAD_RUNTIME.enginePort}`;
  const inspectExisting = inspectExistingEngine || createLinuxListenerProcessInspector({ platform: processPlatform });
  const inspectSpawned = inspectSpawnedProcess || createLinuxProcessInspector({ platform: processPlatform });
  const processGuardVerifier = verifyProcessGuard || (() => verifyLinuxProcessGuard({ guardPath: processGuardPath, platform: processPlatform }));
  const terminateProven = terminateProvenProcess || createPidfdProcessTerminator({
    guardPath: processGuardPath,
    platform: processPlatform,
    verifyGuard: processGuardVerifier,
  });

  function normalizedLinuxProcess(value, expectedEvidence) {
    if (!value || value.verified !== true) return null;
    const bootId = String(value.bootId || '').toLowerCase();
    const pid = Number(value.pid);
    const startTimeTicks = String(value.startTimeTicks || '');
    const socketInode = expectedEvidence === LINUX_LISTENER_PROCESS_EVIDENCE ? String(value.socketInode || '') : null;
    const exePath = path.resolve(String(value.exePath || ''));
    const exeDev = String(value.exeDev || '');
    const exeIno = String(value.exeIno || '');
    const sha256 = String(value.sha256 || '').toLowerCase();
    const uid = Number(value.uid);
    const namespaces = Object.freeze({
      net: String(value.namespaces?.net || ''),
      pid: String(value.namespaces?.pid || ''),
      mnt: String(value.namespaces?.mnt || ''),
    });
    const cgroup = String(value.cgroup || '');
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(bootId)
        || !Number.isSafeInteger(pid) || pid <= 0
        || !/^[0-9]+$/.test(startTimeTicks)
        || (socketInode != null && !/^[0-9]+$/.test(socketInode))
        || !/^[0-9]+$/.test(exeDev) || !/^[0-9]+$/.test(exeIno)
        || !Number.isSafeInteger(uid) || uid < 0
        || Object.values(namespaces).some(namespace => !/^[a-z]+:\[[0-9]+\]$/.test(namespace))
        || !cgroup || cgroup.length > 4_096
        || exePath !== path.resolve(enginePath) || sha256 !== String(expectedEngineSha256).toLowerCase()
        || value.evidence !== expectedEvidence) return null;
    return Object.freeze({
      bootId, pid, startTimeTicks, ...(socketInode == null ? {} : { socketInode }), exePath, exeDev, exeIno, sha256,
      uid, namespaces, cgroup, evidence: value.evidence,
    });
  }
  async function inspectAdoptableEngine() {
    try {
      const observed = await inspectExisting({
        host: '127.0.0.1',
        enginePath: path.resolve(enginePath),
        expectedSha256: expectedEngineSha256,
        port: PS5UPLOAD_RUNTIME.enginePort,
      });
      return { identity: normalizedLinuxProcess(observed, LINUX_LISTENER_PROCESS_EVIDENCE), observed };
    } catch (error) {
      return { identity: null, observed: { verified: false, reason: 'process-inspection-failed', error: error?.code || error?.name || 'unknown' } };
    }
  }
  async function inspectSpawnedEngine(pid) {
    try {
      const observed = await inspectSpawned({
        pid,
        enginePath: path.resolve(enginePath),
        expectedSha256: expectedEngineSha256,
      });
      return { identity: normalizedLinuxProcess(observed, LINUX_PROCESS_EVIDENCE), observed };
    } catch (error) {
      return { identity: null, observed: { verified: false, reason: 'process-inspection-failed', error: error?.code || error?.name || 'unknown' } };
    }
  }
  async function stableSpawnedProcessEvidence(pid) {
    const before = await inspectSpawnedEngine(pid);
    if (!before.identity) return { exact: false, details: before.observed };
    await delay(0);
    const after = await inspectSpawnedEngine(pid);
    if (!after.identity || !sameLinuxProcessIdentity(before.identity, after.identity)) {
      return { exact: false, details: after.observed || { reason: 'process-identity-drift' } };
    }
    return { exact: true, identity: after.identity };
  }
  function clearAdoptedProcess() {
    adoptedProcess = null;
    if (!child) engineAttestation = null;
  }
  async function stableListenerProcessEvidence() {
    const before = await inspectAdoptableEngine();
    if (!before.identity) return { exact: false, details: before.observed };
    const profile = await engineProbe();
    const after = await inspectAdoptableEngine();
    if (!after.identity || !sameLinuxListenerProcess(before.identity, after.identity)) {
      return { exact: false, details: after.observed || { reason: 'process-identity-drift' } };
    }
    return { exact: true, identity: after.identity, profile };
  }
  async function stableAdoptableEngine() {
    const proven = await stableListenerProcessEvidence();
    if (!proven.exact) return proven;
    if (!proven.profile?.available) return { exact: false, profile: proven.profile, details: proven.profile };
    return proven;
  }
  async function validateAdoptedProcess() {
    if (!adoptedProcess) return { exact: false, profile: null };
    const proven = await stableAdoptableEngine();
    if (proven.exact && sameLinuxListenerProcess(adoptedProcess, proven.identity)) return proven;
    clearAdoptedProcess();
    return { exact: false, profile: proven.profile || null, details: proven.details };
  }
  async function currentEngineState() {
    if (child) {
      if (processPlatform === 'linux') {
        if (!spawnedProcess || Number(child.pid) !== spawnedProcess.pid) {
          const profile = await engineProbe();
          return { profile, exact: false, processOwned: false, ownership: null, pid: child.pid || null };
        }
        const validation = await stableAdoptableEngine();
        const processExact = Boolean(validation.exact
          && sameLinuxProcessIdentity(spawnedProcess, validation.identity));
        if (processExact) spawnedProcess = validation.identity;
        if (processExact && !engineAttestation) {
          engineAttestation = {
            revision: PS5UPLOAD_RUNTIME.revision,
            sha256: spawnedProcess.sha256,
            evidence: 'chimera-owned-process-artifact',
            diagnosticIdentity: diagnosticProfile?.identity || null,
          };
        } else if (!processExact) engineAttestation = null;
        const exact = Boolean(processExact && engineAttestation);
        return {
          profile: validation.profile || await engineProbe(),
          exact,
          processOwned: exact,
          ownership: exact ? 'spawned' : null,
          pid: exact ? spawnedProcess.pid : (child.pid || null),
        };
      }
      const profile = await engineProbe();
      return { profile, exact: Boolean(engineAttestation && profile.available), processOwned: true, ownership: 'spawned', pid: child.pid || null };
    }
    if (adoptedProcess) {
      const validation = await validateAdoptedProcess();
      return {
        profile: validation.profile || (validation.exact ? validation.profile : await engineProbe()),
        exact: Boolean(engineAttestation && validation.exact),
        processOwned: validation.exact,
        ownership: validation.exact ? 'adopted' : null,
        pid: validation.exact ? adoptedProcess.pid : null,
      };
    }
    return { profile: await engineProbe(), exact: false, processOwned: false, ownership: null, pid: null };
  }
  function attestAdoptedProcess(observed) {
    adoptedProcess = observed;
    engineAttestation = {
      revision: PS5UPLOAD_RUNTIME.revision,
      sha256: observed.sha256,
      evidence: observed.evidence,
      diagnosticIdentity: diagnosticProfile?.identity || null,
    };
  }

  function engineProbeMatches(profile) {
    if (!profile || profile.version !== PS5UPLOAD_RUNTIME.version) return false;
    const identity = String(profile.diagnosticIdentity || profile.diagnostic_identity || '');
    if (!diagnosticProfile) return identity === '';
    return identity === diagnosticProfile.identity
      && String(profile.baseRevision || profile.base_revision || '').toLowerCase() === diagnosticProfile.baseRevision
      && String(profile.observationSchema || profile.observation_schema || '') === diagnosticProfile.observationSchema;
  }

  const host = () => {
    const value = typeof consoleHost === 'function' ? consoleHost() : consoleHost;
    if (!validHost(value)) throw failure('Configureer eerst een geldig PS5-hostadres.', 'PS5UPLOAD_CONSOLE_HOST');
    return String(value).trim();
  };
  async function engineProbe() {
    try {
      const response = await fetch(`${origin}/api/version`, { signal: AbortSignal.timeout(1_500) });
      const data = response.ok ? await response.json() : null;
      const observed = {
        version: String(data?.version || ''),
        diagnosticIdentity: String(data?.diagnostic_identity || ''),
        baseRevision: String(data?.base_revision || '').toLowerCase(),
        observationSchema: String(data?.observation_schema || ''),
      };
      const available = response.ok && engineProbeMatches(observed);
      return { available, ...observed, reason: available ? null : (response.ok ? 'runtime-profile-mismatch' : `http-${response.status}`) };
    } catch (_) { return { available: false, version: '', reason: 'unreachable' }; }
  }
  async function consoleRuntimeProbe(consoleAddress) {
    try {
      const response = await fetch(`${origin}/api/ps5/status?addr=${encodeURIComponent(`${consoleAddress}:${PS5UPLOAD_RUNTIME.managementPort}`)}`, { signal: AbortSignal.timeout(2_000) });
      const data = response.ok ? await response.json() : null;
      const instanceId = /^[0-9]{1,32}$/.test(String(data?.instance_id ?? '')) ? String(data.instance_id) : null;
      const startedAtUnix = Number.isSafeInteger(data?.started_at_unix) && data.started_at_unix > 0 ? data.started_at_unix : null;
      return { available: response.ok && Boolean(data), version: String(data?.version || ''), instanceId, startedAtUnix };
    } catch (_) { return { available: false, version: '', instanceId: null, startedAtUnix: null }; }
  }
  async function runtimeIdentity() {
    const consoleAddress = validHost(typeof consoleHost === 'function' ? consoleHost() : consoleHost)
      ? String(typeof consoleHost === 'function' ? consoleHost() : consoleHost).trim() : null;
    const [engineState, consoleRuntime, dpiActive] = await Promise.all([
      currentEngineState(),
      consoleAddress ? consoleRuntimeProbe(consoleAddress) : Promise.resolve({ available: false, version: '', instanceId: null, startedAtUnix: null }),
      consoleAddress ? tcpProbe({ host: consoleAddress, port: PS5UPLOAD_RUNTIME.dpiPort, timeoutMs: 1_000 }) : Promise.resolve(false),
    ]);
    const engine = engineState.profile;
    const engineStillOwned = Boolean(engineAttestation && engineState.exact);
    const payloadStillBound = Boolean(payloadAttestation && consoleRuntime.available
      && payloadAttestation.instanceId === consoleRuntime.instanceId
      && payloadAttestation.startedAtUnix === consoleRuntime.startedAtUnix);
    return classifyPs5UploadRuntimeIdentity({
      lane: diagnosticProfile ? 'diagnostic' : 'production',
      expected: {
        version: PS5UPLOAD_RUNTIME.version, revision: PS5UPLOAD_RUNTIME.revision,
        engineSha256: expectedEngineSha256, payloadSha256: expectedPayloadSha256, dpiSha256: expectedDpiSha256,
        diagnostic: diagnosticProfile ? {
          identity: diagnosticProfile.identity,
          baseRevision: diagnosticProfile.baseRevision,
          sourceSha256: diagnosticProfile.sourceSha256,
          diffSha256: diagnosticProfile.diffSha256,
        } : null,
      },
      observed: {
        engine: engineStillOwned ? { ...engineAttestation, version: engine.version } : { version: engine.version, diagnosticIdentity: engine.diagnosticIdentity || null },
        payload: payloadStillBound ? { ...payloadAttestation, version: consoleRuntime.version } : { version: consoleRuntime.version },
        dpi: dpiActive ? (dpiAttestation ? { active: true, ...dpiAttestation } : { active: true }) : { active: false },
      },
    });
  }
  async function status() {
    const engine = inspectArtifact(enginePath, expectedEngineSha256, { executable: true });
    const payload = inspectArtifact(payloadPath, expectedPayloadSha256);
    const dpi = inspectArtifact(dpiPath, expectedDpiSha256);
    const engineState = await currentEngineState();
    const probe = engineState.profile;
    return {
      product: 'ps5upload', version: PS5UPLOAD_RUNTIME.version, origin,
      lane: diagnosticProfile ? 'diagnostic' : 'production',
      diagnostic: diagnosticProfile,
      engine: {
        ...engine,
        ...probe,
        processOwned: engineState.processOwned,
        processOwnership: engineState.ownership,
        pid: engineState.pid,
        lastExit,
        stderrTail: stderrTail || null,
      },
      payload, dpi,
      console: validHost(typeof consoleHost === 'function' ? consoleHost() : consoleHost)
        ? { configured: true, host: String(typeof consoleHost === 'function' ? consoleHost() : consoleHost).trim() }
        : { configured: false, host: null, reason: 'host-missing' },
      ports: { engine: PS5UPLOAD_RUNTIME.enginePort, transfer: PS5UPLOAD_RUNTIME.transferPort, management: PS5UPLOAD_RUNTIME.managementPort, loader: PS5UPLOAD_RUNTIME.loaderPort, dpi: PS5UPLOAD_RUNTIME.dpiPort },
    };
  }
  async function waitUntilReady() {
    if (typeof waitForEngine === 'function') return waitForEngine();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const probe = await engineProbe();
      if (probe.available) return probe;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return engineProbe();
  }
  async function startEngine() {
    const consoleAddress = host();
    const artifact = inspectArtifact(enginePath, expectedEngineSha256, { executable: true });
    if (!artifact.verified) throw failure(`De vastgepinde PS5Upload-engine is niet bruikbaar (${artifact.reason}).`, 'PS5UPLOAD_ENGINE_ARTIFACT', artifact);
    const existing = await engineProbe();
    if (child) {
      const state = await currentEngineState();
      if (state.exact) return { ...state.profile, processOwned: true, alreadyRunning: true, adopted: false, pid: state.pid };
      throw failure('De PS5Upload-engine start nog of is onverwacht gestopt.', 'PS5UPLOAD_ENGINE_STARTING');
    }
    if (existing.available) {
      if (adoptedProcess) {
        const validation = await validateAdoptedProcess();
        if (validation.exact) return { ...validation.profile, processOwned: true, alreadyRunning: true, adopted: true, pid: adoptedProcess.pid };
      }
      const proven = await stableAdoptableEngine();
      if (!proven.exact) throw failure(
        'De actieve PS5Upload-engine is niet veilig aan dit Chimera-proces te binden.',
        'PS5UPLOAD_ENGINE_UNOWNED',
        proven.details || { reason: 'process-provenance-unproven' },
      );
      attestAdoptedProcess(proven.identity);
      return { ...proven.profile, processOwned: true, alreadyRunning: true, adopted: true, pid: proven.identity.pid };
    }
    if (existing.reason !== 'unreachable' || await enginePortProbe({ host: '127.0.0.1', port: PS5UPLOAD_RUNTIME.enginePort, timeoutMs: 250 })) {
      throw failure('Poort 19113 is bezet door een niet-passende of onleesbare runtime.', 'PS5UPLOAD_ENGINE_UNOWNED', existing);
    }
    stderrTail = '';
    let launchFile = path.resolve(enginePath);
    let launchArgs = [];
    if (processPlatform === 'linux') {
      const guard = processGuardVerifier();
      if (!guard?.verified) throw failure('De lokale PS5Upload-procesguard is niet veilig beschikbaar.', 'PS5UPLOAD_PROCESS_GUARD', guard);
      launchFile = guard.path || processGuardPath;
      launchArgs = ['--pdeathsig-exec', path.resolve(enginePath)];
    }
    const launched = spawn(launchFile, launchArgs, {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
      env: { ...process.env, PS5UPLOAD_ENGINE_PORT: String(PS5UPLOAD_RUNTIME.enginePort), PS5_ADDR: `${consoleAddress}:${PS5UPLOAD_RUNTIME.transferPort}` },
    });
    child = launched;
    spawnedProcess = null;
    adoptedProcess = null;
    engineAttestation = null;
    launched.stderr?.on('data', chunk => { stderrTail = `${stderrTail}${String(chunk)}`.slice(-2_000); });
    launched.once('exit', (code, signal) => { lastExit = { code, signal, at: Date.now() }; if (child === launched) { child = null; spawnedProcess = null; engineAttestation = null; } logger.warn('[PS5Upload] engine gestopt', lastExit); });
    launched.once('error', error => { stderrTail = error.message.slice(-2_000); if (child === launched) { child = null; spawnedProcess = null; engineAttestation = null; } });
    let ready;
    try { ready = await waitUntilReady(); }
    catch (error) {
      ready = { available: false, version: '', reason: 'engine-ready-probe-failed', error: error?.code || error?.name || 'unknown' };
    }
    if (processPlatform === 'linux' && child === launched) {
      const proven = await stableSpawnedProcessEvidence(Number(launched.pid));
      if (proven.exact) spawnedProcess = proven.identity;
    }
    if (!ready.available || !engineProbeMatches(ready)) {
      const cleanup = await stopEngine();
      throw failure('De vastgepinde PS5Upload-engine werd niet tijdig beschikbaar.', 'PS5UPLOAD_ENGINE_START_FAILED', { ...ready, cleanup });
    }
    if (processPlatform === 'linux') {
      const proven = await stableAdoptableEngine();
      if (!proven.exact || proven.identity.pid !== Number(launched.pid)) {
        const cleanup = await stopEngine();
        throw failure('De actieve PS5Upload-listener hoort niet aantoonbaar bij het gestarte proces.', 'PS5UPLOAD_ENGINE_START_FAILED', {
          ...ready,
          reason: 'spawned-listener-unproven',
          observedPid: proven.identity?.pid || null,
          launchedPid: Number(launched.pid) || null,
          cleanup,
        });
      }
      spawnedProcess = proven.identity;
    }
    engineAttestation = {
      revision: PS5UPLOAD_RUNTIME.revision,
      sha256: artifact.sha256,
      evidence: 'chimera-owned-process-artifact',
      diagnosticIdentity: diagnosticProfile?.identity || null,
    };
    logger.info('[PS5Upload] vastgepinde engine gestart', { version: ready.version, port: PS5UPLOAD_RUNTIME.enginePort });
    return { ...ready, processOwned: true, alreadyRunning: false };
  }
  async function endpointReleased() {
    const [probe, portOpen] = await Promise.all([
      engineProbe(),
      enginePortProbe({ host: '127.0.0.1', port: PS5UPLOAD_RUNTIME.enginePort, timeoutMs: 250 }),
    ]);
    return probe.reason === 'unreachable' && portOpen !== true;
  }
  async function stopEngine() {
    if (!child && !adoptedProcess) {
      const released = await endpointReleased();
      return released
        ? { stopped: true, endpointReleased: true, identityGone: true, alreadyStopped: true }
        : { stopped: false, endpointReleased: false, identityGone: false, reason: 'not-owned' };
    }
    if (!child && adoptedProcess) {
      const expectedProcess = adoptedProcess;
      const proven = await stableAdoptableEngine();
      if (!proven.exact || !sameLinuxListenerProcess(expectedProcess, proven.identity)) {
        clearAdoptedProcess();
        return { stopped: false, endpointReleased: false, identityGone: false, reason: 'adopted-process-identity-drift' };
      }
      let termination;
      try { termination = await terminateProven(expectedProcess); }
      catch (_) { termination = { terminated: false, identityGone: false, reason: 'pidfd-helper-failed' }; }
      if (termination?.terminated !== true || termination.identityGone !== true) {
        return {
          stopped: false,
          endpointReleased: false,
          identityGone: false,
          reason: termination?.reason || 'adopted-process-termination-unproven',
        };
      }
      clearAdoptedProcess();
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (await endpointReleased()) return {
          stopped: true, endpointReleased: true, identityGone: true, forced: termination.forced === true, adopted: true,
        };
        if (attempt < 19) await delay(100);
      }
      return { stopped: false, endpointReleased: false, identityGone: true, reason: 'engine-endpoint-still-active' };
    }
    const active = child;
    let identityGone = false;
    active.once('exit', () => { identityGone = true; });
    engineAttestation = null;
    try { active.stdin?.end(); } catch (_) {}
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (identityGone && await endpointReleased()) return { stopped: true, endpointReleased: true, identityGone: true, forced: false };
      if (attempt < 9) await delay(100);
    }
    let forced = false;
    if (!identityGone && processPlatform === 'linux') {
      if (!spawnedProcess || spawnedProcess.pid !== Number(active.pid)) {
        return { stopped: false, endpointReleased: false, identityGone: false, reason: 'spawned-process-identity-unproven' };
      }
      const proven = await stableSpawnedProcessEvidence(Number(active.pid));
      if (!proven.exact || !sameLinuxProcessIdentity(spawnedProcess, proven.identity)) {
        return { stopped: false, endpointReleased: false, identityGone: false, reason: 'spawned-process-identity-drift' };
      }
      let termination;
      try { termination = await terminateProven(spawnedProcess); }
      catch (_) { termination = { terminated: false, identityGone: false, reason: 'pidfd-helper-failed' }; }
      if (termination?.terminated !== true || termination.identityGone !== true) {
        return {
          stopped: false,
          endpointReleased: false,
          identityGone: false,
          reason: termination?.reason || 'spawned-process-termination-unproven',
        };
      }
      identityGone = true;
      forced = termination.forced === true;
    } else if (!identityGone) {
      try { active.kill('SIGTERM'); forced = true; } catch (_) {}
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (identityGone && await endpointReleased()) {
        if (child === active) { child = null; spawnedProcess = null; }
        return { stopped: true, endpointReleased: true, identityGone: true, forced };
      }
      if (attempt < 9) await delay(100);
    }
    if (identityGone && child === active) { child = null; spawnedProcess = null; }
    return { stopped: false, endpointReleased: false, identityGone, reason: identityGone ? 'engine-endpoint-still-active' : 'engine-process-still-active' };
  }
  async function preflight() {
    const snapshot = await status();
    const consoleAddress = snapshot.console.host;
    const loaderReachable = consoleAddress ? await tcpProbe({ host: consoleAddress, port: PS5UPLOAD_RUNTIME.loaderPort, timeoutMs: 1_500 }) : false;
    const loader = { host: consoleAddress, port: PS5UPLOAD_RUNTIME.loaderPort, reachable: loaderReachable, reason: loaderReachable ? null : (consoleAddress ? 'unreachable' : 'host-missing') };
    return { ...snapshot, loader, ready: snapshot.engine.verified && snapshot.engine.available && snapshot.payload.verified && snapshot.console.configured && loader.reachable };
  }
  async function managementReady(consoleAddress) {
    try {
      const url = `${origin}/api/profile/info?addr=${encodeURIComponent(`${consoleAddress}:${PS5UPLOAD_RUNTIME.managementPort}`)}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) return false;
      const data = await response.json();
      return data?.ok === true && Array.isArray(data.users);
    } catch (_) { return false; }
  }
  async function startPayload() {
    await startEngine();
    const readiness = await preflight();
    if (!readiness.ready || readiness.engine.processOwned !== true) throw failure('PS5Upload-payloadstart geblokkeerd: engine, ELF, PS5-host of ELF-loader is niet gereed.', 'PS5UPLOAD_PREFLIGHT_BLOCKED', { engine: readiness.engine.reason, processOwned: readiness.engine.processOwned, payload: readiness.payload.reason, console: readiness.console.reason, loader: readiness.loader.reason });
    const before = await consoleRuntimeProbe(readiness.console.host);
    const bytes = fs.readFileSync(path.resolve(payloadPath));
    const sent = await tcpSend({ host: readiness.console.host, port: PS5UPLOAD_RUNTIME.loaderPort, bytes, timeoutMs: 10_000 });
    let ready = false;
    let transitioned = false;
    let after = { available: false, version: '', instanceId: null, startedAtUnix: null };
    for (let attempt = 0; attempt < 12 && !transitioned; attempt += 1) {
      const managementAvailable = await managementReady(readiness.console.host);
      const candidate = managementAvailable
        ? await consoleRuntimeProbe(readiness.console.host)
        : { available: false, version: '', instanceId: null, startedAtUnix: null };
      const candidateTransitioned = candidate.available === true && candidate.version === PS5UPLOAD_RUNTIME.version
        && candidate.instanceId && candidate.startedAtUnix
        && (before.available !== true || before.instanceId !== candidate.instanceId || before.startedAtUnix !== candidate.startedAtUnix);
      after = candidate;
      if (managementAvailable && candidateTransitioned) {
        ready = true;
        transitioned = true;
        break;
      }
      if (attempt < 11) await delay(500);
    }
    payloadAttestation = transitioned ? {
      revision: PS5UPLOAD_RUNTIME.revision,
      sha256: readiness.payload.sha256,
      evidence: 'loader-input-hash-and-instance-transition',
      diagnosticIdentity: diagnosticProfile?.identity || null,
      instanceId: after.instanceId,
      startedAtUnix: after.startedAtUnix,
    } : null;
    return { sent: sent.ok === true, bytes: Number(sent.bytes || bytes.length), managementReady: ready, managementPort: PS5UPLOAD_RUNTIME.managementPort };
  }

  async function ensureDpi() {
    const consoleAddress = host();
    const artifact = inspectArtifact(dpiPath, expectedDpiSha256);
    if (!artifact.verified) throw failure(`De vastgepinde PS5Upload-DPI-payload is niet bruikbaar (${artifact.reason}).`, 'PS5UPLOAD_DPI_ARTIFACT', artifact);
    if (await tcpProbe({ host: consoleAddress, port: PS5UPLOAD_RUNTIME.dpiPort, timeoutMs: 1_000 })) {
      return { ready: true, alreadyRunning: true, sent: false, port: PS5UPLOAD_RUNTIME.dpiPort, sha256: artifact.sha256 };
    }
    const loaderReachable = await tcpProbe({ host: consoleAddress, port: PS5UPLOAD_RUNTIME.loaderPort, timeoutMs: 1_500 });
    if (!loaderReachable) throw failure('De PS5 ELF-loader is niet bereikbaar voor de DPI-fallback.', 'PS5UPLOAD_DPI_LOADER');
    const bytes = fs.readFileSync(path.resolve(dpiPath));
    const sent = await tcpSend({ host: consoleAddress, port: PS5UPLOAD_RUNTIME.loaderPort, bytes, timeoutMs: 10_000 });
    let ready = false;
    for (let attempt = 0; attempt < 30 && !ready; attempt += 1) {
      ready = await tcpProbe({ host: consoleAddress, port: PS5UPLOAD_RUNTIME.dpiPort, timeoutMs: 500 });
      if (!ready) await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!ready) throw failure('De vastgepinde DPI-daemon werd niet tijdig bereikbaar op poort 9040.', 'PS5UPLOAD_DPI_START_FAILED', { sent: sent.ok === true, bytes: Number(sent.bytes || bytes.length), port: PS5UPLOAD_RUNTIME.dpiPort });
    dpiAttestation = { version: PS5UPLOAD_RUNTIME.version, revision: PS5UPLOAD_RUNTIME.revision, sha256: artifact.sha256, evidence: 'loader-input-hash-and-port-transition' };
    return { ready: true, alreadyRunning: false, sent: sent.ok === true, bytes: Number(sent.bytes || bytes.length), port: PS5UPLOAD_RUNTIME.dpiPort, sha256: artifact.sha256 };
  }

  return Object.freeze({ status, runtimeIdentity, startEngine, stopEngine, preflight, startPayload, ensureDpi });
}

module.exports = { PS5UPLOAD_RUNTIME, createPs5UploadRuntimeService };
