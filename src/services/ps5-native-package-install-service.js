'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { reclassifyRetainedApplicationTransition } = require('./ps5-shellui-transition-observation');

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }

const LAUNCH_CAPABILITIES = Object.freeze([
  'debugPackageRuntime',
  'fpkgEnableActive',
  'kernelPatchReady',
  'packageInstallerReady',
  'launchServiceReady',
  'processObservationReady',
  'syslogObservationReady',
  'foregroundClean',
]);

function boundedEvidence(value, maxBytes = 16 * 1024) {
  if (value == null) return null;
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) <= maxBytes) return JSON.parse(serialized);
  const preview = Buffer.from(serialized).subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, '');
  return { truncated: true, sha256: crypto.createHash('sha256').update(serialized).digest('hex'), preview };
}

function launchObservationSummary(snapshot = {}) {
  const process = snapshot.process && typeof snapshot.process === 'object' ? {
    pid: Number.isSafeInteger(Number(snapshot.process.pid)) && Number(snapshot.process.pid) > 0 ? Number(snapshot.process.pid) : null,
    name: String(snapshot.process.name || snapshot.process.comm || '').slice(0, 128),
    titleId: String(snapshot.process.titleId || snapshot.process.title_id || '').toUpperCase().slice(0, 16),
  } : null;
  const currentWindow = String(snapshot.syslog?.currentWindow || '');
  return {
    observed: snapshot.observed === true,
    process,
    failureBoundary: String(snapshot.failureBoundary || '').slice(0, 256) || null,
    failureCode: /^PS5_FPKG_[A-Z0-9_]+$/.test(String(snapshot.failureCode || '')) ? String(snapshot.failureCode) : null,
    normalizedEvents: (Array.isArray(snapshot.normalizedEvents) ? snapshot.normalizedEvents : [])
      .slice(0, 8)
      .map(item => boundedEvidence(item, 512)),
    processListTruncated: snapshot.truncated === true,
    syslog: snapshot.syslog && typeof snapshot.syslog === 'object' ? {
      continuity: String(snapshot.syslog.continuity || '').slice(0, 64) || null,
      currentSha256: /^[a-f0-9]{64}$/.test(String(snapshot.syslog.currentSha256 || '')) ? String(snapshot.syslog.currentSha256) : null,
      currentWindowBytes: Buffer.byteLength(currentWindow),
      currentWindowSha256: crypto.createHash('sha256').update(currentWindow).digest('hex'),
    } : null,
  };
}

function launchFailureDetails(summary, raw) {
  return {
    summary,
    rawEvidence: raw?.truncated === true
      ? { truncated: true, sha256: raw.sha256 }
      : boundedEvidence(raw, 6 * 1024),
  };
}

function classifyLaunchFailure(snapshot = {}) {
  const explicit = String(snapshot.failureCode || snapshot.code || snapshot.error?.code || '');
  if (/^PS5_FPKG_/.test(explicit)) return explicit;
  const raw = JSON.stringify([snapshot.failureBoundary, snapshot.error, snapshot.rawEvidence, snapshot.failureCodes]).toLowerCase();
  if (/\beicv\b/.test(raw)) return 'PS5_FPKG_EICV_FAILED';
  if (raw.includes('verifyimage') || raw.includes('encryption handle') || raw.includes('signing handle')) return 'PS5_FPKG_VERIFY_IMAGE_FAILED';
  if (raw.includes('pfsmount') || raw.includes('0x80020060') || raw.includes('pfs mount')) return 'PS5_FPKG_PFS_MOUNT_FAILED';
  if (snapshot.processStartFailed === true) return 'PS5_FPKG_PROCESS_START_FAILED';
  return null;
}

function acceptedTerminalSonyResult(diagnostic) {
  if (!diagnostic || typeof diagnostic !== 'object' || diagnostic.providerAccepted !== true || diagnostic.providerNormalizedResult !== 'accepted') return false;
  const terminalAttemptIndex = Number(diagnostic.terminalAttemptIndex);
  const terminal = Array.isArray(diagnostic.attempts)
    ? diagnostic.attempts.find(attempt => Number(attempt?.index) === terminalAttemptIndex)
    : null;
  return Number.isSafeInteger(terminalAttemptIndex)
    && terminalAttemptIndex > 0
    && Number(diagnostic.terminalWrapperRc) === 0
    && terminal?.callEntered === true
    && terminal?.sonyReturnObserved === true
    && Number(terminal.rawSigned32) === 0
    && Number(terminal.wrapperRc) === 0;
}

const RETAINED_LAUNCH_EXPORT_MAX_BYTES = 512 * 1024;
const SECRET_KEY = /^(?:authorization|password|passwd|secret|token|credential|api[_-]?key|cookie|private[_-]?key)$/i;

