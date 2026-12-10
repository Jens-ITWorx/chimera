'use strict';
const { L } = require('../core/localized-message');

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const nodeFetch = require('node-fetch');
const { hashFile } = require('../hashing');
const { digestOnce } = require('./file-digest-memory');
const { validatePs5FihFile } = require('./ps5-fih-validator');
const { assessPackageFirmware } = require('./ps5-package-firmware');
const { IDENTITY: P15_SHELLUI_DIAGNOSTIC_IDENTITY, BASE_REVISION: P15_SHELLUI_DIAGNOSTIC_BASE_REVISION, SCHEMA: P15_SHELLUI_DIAGNOSTIC_SCHEMA, normalizeShellUiLaunchObservation } = require('./ps5-shellui-launch-observation');
const { IDENTITY: P15_SHELLUI_TRANSITION_DIAGNOSTIC_IDENTITY, BASE_REVISION: P15_SHELLUI_TRANSITION_DIAGNOSTIC_BASE_REVISION, SCHEMA: P15_SHELLUI_TRANSITION_DIAGNOSTIC_SCHEMA, normalizeShellUiTransitionObservation } = require('./ps5-shellui-transition-observation');
const { classifyPs5FpkgSyslogEvidence } = require('./ps5-fpkg-content-auth-trace');
const { classifyPs5UploadRuntimeIdentity, assertMutationRuntimeIdentity } = require('./ps5upload-runtime-identity');

const PINNED_PS5_PACKAGE_INSTALLER = Object.freeze({
  product: 'ps5upload-engine',
  version: '5.4.19',
  revision: 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41',
  protocol: 'ps5upload-pkg-http-v2',
  artifacts: Object.freeze({
    payloadSha256: '7e2546683b204edf6e0a57141f4ed1f709381a2aa9331f997eeece3d4186b22e',
    engineLinuxX64Sha256: 'd4055f43a57b36d1d2dec3e70ec03f73c9c47bc311d2b2f87145509ed53c8ba5',
    engineLinuxArm64Sha256: 'ba5c04dea979168f0d0c341569fcd9adbe46d857e9c2f0fe6ad3a8c80343e325',
    dpiSha256: '643947b41516eea2c6b74fc24d40e465f918c9601a10fe09bb1c1b38ecc47419',
  }),
  packageExtension: '.pkg',
  container: 'FIH',
});
const P15_SHELLUI_DIAGNOSTIC = Object.freeze({
  identity: P15_SHELLUI_DIAGNOSTIC_IDENTITY,
  baseRevision: P15_SHELLUI_DIAGNOSTIC_BASE_REVISION,
  observationSchema: P15_SHELLUI_DIAGNOSTIC_SCHEMA,
});
const P15_SHELLUI_TRANSITION_DIAGNOSTIC = Object.freeze({
  identity: P15_SHELLUI_TRANSITION_DIAGNOSTIC_IDENTITY,
  baseRevision: P15_SHELLUI_TRANSITION_DIAGNOSTIC_BASE_REVISION,
  observationSchema: P15_SHELLUI_TRANSITION_DIAGNOSTIC_SCHEMA,
});
const DIAGNOSTIC_PROFILES = new Map([
  [P15_SHELLUI_DIAGNOSTIC.identity, Object.freeze({ descriptor: P15_SHELLUI_DIAGNOSTIC, normalize: normalizeShellUiLaunchObservation })],
  [P15_SHELLUI_TRANSITION_DIAGNOSTIC.identity, Object.freeze({ descriptor: P15_SHELLUI_TRANSITION_DIAGNOSTIC, normalize: normalizeShellUiTransitionObservation })],
]);
const ALLOWED_ROUTES = new Set([
  '/api/version',
  '/api/ps5/status',
  '/api/ps5/readiness',
  '/api/pkg/install/start',
  '/api/pkg/install/status',
  '/api/pkg/install/cancel',
  '/api/pkg/dpi-install',
  '/api/ps5/app/launch',
  '/api/ps5/process/list',
  '/api/ps5/syslog/tail',
]);
const FIH_MAGIC = Buffer.from([0x7f, 0x46, 0x49, 0x48]);
const MAX_SYSLOG_BYTES = 256 * 1024;
const MAX_WATERMARK_BYTES = 8 * 1024;
const MAX_CURRENT_WINDOW_BYTES = 12 * 1024;
const MAX_DIAGNOSTIC_RESPONSE_BYTES = 64 * 1024;

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function normalizeOrigin(value) {
  let parsed;
  try { parsed = new URL(String(value || 'http://127.0.0.1:19113')); }
  catch (_) { throw failure('PS5Upload-engine-origin is ongeldig.', 'PS5_PKG_ENGINE_ORIGIN'); }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(host) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw failure('De unauthenticated PS5Upload-engine moet uitsluitend via loopback bereikbaar zijn.', 'PS5_PKG_ENGINE_ORIGIN');
  return parsed.origin;
}
function normalizeHost(value) {
  const host = String(value || '').trim();
  if (!host || host.length > 253 || !/^[A-Za-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) throw failure('Configureer een geldig PS5-hostadres.', 'PS5_PKG_CONSOLE_HOST');
  return host;
}
// The import already read the whole package; an unchanged file reuses that digest instead of a second full read.
function sha256File(filePath, onProgress) { return digestOnce(filePath, candidate => hashFile(candidate, onProgress)); }
function containsPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function componentPackageType(component) {
  if (component?.type === 'base') return 'PS5GD';
  if (component?.type === 'dlc') return 'PS5AC';
  throw failure('Alleen PS5 base- en data-DLC-packages kunnen momenteel veilig worden geïnstalleerd.', 'PS5_PKG_COMPONENT_TYPE', { type: component?.type || null });
}
function safeSessionId(value) {
  const sessionId = String(value || '').trim();
  if (!/^[A-Za-z0-9-]{1,100}$/.test(sessionId)) throw failure('Ongeldige PS5Upload-installatiesessie.', 'PS5_PKG_SESSION');
  return sessionId;
}
function safeTitleId(value) {
  const titleId = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]{4}\d{5}$/.test(titleId)) throw failure('Ongeldige PS5 title-ID.', 'PS5_FPKG_IDENTITY_INVALID');
  return titleId;
}
function safeOperationId(value) {
  const operationId = String(value || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) throw failure('Ongeldige PS5 launch-operation-ID.', 'PS5_FPKG_DIAGNOSTIC_CORRELATION');
  return operationId;
}
function rejectUnexpectedInput(input, allowed) {
  const unexpected = Object.keys(input || {}).filter(key => !allowed.includes(key));
  if (unexpected.length) throw failure('Caller-selected PS5 providerbestemming is niet toegestaan.', 'PS5_FPKG_PROVIDER_INPUT', { unexpected });
}
function bounded(value, maxBytes = 16 * 1024) {
  const serialized = JSON.stringify(value ?? null);
  return Buffer.byteLength(serialized) <= maxBytes
    ? JSON.parse(serialized)
    : { truncated: true, sha256: crypto.createHash('sha256').update(serialized).digest('hex'), preview: serialized.slice(0, maxBytes) };
}
function sanitizeSyslog(value, maxBytes = MAX_SYSLOG_BYTES) {
  let text = String(value || '').replace(/\0/g, '').replace(/\r\n/g, '\n');
  text = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:authorization|password|passwd|token|secret|credential|api[_-]?key)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/\b(["']?(?:authorization|password|passwd|token|secret|credential|api[_-]?key|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^\s\/:@]+:[^\s\/@]+@/gi, '$1[REDACTED]@');
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes ? text : bytes.subarray(bytes.length - maxBytes).toString('utf8').replace(/^\uFFFD/, '');
}
function tailBytes(value, maxBytes) {
  const bytes = Buffer.from(value);
  return bytes.length <= maxBytes ? value : bytes.subarray(bytes.length - maxBytes).toString('utf8').replace(/^\uFFFD/, '');
}
function createLogWatermark(value) {
  const text = sanitizeSyslog(value);
  return { schema: 'chimera.ps5-syslog-watermark.v1', sha256: crypto.createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text), tail: tailBytes(text, MAX_WATERMARK_BYTES) };
}
function deriveCurrentSyslog(value, watermark) {
  const text = sanitizeSyslog(value);
  if (!watermark || watermark.schema !== 'chimera.ps5-syslog-watermark.v1' || !/^[a-f0-9]{64}$/.test(String(watermark.sha256 || '')) || typeof watermark.tail !== 'string') {
    return { continuity: 'missing-watermark', currentWindow: '', currentSha256: crypto.createHash('sha256').update(text).digest('hex') };
  }
  const currentSha256 = crypto.createHash('sha256').update(text).digest('hex');
  if (currentSha256 === watermark.sha256 && Buffer.byteLength(text) === Number(watermark.bytes)) return { continuity: 'unchanged', currentWindow: '', currentSha256 };
  if (watermark.tail === '') return { continuity: 'exact-watermark', currentWindow: tailBytes(text, MAX_CURRENT_WINDOW_BYTES), currentSha256 };
  const exactIndex = text.lastIndexOf(watermark.tail);
  if (exactIndex >= 0) return { continuity: 'exact-watermark', currentWindow: tailBytes(text.slice(exactIndex + watermark.tail.length), MAX_CURRENT_WINDOW_BYTES), currentSha256 };
  const baselineLines = watermark.tail.split('\n');
  const currentLines = text.split('\n');
  const maxOverlap = Math.min(128, baselineLines.length, currentLines.length);
  for (let count = maxOverlap; count >= 2; count -= 1) {
    if (baselineLines.slice(-count).join('\n') === currentLines.slice(0, count).join('\n')) {
      return { continuity: 'line-overlap', currentWindow: tailBytes(currentLines.slice(count).join('\n'), MAX_CURRENT_WINDOW_BYTES), currentSha256 };
    }
  }
  return { continuity: 'lost', currentWindow: '', currentSha256 };
}
function classifyCurrentSyslog(currentWindow, titleId) {
  const normalized = classifyPs5FpkgSyslogEvidence(currentWindow, safeTitleId(titleId));
  if (normalized.firstContentAuthFailure) return {
    failureBoundary: normalized.firstContentAuthFailure.stage,
    failureCode: normalized.firstContentAuthFailure.code,
    normalizedEvents: normalized.events,
  };
  const shellUiFailure = normalized.events.find(item => item.category === 'launch_flow_error');
  return {
    failureBoundary: shellUiFailure ? 'ShellUI launch flow' : null,
    failureCode: shellUiFailure ? 'PS5_FPKG_SHELLUI_LAUNCH_FLOW_FAILED' : null,
    normalizedEvents: normalized.events,
  };
}