function redactEvidenceString(value) {
  return String(value)
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/([?&](?:authorization|password|passwd|token|secret|credential|api[_-]?key)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/\b(["']?(?:authorization|password|passwd|token|secret|credential|api[_-]?key|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]');
}

function sanitizedEvidenceClone(value) {
  const redactedPaths = [];
  function visit(item, location) {
    if (item == null || typeof item === 'number' || typeof item === 'boolean') return item;
    if (typeof item === 'string') {
      const redacted = redactEvidenceString(item);
      if (redacted !== item) redactedPaths.push(location);
      return redacted;
    }
    if (Array.isArray(item)) return item.map((entry, index) => visit(entry, `${location}.${index}`));
    if (typeof item !== 'object') return String(item);
    const result = {};
    for (const [key, entry] of Object.entries(item)) {
      const child = `${location}.${key}`;
      if (SECRET_KEY.test(key)) {
        result[key] = '[REDACTED]';
        redactedPaths.push(child);
      } else result[key] = visit(entry, child);
    }
    return result;
  }
  return { value: visit(value, 'launchEvidence'), redactedPaths: [...new Set(redactedPaths)].sort() };
}

function truncationPaths(value) {
  const paths = [];
  function visit(item, location) {
    if (!item || typeof item !== 'object') return;
    if (item.truncated === true || item.processListTruncated === true) paths.push(location);
    if (Array.isArray(item)) item.forEach((entry, index) => visit(entry, `${location}.${index}`));
    else for (const [key, entry] of Object.entries(item)) visit(entry, `${location}.${key}`);
  }
  visit(value, 'launchEvidence');
  return [...new Set(paths)].sort();
}

function analyzeRetainedLaunch(operation, evidence) {
  const observations = Array.isArray(evidence.rawEvidence) ? evidence.rawEvidence : [];
  const exactTitleProcessObservationCount = observations.filter(item => {
    const process = item?.summary?.process;
    return Number(process?.pid) > 0 && String(process?.titleId || '').toUpperCase() === operation.titleId;
  }).length;
  const terminalSonyResultAccepted = acceptedTerminalSonyResult(evidence.request?.diagnostic);
  const retainedText = JSON.stringify(evidence).toLowerCase();
  const contentAuthenticationFailureObserved = /ps5_fpkg_(?:eicv|verify_image|pfs_mount)_failed|\beicv\b|verifyimage|pfsmount|pfs mount|encryption handle|signing handle/.test(retainedText);
  const applicationTransition = reclassifyRetainedApplicationTransition(evidence.request?.diagnostic);
  let firstUnprovenBoundary = 'retained-evidence-inconclusive';
  if (operation.launchVerified === true) firstUnprovenBoundary = null;
  else if (applicationTransition?.retrospectiveClassification === 'accepted_lnc_without_big_app_transition') {
    firstUnprovenBoundary = 'after-accepted-shellui-lnc-before-big-app-allocation';
  }
  else if (operation.error?.code === 'PS5_FPKG_SHELLUI_POST_LNC_FAILED' && terminalSonyResultAccepted && exactTitleProcessObservationCount === 0) {
    firstUnprovenBoundary = 'after-accepted-shellui-lnc-before-stable-exact-title-process';
  } else if (contentAuthenticationFailureObserved) firstUnprovenBoundary = 'content-authentication-or-mount';
  else if (exactTitleProcessObservationCount > 0) firstUnprovenBoundary = 'after-exact-title-process-before-stability';
  else if (evidence.request?.accepted === true) firstUnprovenBoundary = 'after-launch-request-acceptance-before-exact-title-process';
  else firstUnprovenBoundary = 'at-or-before-launch-request-acceptance';
  return {
    requestAccepted: evidence.request?.accepted === true,
    terminalSonyResultAccepted,
    exactTitleProcessObservationCount,
    stableExactTitleProcess: operation.launchVerified === true && evidence.boundaries?.basis === 'stable-exact-title-process',
    contentAuthenticationFailureObserved,
    applicationTransition,
    failureCode: String(operation.error?.code || '') || null,
    firstUnprovenBoundary,
    interpretationScope: 'retained-observation-window-only',
  };
}

function packageIdentity(components = []) {
  return components.map(component => [
    String(component.type || ''),
    String(component.componentId || component.id || component.type || ''),
    String(component.sha256 || '').toLowerCase(),
    Number(component.size || 0),
  ].join(':')).sort().join('|');
}

function hasCompletePackageIdentityInputs(components) {
  return Array.isArray(components) && components.length > 0 && components.every(component =>
    /^(?:base|update|dlc|data-dlc|unknown)$/.test(String(component.type || ''))
    && String(component.componentId || component.id || component.type || '').length > 0
    && /^[a-f0-9]{64}$/i.test(String(component.sha256 || ''))
    && Number.isSafeInteger(Number(component.size))
    && Number(component.size) > 0);
}

function createPs5NativePackageInstallService({ provider, stager, stateFile, pollMs = 2_000, launchStabilityMs = 10_000, launchTimeoutMs = 30_000, now = Date.now, logger = { info() {}, warn() {} } } = {}) {
  const preflightInstall = provider?.preflightInstall || provider?.preflight;
  const install = provider?.install || provider?.start;
  const installStatus = provider?.installStatus || provider?.status;
  if (!provider || typeof preflightInstall !== 'function' || typeof install !== 'function' || typeof installStatus !== 'function') throw new TypeError('Een PS5 package-installerprovider is vereist.');
  const file = path.resolve(String(stateFile || ''));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let operations = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) throw failure('De PS5-operation state heeft een ongeldig schema.', 'PS5_PKG_OPERATION_STATE_CORRUPT');
    operations = parsed.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || typeof item.status !== 'string') {
        throw failure('De PS5-operation state bevat een ongeldige operatie.', 'PS5_PKG_OPERATION_STATE_CORRUPT');
      }
      let normalized = { ...item, installedContentVerified: item.installedContentVerified === true };
      const identityMissing = !item.packageIdentity && !item.packageIdentitySha256;
      if (identityMissing && hasCompletePackageIdentityInputs(item.components)) {
        const identity = packageIdentity(item.components);
        normalized = {
          ...normalized,
          packageIdentity: identity,
          packageIdentitySha256: crypto.createHash('sha256').update(identity).digest('hex'),
          packageIdentityProvenance: 'derived-persisted-component-manifest-v1',
        };
      }
      if (item.status === 'launch_preflight_pending') return { ...normalized, status: 'installed_observed', launchOutcome: null, launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_LAUNCH_PREFLIGHT_INTERRUPTED', message: 'De server herstartte vóór de duurzame launchrequest-commit; exact nul launchrequests waren op dat punt toegestaan.' }, updatedAt: now() };
      if (['launch_test_pending', 'launching'].includes(item.status)) return { ...normalized, status: 'interrupted', launchOutcome: 'outcome_unknown', launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_LAUNCH_INTERRUPTED', message: 'De server herstartte tijdens launch qualification; de uitkomst is onbekend en de launch wordt niet automatisch herhaald.' }, updatedAt: now() };
      if (['preparing', 'staging', 'installing'].includes(item.status)) return { ...normalized, status: 'interrupted', error: { code: 'PS5_PKG_INSTALL_INTERRUPTED', message: 'De server herstartte tijdens de PS5-installatie; start de restore opnieuw na controle van de console.' }, updatedAt: now() };
      return normalized;
    });
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      if (error?.code === 'PS5_PKG_OPERATION_STATE_CORRUPT') throw error;
      throw failure('De bestaande PS5-operation state is onleesbaar; launchbudget wordt niet vrijgegeven.', 'PS5_PKG_OPERATION_STATE_CORRUPT', { cause: error?.code || error?.name || 'unknown' });
    }
  }
  const timers = new Map();
  function persist() {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(operations, null, 2));
    fs.renameSync(temporary, file);
  }
  if (operations.length) persist();
  function publicOperation(operation) {
    if (!operation) throw failure('PS5 .pkg-installatie niet gevonden.', 'PS5_PKG_INSTALL_NOT_FOUND');
    const result = JSON.parse(JSON.stringify(operation));
    for (const component of result.components || []) delete component.source;
    return result;
  }
  function retainedLaunchEvidence(id) {
    const operation = find(id);
    if (!operation) throw failure('PS5 .pkg-installatie niet gevonden.', 'PS5_PKG_INSTALL_NOT_FOUND');
    if (!operation.launchEvidence || typeof operation.launchEvidence !== 'object') throw failure('Voor deze operatie is geen bewaard launchbewijs beschikbaar.', 'PS5_FPKG_LAUNCH_EVIDENCE_UNAVAILABLE');
    if (!['launch_failed', 'launch_verified', 'interrupted'].includes(operation.status)) throw failure('Launchbewijs kan pas na een terminale uitkomst worden geëxporteerd.', 'PS5_FPKG_LAUNCH_EVIDENCE_NOT_TERMINAL');
    const retained = JSON.stringify(operation.launchEvidence);
    const retainedBytes = Buffer.byteLength(retained);
    if (retainedBytes > RETAINED_LAUNCH_EXPORT_MAX_BYTES) throw failure('Het bewaarde launchbewijs overschrijdt de veilige exportlimiet.', 'PS5_FPKG_LAUNCH_EVIDENCE_OVERSIZE', { retainedBytes, maxBytes: RETAINED_LAUNCH_EXPORT_MAX_BYTES });
    const sanitized = sanitizedEvidenceClone(operation.launchEvidence);
    const truncatedAt = truncationPaths(sanitized.value);
    const result = {
      schema: 'chimera.ps5-fpkg-retained-launch-export.v1',
      operation: {
        id: operation.id, titleId: operation.titleId, packageSetId: operation.packageSetId,
        packageIdentitySha256: operation.packageIdentitySha256, status: operation.status,
        launchOutcome: operation.launchOutcome ?? null, launchVerified: operation.launchVerified === true,
        productionRestorable: operation.productionRestorable === true,
        error: operation.error ? { code: String(operation.error.code || '') || null } : null,
        createdAt: operation.createdAt ?? null, updatedAt: operation.updatedAt ?? null,
        launchStartedAt: operation.launchStartedAt ?? null, launchFailedAt: operation.launchFailedAt ?? null,
        launchVerifiedAt: operation.launchVerifiedAt ?? null,
      },
      retention: {
        scope: 'exact-retained-record', fidelity: sanitized.redactedPaths.length ? 'security-redacted-retained-record' : 'exact-retained-record',
        losslessForRetainedRecord: sanitized.redactedPaths.length === 0,
        rawSourceComplete: truncatedAt.length === 0,
        observationsRetained: Array.isArray(sanitized.value.rawEvidence) ? sanitized.value.rawEvidence.length : 0,
        observationLimit: 20, perObservationCaptureLimitBytes: 16 * 1024,
        truncationPaths: truncatedAt, redactedPaths: sanitized.redactedPaths,
      },
      analysis: analyzeRetainedLaunch(operation, sanitized.value),
      launchEvidence: sanitized.value,
      integrity: {
        algorithm: 'sha256', retainedBytes,
        retainedLaunchEvidenceSha256: crypto.createHash('sha256').update(retained).digest('hex'),
        exportedLaunchEvidenceSha256: crypto.createHash('sha256').update(JSON.stringify(sanitized.value)).digest('hex'),
      },
    };
    return JSON.parse(JSON.stringify(result));
  }
  function find(id) { return operations.find(item => item.id === String(id || '')); }
  function schedule(operation) {
    if (timers.has(operation.id) || operation.status !== 'installing') return;
    const timer = setTimeout(() => { timers.delete(operation.id); void poll(operation); }, pollMs);
    timer.unref?.(); timers.set(operation.id, timer);
  }
  function update(operation, fields) { Object.assign(operation, fields, { updatedAt: Date.now() }); persist(); }
  function runtimeEvidence(readiness = {}) {
    return {
      engineVersion: String(readiness.engine?.actualVersion || ''),
      ps5Debug: readiness.runtime?.ps5Debug === true ? true : (readiness.runtime?.ps5Debug === false ? false : null),
      dpi: readiness.runtime?.dpi === true ? true : (readiness.runtime?.dpi === false ? false : null),
      dpiV2: readiness.runtime?.dpiV2 === true ? true : (readiness.runtime?.dpiV2 === false ? false : null),
      managementVersion: String(readiness.console?.runtimeVersion || ''),
      kernel: String(readiness.console?.kernel || ''),
      ucredElevated: readiness.console?.ucredElevated === true,
      managementInstanceId: /^[0-9]{1,32}$/.test(String(readiness.console?.instanceId ?? ''))
        ? String(readiness.console.instanceId) : null,
      managementStartedAtUnix: Number.isSafeInteger(readiness.console?.startedAtUnix) && readiness.console.startedAtUnix > 0
        ? readiness.console.startedAtUnix : null,
      managementStartupReason: Number.isSafeInteger(readiness.console?.startupReason) && readiness.console.startupReason >= 0
        ? readiness.console.startupReason : null,
      installStrategy: String(readiness.installStrategy || 'primary-then-deferred-dpi-v1'),
    };
  }
  function runtimeFingerprint(readiness) { return crypto.createHash('sha256').update(JSON.stringify(runtimeEvidence(readiness))).digest('hex'); }
  function knownAppInstRejection(components, fingerprint) {
    const identity = packageIdentity(components);
    return [...operations].reverse().find(operation => operation.status === 'blocked'
      && operation.error?.code === 'PS5_PKG_INSTALL_REJECTED'
      && operation.error?.terminalReason === 'sony-appinst-rejected'
      && operation.runtimeFingerprint === fingerprint
      && packageIdentity(operation.components || []) === identity);
  }
  async function startCurrent(operation) {
    const component = operation.components[operation.currentIndex];
    const directUrl = operation.runtimeEvidence?.installStrategy === 'etahen-dpi-v2-url';
    let staged = { stagedPath: null };
    if (!directUrl) {
      if (typeof stager !== 'function') throw failure('De beveiligde PS5 .pkg-stager is niet beschikbaar.', 'PS5_PKG_STAGER');
      component.status = 'staging'; update(operation, { status: 'staging', currentSessionId: null });
      let lastProgressPersistedAt = 0;
      staged = await stager({ component: component.source, operationId: operation.id, onProgress: progress => {
        component.stagingProgress = progress;
        const now = Date.now();
        if (now - lastProgressPersistedAt >= 500 || Number(progress?.percent || 0) >= 100) { lastProgressPersistedAt = now; update(operation, {}); }
      } });
    } else {
      component.status = 'installing'; update(operation, { status: 'installing', currentSessionId: null });
    }
    if (operation.status === 'cancelled') return;
    component.stagedPath = staged.stagedPath ? String(staged.stagedPath) : null; component.stagedAt = directUrl ? null : Date.now();
    const result = await install.call(provider, { component: component.source, stagedPath: component.stagedPath });
    Object.assign(component, { status: result.status, sessionId: result.sessionId, startedAt: Date.now(), errCode: result.errCode, errMessage: result.errMessage || null, route: result.route || null, acceptedUnverified: result.acceptedUnverified === true, providerVerified: result.providerVerified === true, providerEvidence: result.providerEvidence || null, installed: false });
    if (result.status === 'accepted_unverified') {
      component.completedAt = Date.now();
      update(operation, { status: 'awaiting_post_scan', currentSessionId: null, providerCompletedAt: Date.now(), installed: false, postScanRequired: true });
      logger.info('[PS5 FPKG] DPI-aanvaarding wacht op onafhankelijke post-scan', { operationId: operation.id, packageSetId: operation.packageSetId, route: result.route || null });
      return;
    }
    if (result.status !== 'installing') throw failure(result.errMessage || 'De PS5 wees de .pkg-installatie af.', 'PS5_PKG_INSTALL_REJECTED', result);
    update(operation, { status: 'installing', currentSessionId: result.sessionId, installed: false, postScanRequired: true });
    schedule(operation);
  }
  async function poll(operation) {
    if (operation.status !== 'installing') return;
    try {
      const component = operation.components[operation.currentIndex];
      const snapshot = await installStatus.call(provider, { sessionId: component.sessionId });
      Object.assign(component, { phase: snapshot.phase, reportedPhase: snapshot.reportedPhase, downloaded: snapshot.downloaded, total: snapshot.total, installedBytes: snapshot.installedBytes, launchable: snapshot.launchable, providerVerified: snapshot.providerVerified, acceptedUnverified: snapshot.acceptedUnverified, stalled: snapshot.stalled, errCode: snapshot.errCode, errMessage: snapshot.errMessage || null, terminalReason: snapshot.terminalReason || null, route: snapshot.route || null, registerPath: snapshot.registerPath || null, appInstError: snapshot.appInstError || 0, shellUiError: snapshot.shellUiError || 0, intdebugAvailable: snapshot.intdebugAvailable === true, kernelRw: snapshot.kernelRw === true, installed: false });
      if (snapshot.providerVerified) {
        component.status = 'provider_verified'; component.completedAt = Date.now();
        if (operation.currentIndex + 1 < operation.components.length) {
          operation.currentIndex += 1; update(operation, { currentSessionId: null }); await startCurrent(operation); return;
        }
        update(operation, { status: 'awaiting_post_scan', currentSessionId: null, providerCompletedAt: Date.now(), installed: false, postScanRequired: true });
        logger.info('[PS5 FPKG] alle componenten provider-geverifieerd', { operationId: operation.id, packageSetId: operation.packageSetId });
        return;
      }
      if (snapshot.terminalReason === 'sony-appinst-rejected' && component.dpiFallbackAttempted !== true && typeof provider.fallback === 'function') {
        component.dpiFallbackAttempted = true;
        component.primaryRejection = {
          errCode: snapshot.errCode, errMessage: snapshot.errMessage || null, terminalReason: snapshot.terminalReason,
          route: snapshot.route || null, appInstError: snapshot.appInstError || 0, shellUiError: snapshot.shellUiError || 0,
        };
        update(operation, { status: 'installing', currentSessionId: null });
        let fallback;
        try {
          fallback = await provider.fallback({ component: component.source, stagedPath: component.stagedPath, primaryEvidence: snapshot });
        } catch (error) {
          component.status = 'blocked';
          update(operation, { status: 'blocked', error: { code: error.code || 'PS5_PKG_DPI_FALLBACK', message: error.message, details: error.details || null, primary: component.primaryRejection }, installed: false });
          return;
        }
        Object.assign(component, {
          status: fallback.status, sessionId: fallback.sessionId, errCode: fallback.errCode,
          errMessage: fallback.errMessage || null, terminalReason: fallback.terminalReason || null,
          route: fallback.route || 'dpi-staged', appInstError: fallback.appInstError || 0,
          acceptedUnverified: fallback.acceptedUnverified === true, providerVerified: fallback.providerVerified === true,
          installed: false,
        });
        if (fallback.status === 'accepted_unverified') {
          component.completedAt = Date.now();
          update(operation, { status: 'awaiting_post_scan', currentSessionId: null, providerCompletedAt: Date.now(), installed: false, postScanRequired: true });
          logger.info('[PS5 FPKG] deferred DPI-aanvaarding wacht op onafhankelijke post-scan', { operationId: operation.id, packageSetId: operation.packageSetId, route: component.route });
          return;
        }
        component.status = 'rejected';
        update(operation, { status: 'blocked', currentSessionId: null, error: {
          code: 'PS5_PKG_INSTALL_REJECTED', message: fallback.errMessage || 'De standalone DPI-route wees de .pkg-installatie af.',
          terminalReason: fallback.terminalReason || 'sony-appinst-rejected', route: component.route,
          appInstError: fallback.appInstError || fallback.errCode || 0, shellUiError: 0,
          primary: component.primaryRejection,
        }, installed: false });
        return;
      }
      if (snapshot.phase === 'error' || snapshot.cancelled || snapshot.stalled || (snapshot.phase === 'done' && !snapshot.providerVerified)) {
        const rejected = ['sony-appinst-rejected', 'shellui-rpc-failed'].includes(snapshot.terminalReason);
        component.status = snapshot.cancelled ? 'cancelled' : (rejected ? 'rejected' : 'blocked');
        update(operation, { status: snapshot.cancelled ? 'cancelled' : 'blocked', error: { code: rejected ? 'PS5_PKG_INSTALL_REJECTED' : 'PS5_PKG_INSTALL_UNVERIFIED', message: snapshot.errMessage || snapshot.detail || 'PS5Upload kon de installatie niet sluitend verifiëren.', terminalReason: snapshot.terminalReason || null, route: snapshot.route || null, appInstError: snapshot.appInstError || 0, shellUiError: snapshot.shellUiError || 0, intdebugAvailable: snapshot.intdebugAvailable === true, kernelRw: snapshot.kernelRw === true, acceptedUnverified: snapshot.acceptedUnverified, launchable: snapshot.launchable }, installed: false });
        return;
      }
      update(operation, {}); schedule(operation);
    } catch (error) {
      update(operation, { status: 'blocked', error: { code: error.code || 'PS5_PKG_INSTALL_STATUS', message: error.message }, installed: false });
      logger.warn('[PS5 FPKG] installatiestatus geblokkeerd', { operationId: operation.id, error: error.message });
    }
  }
  async function start({ packageSet, titleId } = {}) {
    if (!packageSet || !Array.isArray(packageSet.components) || !packageSet.components.length) throw failure('Een niet-lege PS5 FIH-packageset is vereist.', 'PS5_PKG_INSTALL_SET');
    if (operations.some(item => ['preparing', 'staging', 'installing'].includes(item.status))) throw failure('Er loopt al een PS5 .pkg-installatie.', 'PS5_PKG_INSTALL_BUSY');
    const ordered = [...packageSet.components].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    const readiness = await preflightInstall.call(provider, { components: ordered });
    if (!readiness.ready) throw failure('PS5 .pkg-installatiepreflight is niet gereed.', readiness.errorCode || 'PS5_PKG_INSTALL_PREFLIGHT', readiness);
    const evidence = runtimeEvidence(readiness); const fingerprint = runtimeFingerprint(readiness);
    const rejected = knownAppInstRejection(ordered, fingerprint);
    if (rejected) throw failure('Hetzelfde PS5 .pkg-artifact werd al door Sony AppInst afgewezen onder dezelfde runtime. Wijzig het pakket of de aantoonbare runtimevoorwaarden voordat je opnieuw installeert.', 'PS5_PKG_INSTALL_KNOWN_REJECTED', {
      previousOperationId: rejected.id,
      previousPackageSetId: rejected.packageSetId,
      hashes: ordered.map(component => String(component.sha256 || '').toLowerCase()),
      runtimeFingerprint: fingerprint,
      terminalReason: rejected.error.terminalReason,
      appInstError: Number(rejected.error.appInstError || 0) >>> 0,
      route: rejected.error.route || null,
    });
    const now = Date.now();
    const normalizedTitleId = String(titleId || '').toUpperCase();
    if (!/^[A-Z]{4}\d{5}$/.test(normalizedTitleId)) throw failure('De PS5 restore mist een geldige title-ID.', 'PS5_FPKG_IDENTITY_INVALID');
    const identity = packageIdentity(ordered);
    const operation = { id: crypto.randomUUID(), packageSetId: Number(packageSet.id), titleId: normalizedTitleId, packageIdentity: identity, packageIdentitySha256: crypto.createHash('sha256').update(identity).digest('hex'), status: 'preparing', currentIndex: 0, currentSessionId: null, installed: false, installedContentVerified: false, launchVerified: false, productionRestorable: false, postScanRequired: true, runtimeFingerprint: fingerprint, runtimeEvidence: evidence, createdAt: now, updatedAt: now, components: ordered.map((component, index) => ({ componentId: String(component.componentId || component.id || component.type), type: component.type, order: index, sha256: component.sha256, size: Number(component.size || 0), status: 'pending', installed: false, source: component })) };
    operations.push(operation); persist();
    void startCurrent(operation).catch(error => {
      const component = operation.components[operation.currentIndex];
      if (component && ['pending', 'staging'].includes(component.status)) component.status = 'blocked';
      const details = error.details && typeof error.details === 'object' ? error.details : null;
      const rejected = error.code === 'PS5_PKG_INSTALL_REJECTED';
      update(operation, { status: 'blocked', error: {
        code: error.code || 'PS5_PKG_INSTALL_START', message: error.message, details,
        terminalReason: rejected ? (details?.terminalReason || null) : null,
        route: rejected ? (details?.route || null) : null,
        appInstError: rejected ? (Number(details?.appInstError || details?.errCode || 0) >>> 0) : 0,
        shellUiError: rejected ? (Number(details?.shellUiError || 0) >>> 0) : 0,
      }, installed: false });
      logger.warn('[PS5 FPKG] installatiestart geblokkeerd', { operationId: operation.id, error: error.message });
    });
    return publicOperation(operation);
  }
  async function cancel(id) {
    const operation = find(id); if (!operation) return publicOperation(operation);
    if (operation.status !== 'installing') throw failure('Alleen de actieve payloadinstallatiefase kan veilig worden geannuleerd.', 'PS5_PKG_CANCEL_STATE');
    const timer = timers.get(operation.id); if (timer) clearTimeout(timer); timers.delete(operation.id);
    if (operation.currentSessionId) await provider.cancel({ sessionId: operation.currentSessionId });
    update(operation, { status: 'cancelled', currentSessionId: null, installed: false, sourcePackageDeleted: false });
    return publicOperation(operation);
  }
  function markPostScan(id, evidence) {
    const operation = find(id);
    if (!operation || operation.status !== 'awaiting_post_scan') throw failure('Deze PS5 .pkg-installatie wacht niet op een post-scan.', 'PS5_PKG_POST_SCAN_STATE');
    update(operation, { status: 'installed_observed', installed: true, installedContentVerified: false, launchVerified: false, productionRestorable: false, launchQualificationRequired: true, postScanRequired: false, installedObservedAt: now(), evidence: boundedEvidence(evidence) });
    return publicOperation(operation);
  }

  async function startLaunchQualification(id, input = {}) {
    const operation = find(id);
    if (!operation || operation.status !== 'installed_observed') throw failure('Deze PS5 restore is niet gereed voor launch qualification.', 'PS5_FPKG_LAUNCH_STATE');
    if (Object.keys(input).some(key => !['confirmation'].includes(key))) throw failure('Launch qualification aanvaardt geen caller-selected host, pad, package of title.', 'PS5_FPKG_PROVIDER_INPUT');
    const confirmation = `LAUNCH VERIFY ${operation.titleId}`;
    if (String(input.confirmation || '') !== confirmation) throw failure(`Exacte bevestiging vereist: ${confirmation}`, 'PS5_FPKG_LAUNCH_CONFIRMATION');
    const currentIdentity = packageIdentity(operation.components || []);
    const currentIdentitySha256 = crypto.createHash('sha256').update(currentIdentity).digest('hex');
    if (currentIdentity !== operation.packageIdentity || currentIdentitySha256 !== operation.packageIdentitySha256) throw failure('De geregistreerde PS5 package-set identity is gewijzigd.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT');
    if (typeof provider.preflightLaunch !== 'function' || typeof provider.launch !== 'function' || typeof provider.observeLaunch !== 'function') throw failure('De vastgepinde runtimeprovider ondersteunt geen bewijsbare launch qualification.', 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY');
    update(operation, {
      status: 'launch_preflight_pending', launchOutcome: 'pending', launchVerified: false,
      productionRestorable: false, launchPreflightStartedAt: now(), error: null,
    });
    let readiness;
    try {
      readiness = await provider.preflightLaunch({ titleId: operation.titleId, components: operation.components.map(component => component.source) });
    } catch (error) {
      const errorCode = /^[A-Z0-9_]{1,96}$/.test(String(error?.code || '')) ? String(error.code) : null;
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_PREFLIGHT_FAILED', message: 'De read-only launchpreflight faalde vóór de request-commit.', details: { providerCode: errorCode } } });
      throw error;
    }
    const missingCapabilities = LAUNCH_CAPABILITIES.filter(name => readiness?.capabilities?.[name] !== true);
    if (readiness?.ready !== true || missingCapabilities.length) {
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY', message: 'De read-only launchpreflight kwalificeerde de runtime niet.' } });
      throw failure('De PS5 fPKG-runtime is niet aantoonbaar launch-ready.', 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY', { missingCapabilities, readiness: boundedEvidence(readiness) });
    }
    let registration = { required: false, registered: true, basis: 'independent-post-scan' };
    try {
      if (typeof provider.registerIfRequired === 'function') registration = await provider.registerIfRequired({ titleId: operation.titleId, installedObserved: true });
    } catch (error) {
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_REGISTRATION_FAILED', message: 'Registratiecontrole faalde vóór de launchrequest-commit.' } });
      throw error;
    }
    if (registration?.registered !== true) {
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_UNVERIFIED', message: 'De package-registratie is niet bewezen.' } });
      throw failure('De geïnstalleerde PS5 package is niet aantoonbaar geregistreerd.', 'PS5_FPKG_LAUNCH_UNVERIFIED', boundedEvidence(registration));
    }
    const startedAt = now();
    update(operation, {
      status: 'launch_test_pending', launchOutcome: 'pending', launchVerified: false, productionRestorable: false,
      launchStartedAt: startedAt, launchDeadlineAt: startedAt + launchTimeoutMs,
      launchEvidence: {
        schema: 'chimera.ps5-fpkg-launch-evidence.v2', titleId: operation.titleId,
        packageIdentitySha256: operation.packageIdentitySha256,
        runtimeFingerprint: String(readiness.runtimeFingerprint || crypto.createHash('sha256').update(JSON.stringify(readiness)).digest('hex')),
        runtime: boundedEvidence(readiness), logWatermark: boundedEvidence(readiness.logWatermark), registration: boundedEvidence(registration), request: null,
        requestedAt: null, preflightCompletedAt: startedAt, firstObservedAt: null, observationCount: 0, process: null, rawEvidence: [],
      },
    });
    let request;
    try {
      request = await provider.launch({ titleId: operation.titleId, operationId: operation.id });
    } catch (error) {
      const details = boundedEvidence({ code: error?.code || null, message: error?.message || 'launch request failed' });
      update(operation, {
        status: 'interrupted', launchOutcome: 'outcome_unknown', launchVerified: false, productionRestorable: false,
        error: { code: 'PS5_FPKG_LAUNCH_OUTCOME_UNKNOWN', message: 'De launchrequest kon niet eenduidig worden afgerond; de uitkomst is onbekend en wordt niet automatisch herhaald.', details },
        launchFailedAt: now(),
      });
      throw failure('De launchrequest heeft een onbekende uitkomst en mag niet automatisch worden herhaald.', 'PS5_FPKG_LAUNCH_OUTCOME_UNKNOWN', details);
    }
    update(operation, {
      launchEvidence: { ...operation.launchEvidence, request: boundedEvidence(request), requestedAt: now() },
    });
    if (request?.accepted !== true) {
      update(operation, { status: 'launch_failed', launchOutcome: 'failed', error: { code: 'PS5_FPKG_LAUNCH_REQUEST_REJECTED', message: 'De PS5 launchservice wees het exacte title-verzoek af.', details: boundedEvidence(request) }, launchFailedAt: now() });
      throw failure('De PS5 launchservice wees het exacte title-verzoek af.', 'PS5_FPKG_LAUNCH_REQUEST_REJECTED', boundedEvidence(request));
    }
    update(operation, {
      status: 'launching', launchOutcome: 'pending', launchVerified: false, productionRestorable: false,
    });
    return publicOperation(operation);
  }

  async function pollLaunchQualification(id) {
    const operation = find(id);
    if (!operation || operation.status !== 'launching') throw failure('Deze PS5 restore wacht niet op launch-observatie.', 'PS5_FPKG_LAUNCH_STATE');
    const snapshot = await provider.observeLaunch({ titleId: operation.titleId, logWatermark: operation.launchEvidence.logWatermark });
    const summary = launchObservationSummary(snapshot);
    const raw = boundedEvidence(snapshot?.rawEvidence ?? snapshot);
    operation.launchEvidence.rawEvidence.push({ observedAt: now(), summary, evidence: raw });
    if (operation.launchEvidence.rawEvidence.length > 20) operation.launchEvidence.rawEvidence.shift();
    let failureCode = classifyLaunchFailure(snapshot);
    if (failureCode === 'PS5_FPKG_SHELLUI_LAUNCH_FLOW_FAILED' && acceptedTerminalSonyResult(operation.launchEvidence.request?.diagnostic)) {
      failureCode = 'PS5_FPKG_SHELLUI_POST_LNC_FAILED';
    }
    if (failureCode) {
      update(operation, { status: 'launch_failed', launchOutcome: 'failed', launchVerified: false, productionRestorable: false, error: { code: failureCode, message: 'De PS5 launch faalde vóór stabiele executable-uitvoering.', details: launchFailureDetails(summary, raw) }, launchFailedAt: now() });
      return publicOperation(operation);
    }
    const observedPid = Number(snapshot?.process?.pid);
    const process = snapshot?.observed === true && Number.isSafeInteger(observedPid) && observedPid > 0 && snapshot.process && String(snapshot.process.titleId || snapshot.process.title_id || '').toUpperCase() === operation.titleId
      ? { pid: observedPid, name: String(snapshot.process.name || snapshot.process.comm || ''), titleId: operation.titleId }
      : null;
    const previous = operation.launchEvidence.process;
    if (!process && previous) {
      update(operation, { status: 'launch_failed', launchOutcome: 'failed', launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_PROCESS_EXITED_EARLY', message: 'Het verwachte title-proces verdween vóór de stabiliteitsgrens.', details: raw }, launchFailedAt: now() });
      return publicOperation(operation);
    }
    if (process && previous && (process.pid !== previous.pid || process.titleId !== previous.titleId)) {
      update(operation, { status: 'launch_failed', launchOutcome: 'failed', launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_PROCESS_EXITED_EARLY', message: 'Het verwachte title-proces herstartte vóór de stabiliteitsgrens.', details: raw }, launchFailedAt: now() });
      return publicOperation(operation);
    }
    if (process) {
      if (!previous) {
        operation.launchEvidence.process = process;
        operation.launchEvidence.firstObservedAt = now();
      }
      operation.launchEvidence.lastObservedAt = now();
      operation.launchEvidence.observationCount += 1;
      if (operation.launchEvidence.observationCount >= 2 && now() - operation.launchEvidence.firstObservedAt >= launchStabilityMs) {
        operation.launchEvidence.boundaries = {
          verifyImage: 'passed',
          pfsMount: 'passed',
          executable: 'reached',
          process: 'stable',
          basis: 'stable-exact-title-process',
        };
        update(operation, { status: 'launch_verified', launchOutcome: 'verified', launchVerified: true, productionRestorable: true, launchQualificationRequired: false, launchVerifiedAt: now(), error: null });
        return publicOperation(operation);
      }
    } else if (now() >= operation.launchDeadlineAt) {
      update(operation, { status: 'launch_failed', launchOutcome: 'failed', launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_EXECUTABLE_NOT_REACHED', message: 'Geen exact title-proces werd vóór de launch-timeout waargenomen.', details: raw }, launchFailedAt: now() });
      return publicOperation(operation);
    }
    update(operation, {});
    return publicOperation(operation);
  }

  return Object.freeze({ start, get: id => publicOperation(find(id)), list: () => operations.map(publicOperation), retainedLaunchEvidence, cancel, markPostScan, startLaunchQualification, pollLaunchQualification });
}

module.exports = { createPs5NativePackageInstallService };