function runtimeProcessMarkers(value) {
  const processes = Array.isArray(value?.processes) ? value.processes : [];
  const normalized = processes.map(process => `${String(process?.name || '')} ${String(process?.comm || '')}`.toLowerCase());
  const kstuff = processes.filter((process, index) => /(^|\s|\/)kstuff(?:\.elf)?(?:\s|$)/.test(normalized[index]));
  return {
    complete: Array.isArray(value?.processes) && value.truncated !== true,
    count: processes.length,
    kstuffActive: kstuff.length === 1 && Number.isSafeInteger(kstuff[0].pid) && kstuff[0].pid > 0,
    kstuffCount: kstuff.length,
    etaHenActive: normalized.some(name => name.includes('etahen')),
  };
}

function foregroundGameProcesses(value) {
  const processes = Array.isArray(value?.processes) ? value.processes : [];
  return processes
    .filter(process => String(process?.kind || '').toLowerCase() === 'app' && /^[A-Z0-9]{9}$/.test(String(process?.title_id || '').toUpperCase()))
    .slice(0, 32)
    .map(process => ({
      pid: Number.isSafeInteger(Number(process?.pid)) && Number(process.pid) > 0 ? Number(process.pid) : null,
      titleId: String(process.title_id).toUpperCase(),
      name: String(process?.name || process?.comm || '').slice(0, 128),
    }));
}

function boundedProcessInventory(value) {
  const processes = Array.isArray(value?.processes) ? value.processes : [];
  return processes.slice(0, 512).map(process => ({
    pid: Number.isSafeInteger(Number(process?.pid)) && Number(process.pid) > 0 ? Number(process.pid) : null,
    name: String(process?.name || '').slice(0, 128),
    comm: String(process?.comm || '').slice(0, 128),
    kind: String(process?.kind || '').slice(0, 32),
    titleId: /^[A-Z0-9]{9}$/.test(String(process?.title_id || '').toUpperCase()) ? String(process.title_id).toUpperCase() : null,
  })).filter(process => process.pid !== null);
}

function createPs5UploadPackageInstallerProvider({ engineOrigin, consoleHost, packageRoot, allowedPackageRoots = () => [], firmwareProvider = () => null, installStrategy = 'ps5upload-appinst-v1', getRegistrationEvidence = null, getEtaHenConfig = null, getRuntimeIdentity = null, dpiV2Installer = null, ensureDpi = null, restorePayload = null, launchDiagnostic = null, fetch = nodeFetch, timeoutMs = 15_000 } = {}) {
  if (!['ps5upload-appinst-v1', 'etahen-dpi-v2-url'].includes(installStrategy)) throw failure(L('Unknown package installer strategy.', 'Onbekende package-installatieroute.'), 'PS5_PKG_PROVIDER_INPUT');
  const origin = normalizeOrigin(engineOrigin);
  const host = normalizeHost(consoleHost);
  const rootInput = String(packageRoot || '').trim();
  if (!rootInput || !path.isAbsolute(rootInput)) throw failure('Een absolute PS5-packagekluis is vereist.', 'PS5_PKG_ROOT');
  fs.mkdirSync(rootInput, { recursive: true });
  const root = fs.realpathSync(rootInput);
  const diagnosticIdentity = launchDiagnostic == null ? null : String(launchDiagnostic.identity || '');
  const diagnosticProfile = launchDiagnostic == null ? null : DIAGNOSTIC_PROFILES.get(diagnosticIdentity);
  if (launchDiagnostic != null && (
    !diagnosticProfile
    || launchDiagnostic.baseRevision !== diagnosticProfile.descriptor.baseRevision
    || launchDiagnostic.observationSchema !== diagnosticProfile.descriptor.observationSchema
  )) throw failure('Onbekende PS5Upload launch-diagnostic derivative.', 'PS5_FPKG_DIAGNOSTIC_IDENTITY');

  async function request(route, { method = 'GET', body, timeout = timeoutMs } = {}) {
    const url = new URL(route, `${origin}/`);
    if (url.origin !== origin || !ALLOWED_ROUTES.has(url.pathname)) throw failure('Niet-toegestane PS5Upload-packageroute.', 'PS5_PKG_PROVIDER_ROUTE');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: controller.signal });
      if (!response.ok) {
        let upstream = null;
        try {
          upstream = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
        } catch (_) {}
        throw failure(`PS5Upload-packageroute gaf HTTP ${response.status}${upstream ? `: ${String(upstream).slice(0, 500)}` : '.'}`, 'PS5_PKG_PROVIDER_HTTP', { route: url.pathname, status: response.status, upstream: upstream ? String(upstream).slice(0, 2_000) : null });
      }
      const result = await response.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw failure('PS5Upload-packageroute retourneerde geen JSON-object.', 'PS5_PKG_PROVIDER_RESPONSE');
      return result;
    } catch (error) {
      if (error.code) throw error;
      throw failure(`PS5Upload-packageprovider is niet bereikbaar: ${error.message}`, 'PS5_PKG_PROVIDER_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }

  async function readBoundedDiagnosticBody(response) {
    const declaredLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_DIAGNOSTIC_RESPONSE_BYTES) {
      throw failure('De diagnostische launchresponse overschrijdt de vaste limiet.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID');
    }
    if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_DIAGNOSTIC_RESPONSE_BYTES) throw failure('De diagnostische launchresponse overschrijdt de vaste limiet.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID');
        chunks.push(bytes);
      }
      return Buffer.concat(chunks).toString('utf8');
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_DIAGNOSTIC_RESPONSE_BYTES) throw failure('De diagnostische launchresponse overschrijdt de vaste limiet.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID');
    return text;
  }

  async function requestDiagnosticLaunch(body) {
    const url = new URL('/api/ps5/app/launch', `${origin}/`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal,
      });
      if (![200, 502].includes(Number(response.status))) {
        throw failure('De diagnostische launchroute retourneerde een niet-toegestane HTTP-status.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID', { status: Number(response.status) || null });
      }
      const raw = await readBoundedDiagnosticBody(response);
      let result;
      try { result = JSON.parse(raw); }
      catch (_) { throw failure('De diagnostische launchroute retourneerde geen geldig JSON-object.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID'); }
      if (!result || typeof result !== 'object' || Array.isArray(result) || !result.launch_observation) {
        throw failure('De diagnostische launchroute retourneerde geen launch-observation.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID');
      }
      return { httpOk: Number(response.status) === 200, httpStatus: Number(response.status), result };
    } catch (error) {
      if (error.code) throw error;
      throw failure('De diagnostische launchprovider is niet eenduidig bereikbaar.', 'PS5_PKG_PROVIDER_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }

  async function probe() {
    try {
      const actual = await request('/api/version');
      const actualVersion = String(actual.version || '');
      const pinnedVersion = actualVersion === PINNED_PS5_PACKAGE_INSTALLER.version;
      const actualDiagnostic = actual.diagnostic_identity == null ? null : {
        identity: String(actual.diagnostic_identity || ''),
        baseRevision: String(actual.base_revision || ''),
        observationSchema: String(actual.observation_schema || ''),
      };
      const diagnosticMatched = Boolean(launchDiagnostic)
        && pinnedVersion
        && actualDiagnostic?.identity === diagnosticProfile.descriptor.identity
        && actualDiagnostic?.baseRevision === diagnosticProfile.descriptor.baseRevision
        && actualDiagnostic?.observationSchema === diagnosticProfile.descriptor.observationSchema;
      const pinned = launchDiagnostic ? diagnosticMatched : pinnedVersion && actualDiagnostic == null;
      const reason = pinned
        ? null
        : (!launchDiagnostic && actualDiagnostic ? 'diagnostic-runtime-not-production' : (launchDiagnostic ? 'diagnostic-identity-mismatch' : 'version-mismatch'));
      return {
        ...PINNED_PS5_PACKAGE_INSTALLER, available: pinned, actualVersion, loopbackOnly: true,
        reason,
        diagnostic: launchDiagnostic ? { ...diagnosticProfile.descriptor, verified: diagnosticMatched } : null,
        launchAcknowledgementSemantics: 'accepted-or-soft-dispatched',
        upstreamInternalLaunchRetryPossible: true,
        capabilities: { hostPkgInstall: pinned, progress: pinned, cancellation: pinned, postInstallEvidence: pinned, titleLaunch: pinned, processObservation: pinned },
      };
    } catch (error) {
      return { ...PINNED_PS5_PACKAGE_INSTALLER, available: false, actualVersion: '', loopbackOnly: true, reason: error.code || 'unavailable', diagnostic: launchDiagnostic ? { ...diagnosticProfile.descriptor, verified: false } : null, capabilities: { hostPkgInstall: false, progress: false, cancellation: false, postInstallEvidence: false, titleLaunch: false, processObservation: false } };
    }
  }

  async function inspectEtaHenRuntime() {
    if (typeof getEtaHenConfig !== 'function') return { required: false, verified: false, ready: true, ps5Debug: null, dpi: null, dpiV2: null, reason: 'config-provider-not-bound' };
    try {
      const snapshot = await getEtaHenConfig();
      const values = snapshot?.values && typeof snapshot.values === 'object' ? snapshot.values : {};
      const ps5Debug = String(values.PS5Debug || '0') === '1';
      return {
        required: false, verified: true, ready: true,
        ps5Debug, dpi: String(values.DPI || '0') === '1', dpiV2: String(values.DPI_v2 || '0') === '1',
        reason: ps5Debug ? null : 'ps5debug-disabled-diagnostic-only',
      };
    } catch (error) {
      return { required: false, verified: false, ready: true, ps5Debug: null, dpi: null, dpiV2: null, reason: 'etahen-config-unavailable', detail: String(error?.message || error).slice(0, 500) };
    }
  }

  function selectedRuntimeConfig() {
    return installStrategy === 'etahen-dpi-v2-url' ? inspectEtaHenRuntime()
      : { required: false, verified: false, ready: true, ps5Debug: null, dpi: false, dpiV2: false, reason: 'standalone-provider' };
  }

  async function inspectConsoleReadiness() {
    try {
      const statusResult = await request(`/api/ps5/status?addr=${encodeURIComponent(`${host}:9114`)}`);
      const readiness = await request(`/api/ps5/readiness?addr=${encodeURIComponent(`${host}:9114`)}`);
      const processResult = await request(`/api/ps5/process/list?addr=${encodeURIComponent(`${host}:9114`)}`);
      const ucredElevated = statusResult.ucred_elevated === true;
      const markers = runtimeProcessMarkers(processResult);
      const capabilities = {
        debugPackageRuntime: ucredElevated && markers.kstuffActive,
        // Legacy capability name: these are trial prerequisites, not proof of PPR activation.
        fpkgEnableActive: ucredElevated && markers.complete && markers.kstuffActive,
        kernelPatchReady: ucredElevated && markers.kstuffActive,
        packageInstallerReady: readiness.ready === true && ucredElevated,
      };
      const ready = readiness.ready === true && ucredElevated && markers.complete && markers.kstuffActive;
      const rawInstanceId = String(statusResult.instance_id ?? '').trim();
      const instanceId = /^[0-9]{1,32}$/.test(rawInstanceId) ? rawInstanceId : null;
      const startedAtUnix = Number.isSafeInteger(statusResult.started_at_unix) && statusResult.started_at_unix > 0
        ? statusResult.started_at_unix : null;
      const startupReason = Number.isSafeInteger(statusResult.startup_reason) && statusResult.startup_reason >= 0
        ? statusResult.startup_reason : null;
      return {
        reachable: true, ready, ucredElevated, capabilities, patchActivationVerified: false,
        runtimeVersion: String(statusResult.version || ''), kernel: String(statusResult.ps5_kernel || ''),
        instanceId, startedAtUnix, startupReason, processMarkers: markers,
        reason: ready ? null : (!ucredElevated ? 'ucred-not-elevated' : (String(readiness.detail || '') || 'console-busy')),
      };
    } catch (error) {
      return { reachable: false, ready: false, ucredElevated: false, capabilities: { debugPackageRuntime: false, fpkgEnableActive: false, kernelPatchReady: false, packageInstallerReady: false }, runtimeVersion: '', kernel: '', instanceId: null, startedAtUnix: null, startupReason: null, reason: error.code || 'management-unavailable', detail: String(error.message || '').slice(0, 500) };
    }
  }

  async function runtimeIdentity(engine, consoleState = null) {
    let supplied = {};
    if (typeof getRuntimeIdentity === 'function') {
      try {
        supplied = await getRuntimeIdentity({
          lane: launchDiagnostic ? 'diagnostic' : 'production',
          engineVersion: String(engine?.actualVersion || ''),
          payloadVersion: String(consoleState?.runtimeVersion || ''),
          diagnostic: engine?.diagnostic || null,
        });
      } catch (error) {
        supplied = { error: String(error?.message || error).slice(0, 500) };
      }
    }
    const source = supplied && typeof supplied === 'object' && !Array.isArray(supplied) ? supplied : {};
    const expected = launchDiagnostic ? { ...(source.expected || {}) } : {
      version: PINNED_PS5_PACKAGE_INSTALLER.version,
      revision: PINNED_PS5_PACKAGE_INSTALLER.revision,
      engineSha256: PINNED_PS5_PACKAGE_INSTALLER.artifacts.engineLinuxX64Sha256,
      payloadSha256: PINNED_PS5_PACKAGE_INSTALLER.artifacts.payloadSha256,
      dpiSha256: PINNED_PS5_PACKAGE_INSTALLER.artifacts.dpiSha256,
    };
    expected.version = PINNED_PS5_PACKAGE_INSTALLER.version;
    expected.revision = PINNED_PS5_PACKAGE_INSTALLER.revision;
    const observed = source.schema === 'chimera.ps5upload-runtime-identity.v1' ? {
      engine: {
        version: source.engine?.version, revision: source.engine?.revision,
        sha256: source.engine?.observedSha256, evidence: source.engine?.evidence,
        diagnosticIdentity: source.engine?.diagnosticIdentity,
      },
      payload: {
        version: source.payload?.version, revision: source.payload?.revision,
        sha256: source.payload?.observedSha256, evidence: source.payload?.evidence,
        diagnosticIdentity: source.payload?.diagnosticIdentity,
      },
      dpi: source.dpi?.active === true ? {
        active: true, version: source.dpi.version, revision: source.dpi.revision,
        sha256: source.dpi.observedSha256, evidence: source.dpi.evidence,
      } : { active: false },
    } : (source.observed && typeof source.observed === 'object' ? source.observed : {});
    return classifyPs5UploadRuntimeIdentity({
      lane: launchDiagnostic ? 'diagnostic' : 'production',
      expected,
      observed: {
        ...observed,
        engine: {
          ...(observed.engine || {}),
          version: String(engine?.actualVersion || ''),
          diagnosticIdentity: engine?.diagnostic?.verified === true ? engine.diagnostic.identity : (observed.engine?.diagnosticIdentity || null),
        },
        payload: { ...(observed.payload || {}), version: String(consoleState?.runtimeVersion || observed.payload?.version || '') },
      },
    });
  }

  function inspectFirmware(filePath) {
    // Read digest-checked CNT metadata, never a filename or catalogue override.
    const inspection = validatePs5FihFile(filePath);
    if (!inspection.structurallyValid || inspection.metadata?.status !== 'consistent') throw failure(L(
      'Package firmware metadata could not be verified. Check the package before installing.',
      'De firmwaremetadata van het pakket kon niet worden geverifieerd. Controleer het pakket vóór installatie.'), 'PS5_PKG_FIRMWARE_UNPROVEN');
    const firmware = assessPackageFirmware(inspection.metadata.firmware, firmwareProvider());
    if (firmware.status === 'requires-backport') throw failure(L(
      `This package requires PS5 firmware ${firmware.minimumFirmware}; the selected console is ${firmware.currentFirmware}. A verified backport for this exact version is required. Converting to .pkg does not apply a backport.`,
      `Dit pakket vereist PS5-firmware ${firmware.minimumFirmware}; de geselecteerde console heeft ${firmware.currentFirmware}. Een geverifieerde backport voor deze exacte versie is vereist. Omzetten naar .pkg past geen backport toe.`), 'PS5_PKG_FIRMWARE_TOO_NEW', firmware);
    if (['invalid', 'target-unknown'].includes(firmware.status)) throw failure(L(
      'Package firmware requirements cannot be compared with the selected console. Check the package metadata and console firmware first.',
      'De firmwarevereisten van het pakket kunnen niet met de geselecteerde console worden vergeleken. Controleer eerst de pakketmetadata en consolefirmware.'), 'PS5_PKG_FIRMWARE_UNPROVEN', firmware);
    return firmware;
  }

  async function inspectComponent(component, onProgress) {
    const packageType = componentPackageType(component);
    const requested = String(component?.metadata?.absolutePath || '');
    if (path.extname(requested).toLowerCase() !== '.pkg') throw failure('Alleen echte .pkg-bestanden worden door de PS5 FPKG-installer aanvaard.', 'PS5_PKG_EXTENSION');
    let filePath;
    try { filePath = fs.realpathSync(requested); }
    catch (_) { throw failure(L('The .pkg file for this game is no longer there. Make the .pkg again.', 'Het geregistreerde PS5 .pkg-bestand bestaat niet.'), 'PS5_PKG_ARTIFACT'); }
    const roots = [root, ...allowedPackageRoots().flatMap(candidate => {
      try { return path.isAbsolute(candidate) ? [fs.realpathSync(candidate)] : []; } catch (_) { return []; }
    })];
    if (!roots.some(candidate => containsPath(candidate, filePath))) throw failure('Het PS5 .pkg-bestand ligt buiten de beheerde packagekluis.', 'PS5_PKG_PATH');
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= FIH_MAGIC.length) throw failure('Het PS5 .pkg-artifact is geen geldig bestand.', 'PS5_PKG_ARTIFACT');
    const descriptor = fs.openSync(filePath, 'r'); const magic = Buffer.alloc(FIH_MAGIC.length);
    try { fs.readSync(descriptor, magic, 0, magic.length, 0); } finally { fs.closeSync(descriptor); }
    if (!magic.equals(FIH_MAGIC)) throw failure('Het .pkg-bestand is geen PS5 FIH/debug-package.', 'PS5_PKG_CONTAINER');
    if (stat.size !== Number(component.size)) throw failure('De grootte van het PS5 .pkg-bestand wijkt af van het geregistreerde manifest.', 'PS5_PKG_SIZE', { expected: Number(component.size), actual: stat.size });
    const expectedHash = String(component.sha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw failure('Het PS5 .pkg-manifest mist een geldige SHA-256.', 'PS5_PKG_MANIFEST_HASH');
    inspectFirmware(filePath);
    const actualHash = await sha256File(filePath, progress => onProgress?.({ phase: 'hash', bytesRead: progress.bytesRead, totalBytes: progress.total }));
    if (actualHash !== expectedHash) throw failure('De SHA-256 van het PS5 .pkg-bestand wijkt af van het geregistreerde manifest.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { expected: expectedHash, actual: actualHash });
    // Hashing can take minutes. Re-evaluate the current target before any dispatch.
    const firmware = inspectFirmware(filePath);
    const contentId = String(component.contentId || component.metadata?.contentId?.value || '').trim();
    const titleId = String(component.metadata?.titleId?.value || '').trim().toUpperCase();
    if (!/^[A-Z]{4}\d{5}$/.test(titleId) || !contentId || contentId.length > 64 || !contentId.includes(titleId)) throw failure('Het PS5 .pkg-manifest mist consistente title/content-identiteit.', 'PS5_PKG_IDENTITY');
    return { filePath, size: stat.size, sha256: actualHash, packageType, contentId, titleId, firmware, componentId: String(component.componentId || component.id || component.type) };
  }

  async function preflight({ components = [], onProgress } = {}) {
    onProgress?.({ phase: 'engine' });
    const engine = await probe();
    const artifacts = [];
    for (const [index, component] of components.entries()) {
      onProgress?.({ phase: 'hash', componentIndex: index + 1, componentCount: components.length, bytesRead: 0, totalBytes: Number(component.size) });
      artifacts.push(await inspectComponent(component, progress => onProgress?.({ ...progress, componentIndex: index + 1, componentCount: components.length })));
    }
    const runtime = await selectedRuntimeConfig();
    const directDpi = installStrategy === 'etahen-dpi-v2-url';
    let dpiV2 = { required: directDpi, available: false, reason: directDpi ? 'adapter-unavailable' : 'not-selected' };
    onProgress?.({ phase: 'service' });
    if (directDpi && dpiV2Installer && typeof dpiV2Installer.probe === 'function') dpiV2 = { required: true, ...(await dpiV2Installer.probe()) };
    if (directDpi) return {
      ready: runtime.dpiV2 === true && artifacts.length > 0 && dpiV2.available === true, engine, artifacts, runtime, dpiV2,
      console: { host, managementPort: 9114, reachable: null, ready: null, reason: 'not-required-for-etahen-dpi-v2' },
      installStrategy: 'etahen-dpi-v2-url', installed: false, postScanRequired: true,
    };
    let consoleState = { reachable: false, ready: false, reason: 'engine-unavailable' };
    if (engine.available) consoleState = await inspectConsoleReadiness();
    return { ready: engine.available && artifacts.length > 0 && consoleState.reachable && consoleState.ready, engine, artifacts, runtime, dpiV2, installStrategy, console: { host, managementPort: 9114, ...consoleState }, installed: false, postScanRequired: true };
  }

  async function preflightInstall(input = {}) {
    rejectUnexpectedInput(input, ['components', 'onProgress']);
    const legacy = await preflight(input);
    if (legacy.installStrategy === 'etahen-dpi-v2-url') {
      const capabilities = {
        artifactReady: Array.isArray(legacy.artifacts) && legacy.artifacts.length > 0,
        etaHenDpiV2Configured: legacy.runtime?.dpiV2 === true,
        etaHenDpiV2IdentityReady: legacy.dpiV2?.available === true,
      };
      const ready = legacy.ready === true && Object.values(capabilities).every(Boolean);
      return {
        ...legacy, ready, capabilities,
        runtimeIdentity: null,
        runtimeIdentityRequired: false,
        reason: ready ? null : 'etahen-dpi-v2-not-proven',
        errorCode: ready ? null : 'PS5_FPKG_DPI_V2_NOT_READY',
      };
    }
    const capabilities = legacy.console?.capabilities || {
      debugPackageRuntime: false,
      fpkgEnableActive: false,
      kernelPatchReady: false,
      packageInstallerReady: false,
    };
    input.onProgress?.({ phase: 'identity' });
    const identity = await runtimeIdentity(legacy.engine, legacy.console);
    capabilities.runtimeIdentityReady = identity.mutationAllowed === true;
    const ready = legacy.ready === true && Object.values(capabilities).every(Boolean);
    return { ...legacy, ready, runtimeIdentity: identity, runtimeIdentityRequired: true, capabilities, reason: ready ? null : 'fpkg-install-runtime-not-proven', errorCode: ready ? null : 'PS5_FPKG_INSTALL_RUNTIME_NOT_READY' };
  }

  async function runEtaHenDpiV2(artifact) {
    if (!dpiV2Installer || typeof dpiV2Installer.probe !== 'function' || typeof dpiV2Installer.install !== 'function') throw failure('etaHEN DPI v2 is ingeschakeld, maar de gecontroleerde streamingadapter ontbreekt.', 'ETAHEN_DPI_V2_ADAPTER');
    const identity = await dpiV2Installer.probe();
    if (identity.available !== true) throw failure('etaHEN DPI v2 kon niet als de verwachte service worden geverifieerd.', 'ETAHEN_DPI_V2_IDENTITY', identity);
    inspectFirmware(artifact.filePath);
    const result = await dpiV2Installer.install({ filePath: artifact.filePath, size: artifact.size, sha256: artifact.sha256,
      beforeSubmit: () => inspectFirmware(artifact.filePath) });
    if (result?.accepted !== true) throw failure('etaHEN DPI v2 bevestigde de installatiestart niet.', 'ETAHEN_DPI_V2_RESPONSE', result || null);
    return {
      sessionId: `dpi-v2-${crypto.randomUUID()}`, componentId: artifact.componentId, titleId: artifact.titleId,
      packageType: artifact.packageType, status: 'accepted_unverified', errCode: 0, errMessage: '',
      route: 'etahen-dpi-v2-url', acceptedUnverified: true, providerVerified: false,
      providerEvidence: { responseStatus: Number(result.responseStatus || 0), response: String(result.response || '').slice(0, 2_000), responseSha256: String(result.responseSha256 || '') },
      installed: false, postScanRequired: true,
    };
  }

  async function runDpiFallback(artifact, expectedStagedPath, primaryEvidence = null) {
    inspectFirmware(artifact.filePath);
    if (typeof ensureDpi !== 'function' || typeof restorePayload !== 'function') throw failure('De gecontroleerde DPI-fallback is niet aan de payloadlevenscyclus gekoppeld.', 'PS5_PKG_DPI_UNAVAILABLE', { primary: primaryEvidence });
    let dpiResult; let dpiError = null; let restoreResult = null; let restoreError = null;
    try {
      await ensureDpi();
      inspectFirmware(artifact.filePath);
      dpiResult = await request('/api/pkg/dpi-install', { method: 'POST', timeout: 900_000, body: { ps5_addr: `${host}:9114`, local_ps5_path: expectedStagedPath } });
    } catch (error) { dpiError = error; }
    try { restoreResult = await restorePayload(); } catch (error) { restoreError = error; }
    if (restoreError) throw failure('De DPI-installatietrap eindigde, maar de PS5Upload-hoofdpayload kon niet veilig worden hersteld.', 'PS5_PKG_DPI_RESTORE', { primary: primaryEvidence, dpi: dpiError?.details || dpiResult || null, restore: String(restoreError.message || restoreError).slice(0, 500) });
    if (dpiError) throw failure(`De standalone DPI-installatietrap mislukte: ${dpiError.message}`, 'PS5_PKG_DPI_UNAVAILABLE', { primary: primaryEvidence, dpi: dpiError.details || null, restore: restoreResult });
    const dpiCode = Number(dpiResult?.rc || 0) >>> 0;
    if (dpiResult?.ok !== true || dpiCode !== 0) return {
      sessionId: `dpi-${crypto.randomUUID()}`, componentId: artifact.componentId, titleId: artifact.titleId,
      packageType: artifact.packageType, status: 'rejected', errCode: dpiCode || 0xFFFFFFFF,
      errMessage: String(dpiResult?.err_message || `Standalone DPI rejected the package (0x${dpiCode.toString(16).toUpperCase().padStart(8, '0')}).`),
      route: 'dpi-staged', terminalReason: dpiResult?.init_failed === true ? 'dpi-init-failed' : 'sony-appinst-rejected',
      appInstError: dpiCode, installed: false, postScanRequired: true,
    };
    return {
      sessionId: `dpi-${crypto.randomUUID()}`, componentId: artifact.componentId, titleId: artifact.titleId,
      packageType: artifact.packageType, status: 'accepted_unverified', errCode: 0, errMessage: '',
      route: 'dpi-staged', acceptedUnverified: true, providerVerified: false,
      installed: false, postScanRequired: true,
    };
  }

  function stagingPath(artifact, operationId) {
    if (operationId == null) return `/user/data/ps5upload/pkg_library/${artifact.contentId}.pkg`;
    if (typeof operationId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(operationId)) throw failure(L('Invalid package operation identity.', 'Ongeldige pakketopdrachtidentiteit.'), 'PS5_PKG_STAGING_IDENTITY');
    return `/user/data/ps5upload/pkg_library/${operationId}/${artifact.contentId}.pkg`;
  }

  async function fallback({ component, stagedPath, operationId, primaryEvidence = null } = {}) {
    const artifact = await inspectComponent(component);
    const expectedStagedPath = stagingPath(artifact, operationId);
    if (String(stagedPath || '') !== expectedStagedPath) throw failure('Het PS5 .pkg-bestand moet op het vaste, contentgebonden stagingpad staan.', 'PS5_PKG_STAGING_PATH', { expected: expectedStagedPath });
    const engine = await probe();
    if (!engine.available) throw failure(`PS5 .pkg-installatie geblokkeerd: de vastgepinde PS5Upload-engine ${PINNED_PS5_PACKAGE_INSTALLER.version} is niet actief.`, 'PS5_PKG_ENGINE_VERSION', { expected: PINNED_PS5_PACKAGE_INSTALLER.version, actual: engine.actualVersion, reason: engine.reason });
    const consoleState = await inspectConsoleReadiness();
    assertMutationRuntimeIdentity(await runtimeIdentity(engine, consoleState));
    const runtime = await selectedRuntimeConfig();
    if (installStrategy === 'etahen-dpi-v2-url') return runEtaHenDpiV2(artifact);
    return runDpiFallback(artifact, expectedStagedPath, primaryEvidence);
  }

  async function start({ component, stagedPath, operationId, expectedStrategy } = {}) {
    const artifact = await inspectComponent(component);
    const runtime = await selectedRuntimeConfig();
    const strategy = installStrategy;
    if (expectedStrategy && expectedStrategy !== strategy) throw failure(L('The approved installer route changed; create a fresh plan.', 'De goedgekeurde installatieroute is gewijzigd; maak een nieuw plan.'), 'PS5_PKG_PROVIDER_CHANGED');
    if (strategy === 'etahen-dpi-v2-url') {
      if (runtime.dpiV2 !== true) throw failure(L('The selected etaHEN DPI v2 route is disabled.', 'De geselecteerde etaHEN DPI v2-route is uitgeschakeld.'), 'ETAHEN_DPI_V2_UNAVAILABLE');
      return runEtaHenDpiV2(artifact);
    }
    const expectedStagedPath = stagingPath(artifact, operationId);
    if (String(stagedPath || '') !== expectedStagedPath) throw failure('Het PS5 .pkg-bestand moet op het vaste, contentgebonden stagingpad staan.', 'PS5_PKG_STAGING_PATH', { expected: expectedStagedPath });
    const engine = await probe();
    if (!engine.available) throw failure(`PS5 .pkg-installatie geblokkeerd: de vastgepinde PS5Upload-engine ${PINNED_PS5_PACKAGE_INSTALLER.version} is niet actief.`, 'PS5_PKG_ENGINE_VERSION', { expected: PINNED_PS5_PACKAGE_INSTALLER.version, actual: engine.actualVersion, reason: engine.reason });
    const readiness = await inspectConsoleReadiness();
    if (!readiness.ready) throw failure('De PS5 is nog niet gereed voor een nieuwe .pkg-installatie.', 'PS5_PKG_CONSOLE_NOT_READY', readiness);
    assertMutationRuntimeIdentity(await runtimeIdentity(engine, readiness));
    inspectFirmware(artifact.filePath);
    let result; let primaryError = null;
    try {
      result = await request('/api/pkg/install/start', { method: 'POST', timeout: 120_000, body: {
        ps5_addr: `${host}:9114`, path: null, split_root: null,
        package_type_override: artifact.packageType, local_ps5_path: expectedStagedPath,
        content_id: artifact.contentId, expected_size: artifact.size,
        // PS5Upload expects its sampled BLAKE3 identity here, not Chimera's
        // full-file SHA-256. Let the engine sample the staged PS5 file itself.
        package_fingerprint: null, delete_staging: false, serve_only: false,
      } });
    } catch (error) { primaryError = error; }
    if (primaryError) throw primaryError;
    const sessionId = safeSessionId(result.session_id);
    const errCode = Number(result.err_code || 0) >>> 0;
    return { sessionId, componentId: artifact.componentId, titleId: artifact.titleId, packageType: artifact.packageType, status: errCode === 0 ? 'installing' : 'rejected', errCode, errMessage: String(result.err_message || ''), registerPath: String(result.register_path || ''), mayNotLaunch: result.may_not_launch === true, installed: false, postScanRequired: true };
  }

  async function status({ sessionId } = {}) {
    const id = safeSessionId(sessionId);
    const result = await request(`/api/pkg/install/status?session=${encodeURIComponent(id)}`);
    const reportedPhase = ['queued', 'download', 'install', 'done', 'error'].includes(result.phase) ? result.phase : 'error';
    const appInstError = Number(result.appinst_err || 0) >>> 0;
    const shellUiError = Number(result.shellui_err || 0) >>> 0;
    // The pinned helper keeps per-tier diagnostics after a successful fallback.
    // bgft.c:1240-1242,1315-1329 (ec0e5c4e). Only job phase/main code is terminal.
    const primaryError = Number(result.err_code || 0) >>> 0;
    const phase = primaryError ? 'error' : reportedPhase;
    const appInstTerminal = phase === 'error' && primaryError !== 0 && primaryError === appInstError;
    const shellUiTerminal = phase === 'error' && primaryError !== 0 && primaryError === shellUiError;
    const sonyError = appInstTerminal || shellUiTerminal ? primaryError : 0;
    const acceptedUnverified = result.accepted_unverified === true;
    const stalled = result.stalled === true;
    const launchable = result.launchable === true ? true : (result.launchable === false ? false : null);
    const providerVerified = phase === 'done' && Number(result.err_code || 0) === 0 && !acceptedUnverified && !stalled && launchable === true;
    const errCode = primaryError;
    const terminalReason = appInstTerminal ? 'sony-appinst-rejected' : (shellUiTerminal ? 'shellui-rpc-failed' : null);
    const errorHex = sonyError ? `0x${sonyError.toString(16).toUpperCase().padStart(8, '0')}` : '';
    const errMessage = sonyError ? (appInstTerminal ? `Sony AppInst rejected the package (${errorHex}).` : `ShellUI package RPC failed (${errorHex}).`) : String(result.err_message || (phase === 'error' ? L('Package installation failed.', 'De pakketinstallatie is mislukt.') : ''));
    return {
      sessionId: id, phase, reportedPhase,
      downloaded: Math.max(0, Number(result.downloaded || 0)), total: Math.max(0, Number(result.total || 0)), installedBytes: Math.max(0, Number(result.installed_bytes || 0)),
      errCode, primaryError, errMessage, detail: String(result.detail || ''), cancelled: result.cancelled === true, stalled, acceptedUnverified,
      mayNotLaunch: result.may_not_launch === true, launchable, providerVerified, installed: false, postScanRequired: true,
      terminalReason,
      route: String(result.via || result.register_path || ''), registerPath: String(result.register_path || ''),
      appInstError, shellUiError, intdebugAvailable: result.intdebug_avail === true, kernelRw: result.kernel_rw === true,
    };
  }

  async function cancel({ sessionId } = {}) {
    const id = safeSessionId(sessionId);
    const result = await request('/api/pkg/install/cancel', { method: 'POST', body: { session: id } });
    return { sessionId: id, cancelled: result.ok === true || result.cancelled === true, sourcePackageDeleted: false };
  }

  async function preflightLaunch(input = {}) {
    rejectUnexpectedInput(input, ['titleId', 'components']);
    const titleId = safeTitleId(input.titleId);
    const components = Array.isArray(input.components) ? input.components : [];
    if (!components.length) throw failure('Launch qualification vereist een immutable PS5 package-set.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT');
    const artifacts = [];
    for (const component of components) {
      const artifact = await inspectComponent(component);
      if (artifact.titleId !== titleId) throw failure('Package en launch title-ID komen niet overeen.', 'PS5_FPKG_TITLE_MISMATCH', { expected: titleId, actual: artifact.titleId });
      artifacts.push(artifact);
    }
    const engine = await probe();
    if (!engine.available) throw failure(`Launch qualification vereist PS5Upload ${PINNED_PS5_PACKAGE_INSTALLER.version}.`, 'PS5_FPKG_BUILDER_VERSION_MISMATCH', engine);
    let statusResult; let readiness; let processes; let syslog;
    try {
      statusResult = await request(`/api/ps5/status?addr=${encodeURIComponent(`${host}:9114`)}`);
      readiness = await request(`/api/ps5/readiness?addr=${encodeURIComponent(`${host}:9114`)}`);
      processes = await request(`/api/ps5/process/list?addr=${encodeURIComponent(`${host}:9114`)}`);
      syslog = await request(`/api/ps5/syslog/tail?addr=${encodeURIComponent(`${host}:9114`)}`);
    } catch (error) {
      throw failure('De PS5 runtime kon niet volledig als fPKG launch-runtime worden waargenomen.', 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY', { cause: error.code || error.message });
    }
    const markers = runtimeProcessMarkers(processes);
    const foregroundGames = foregroundGameProcesses(processes);
    const capabilities = {
      debugPackageRuntime: statusResult.ucred_elevated === true && markers.kstuffActive,
      fpkgEnableActive: statusResult.ucred_elevated === true && markers.complete && markers.kstuffActive,
      kernelPatchReady: statusResult.ucred_elevated === true && markers.kstuffActive,
      packageInstallerReady: readiness.ready === true && statusResult.ucred_elevated === true,
      launchServiceReady: engine.available === true,
      processObservationReady: Array.isArray(processes.processes) && processes.truncated !== true,
      syslogObservationReady: typeof syslog.text === 'string',
      foregroundClean: foregroundGames.length === 0,
    };
    const identity = await runtimeIdentity(engine, { runtimeVersion: String(statusResult.version || '') });
    capabilities.runtimeIdentityReady = identity.mutationAllowed === true;
    const runtime = {
      engineVersion: engine.actualVersion,
      diagnostic: engine.diagnostic,
      runtimeVersion: String(statusResult.version || ''),
      kernel: String(statusResult.ps5_kernel || ''),
      instanceId: /^[0-9]{1,32}$/.test(String(statusResult.instance_id ?? '')) ? String(statusResult.instance_id) : null,
      launchAcknowledgementSemantics: engine.launchAcknowledgementSemantics,
      upstreamInternalLaunchRetryPossible: engine.upstreamInternalLaunchRetryPossible === true,
      identity, capabilities, processMarkers: markers, patchActivationVerified: false, foregroundGameProcesses: foregroundGames,
    };
    const runtimeFingerprint = crypto.createHash('sha256').update(JSON.stringify(runtime)).digest('hex');
    const logWatermark = createLogWatermark(syslog.text);
    return { ready: Object.values(capabilities).every(Boolean), capabilities, runtimeFingerprint, runtime, logWatermark, artifacts: artifacts.map(({ filePath, ...artifact }) => artifact), evidence: bounded({ status: statusResult, readiness, processObservation: { truncated: processes.truncated === true, count: Array.isArray(processes.processes) ? processes.processes.length : 0 }, syslogObservation: { bytes: logWatermark.bytes, sha256: logWatermark.sha256 } }) };
  }

  async function observeRuntime() {
    const [engine, statusResult, readiness, processResult, syslogResult] = await Promise.all([
      probe(),
      request(`/api/ps5/status?addr=${encodeURIComponent(`${host}:9114`)}`),
      request(`/api/ps5/readiness?addr=${encodeURIComponent(`${host}:9114`)}`),
      request(`/api/ps5/process/list?addr=${encodeURIComponent(`${host}:9114`)}`),
      request(`/api/ps5/syslog/tail?addr=${encodeURIComponent(`${host}:9114`)}`),
    ]);
    const processes = boundedProcessInventory(processResult);
    const shellUi = processes.filter(process => /shellui/i.test(`${process.name} ${process.comm}`));
    const kstuff = processes.filter(process => /kstuff/i.test(`${process.name} ${process.comm}`));
    const applications = processes.filter(process => process.kind.toLowerCase() === 'app' && process.titleId);
    const rawBigApp = statusResult?.running_big_app_id ?? statusResult?.runningBigAppId
      ?? statusResult?.big_app_id ?? statusResult?.bigAppId;
    const runningBigAppId = Number.isSafeInteger(Number(rawBigApp)) ? Number(rawBigApp) : null;
    return Object.freeze({
      schema: 'chimera.ps5-runtime-readonly-observation.v1',
      observedAt: Date.now(),
      engine: { available: engine.available === true, actualVersion: String(engine.actualVersion || ''), diagnostic: engine.diagnostic || null },
      runtime: {
        version: String(statusResult?.version || ''),
        kernel: String(statusResult?.ps5_kernel || ''),
        ucredElevated: statusResult?.ucred_elevated === true,
        instanceId: /^[0-9]{1,32}$/.test(String(statusResult?.instance_id ?? '')) ? String(statusResult.instance_id) : null,
      },
      readiness: { ready: readiness?.ready === true },
      inventoryComplete: Array.isArray(processResult?.processes) && processResult.truncated !== true,
      processes,
      shellUiPid: shellUi.length === 1 ? shellUi[0].pid : null,
      shellUiAmbiguous: shellUi.length > 1,
      runningBigAppId,
      applicationProcesses: applications.map(process => ({ pid: process.pid, titleId: process.titleId, name: process.name || process.comm })),
      kstuffProcesses: kstuff.map(process => ({ pid: process.pid, name: process.name || process.comm })),
      syslog: { text: sanitizeSyslog(syslogResult?.text || ''), bytes: Buffer.byteLength(sanitizeSyslog(syslogResult?.text || '')) },
    });
  }

  async function registerIfRequired(input = {}) {
    rejectUnexpectedInput(input, ['titleId', 'contentId', 'installedObserved']);
    const titleId = safeTitleId(input.titleId);
    const contentId = String(input.contentId || '');
    if (input.installedObserved !== true || !/^[A-Z]{2}\d{4}-PPSA\d{5}_\d{2}-[A-Z0-9]{16}$/.test(contentId) || contentId.slice(7, 16) !== titleId)
      throw failure(L('An exact installed title and content ID are required for registration observation.', 'Een exact geïnstalleerde titel en content-ID zijn vereist voor de registratiecontrole.'), 'PS5_FPKG_LAUNCH_UNVERIFIED');
    if (typeof getRegistrationEvidence !== 'function') throw failure(L('The read-only Sony registration observer is unavailable.', 'De alleen-lezen Sony-registratiecontrole is niet beschikbaar.'), 'PS5_FPKG_REGISTRATION_OBSERVER_UNAVAILABLE');
    const evidence = await getRegistrationEvidence({ titleId, contentId });
    return { ...bounded(evidence), required: false, titleId, contentId,
      registered: evidence?.readOnly === true && evidence.registered === true && evidence.titleId === titleId
        && evidence.contentId === contentId && evidence.basis === 'shadowmount-appdb-appinst' };
  }

  async function launch(input = {}) {
    rejectUnexpectedInput(input, ['titleId', 'operationId']);
    const titleId = safeTitleId(input.titleId);
    const engine = await probe();
    if (!engine.available) throw failure(`Launch vereist PS5Upload ${PINNED_PS5_PACKAGE_INSTALLER.version}.`, 'PS5_FPKG_BUILDER_VERSION_MISMATCH', engine);
    const statusResult = await request(`/api/ps5/status?addr=${encodeURIComponent(`${host}:9114`)}`);
    assertMutationRuntimeIdentity(await runtimeIdentity(engine, { runtimeVersion: String(statusResult.version || '') }));
    if (launchDiagnostic) {
      const operationId = safeOperationId(input.operationId);
      const response = await requestDiagnosticLaunch({ addr: `${host}:9114`, title_id: titleId, operation_id: operationId });
      const diagnostic = diagnosticProfile.normalize(response.result.launch_observation, {
        expectedIdentity: diagnosticIdentity, operationId, titleId,
      });
      if (response.httpOk !== diagnostic.providerAccepted || response.result.ok !== diagnostic.providerAccepted) {
        throw failure('De diagnostische HTTP- en provideruitkomst zijn inconsistent.', 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID');
      }
      return {
        accepted: diagnostic.providerAccepted, titleId, operationId, route: '/api/ps5/app/launch',
        acknowledgement: { ok: diagnostic.providerAccepted, httpStatus: response.httpStatus }, diagnostic,
        acknowledgementConclusive: true, acknowledgementSemantics: 'instrumented-shellui-result',
        clientAutomaticRetry: false, upstreamInternalRetryPossible: true, launchVerified: false,
      };
    }
    const result = await request('/api/ps5/app/launch', { method: 'POST', body: { addr: `${host}:9114`, title_id: titleId } });
    return {
      accepted: result.ok === true, titleId, route: '/api/ps5/app/launch', acknowledgement: bounded(result),
      acknowledgementConclusive: false,
      acknowledgementSemantics: 'accepted-or-soft-dispatched',
      clientAutomaticRetry: false,
      upstreamInternalRetryPossible: true,
      launchVerified: false,
    };
  }

  async function observeLaunch(input = {}) {
    rejectUnexpectedInput(input, ['titleId', 'logWatermark']);
    const titleId = safeTitleId(input.titleId);
    const [result, syslogResult] = await Promise.all([
      request(`/api/ps5/process/list?addr=${encodeURIComponent(`${host}:9114`)}`),
      request(`/api/ps5/syslog/tail?addr=${encodeURIComponent(`${host}:9114`)}`),
    ]);
    const processes = Array.isArray(result.processes) ? result.processes : [];
    const matched = processes.find(process => String(process.title_id || '').toUpperCase() === titleId && Number.isSafeInteger(Number(process.pid)) && Number(process.pid) > 0) || null;
    const syslog = deriveCurrentSyslog(syslogResult.text, input.logWatermark);
    const failure = classifyCurrentSyslog(syslog.currentWindow, titleId);
    return {
      observed: Boolean(matched),
      process: matched ? { pid: Number(matched.pid), name: String(matched.name || matched.comm || ''), comm: String(matched.comm || ''), titleId } : null,
      failureBoundary: failure.failureBoundary,
      failureCode: failure.failureCode,
      normalizedEvents: failure.normalizedEvents,
      truncated: result.truncated === true,
      syslog: { continuity: syslog.continuity, currentWindow: syslog.currentWindow, currentSha256: syslog.currentSha256 },
      rawEvidence: bounded({ processObservation: result, syslog: { continuity: syslog.continuity, currentWindow: syslog.currentWindow, currentSha256: syslog.currentSha256 } }),
    };
  }

  return Object.freeze({
    probe, inspectComponent,
    preflight, preflightInstall,
    start, install: start,
    fallback,
    status, installStatus: status,
    cancel,
    preflightLaunch, observeRuntime, registerIfRequired, launch, observeLaunch, launchStatus: observeLaunch,
  });
}

module.exports = { PINNED_PS5_PACKAGE_INSTALLER, P15_SHELLUI_DIAGNOSTIC, P15_SHELLUI_TRANSITION_DIAGNOSTIC, createPs5UploadPackageInstallerProvider };
