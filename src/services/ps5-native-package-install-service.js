'use strict';

// Either every byte was read back from the PS5, or (large packages) a sampled byte comparison with the
// locally proven package; see remote-package-digest.js.
function stagedProofAccepted(proof) {
  return proof?.algorithm === 'sha256' && proof.source === 'full-ftp-readback'
    || proof?.algorithm === 'sampled-compare' && proof.source === 'sampled-ftp-readback' && Number.isSafeInteger(proof.sampleCount) && proof.sampleCount >= 2;
}
const { L } = require('../core/localized-message');

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { reclassifyRetainedApplicationTransition } = require('./ps5-shellui-transition-observation');
const { writeDurableJson,readOperationBytes } = require('./durable-operation-json');
const {createJobExecutionLease}=require('./job-execution-lease');
const { INSTALL_TARGET_ROOTS, qualifyPs5InstallAbsence, qualifyPs5InstallPresence } = require('./ps5-install-target-evidence');
const { createPreparationReporter } = require('./ps5-install-preparation-progress');

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }

function assertInstallReady(readiness = {}) {
  if (readiness.ready === true) return;
  const blockers = [];
  const unavailable = readiness.installStrategy !== 'etahen-dpi-v2-url' && readiness.engine?.available === false;
  const unreachable = readiness.console?.reachable === false;
  if (unavailable) blockers.push(L('The package service is unavailable.', 'De pakketservice is niet beschikbaar.'));
  else if (unreachable) blockers.push(L('The PS5 installation service cannot be reached. FTP may still work. Keep the PS5 awake and check the installation service in the fixed setup.', 'De installatieservice op de PS5 is niet bereikbaar. FTP kan wel blijven werken. Laat de PS5 aan en controleer de installatieservice in de vaste setup.'));
  if (!unavailable && !unreachable && readiness.console?.ucredElevated === false) blockers.push(L('The PS5 service does not have the required permissions on this boot.', 'De PS5-service heeft op deze boot niet de vereiste rechten.'));
  if (!unavailable && !unreachable && readiness.console?.processMarkers?.kstuffActive === false) blockers.push(L('kstuff is not detected on this PS5 boot.', 'kstuff wordt op deze PS5-boot niet gedetecteerd.'));
  if (!unavailable && !unreachable && readiness.runtimeIdentity && readiness.runtimeIdentity.mutationAllowed !== true) {
    const status = ['unproven', 'stale', 'split'].includes(readiness.runtimeIdentity.status) ? readiness.runtimeIdentity.status : 'unproven';
    blockers.push(L(`The package engine and PS5 payload do not have a verified matching identity (${status}). Check the fixed setup before retrying.`, `De pakketengine en PS5-payload hebben geen geverifieerde overeenkomende identiteit (${status}). Controleer de vaste setup vóór een nieuwe poging.`));
  }
  if (readiness.dpiV2?.required && readiness.dpiV2.available !== true) blockers.push(L('The configured etaHEN installer service is not verified.', 'De ingestelde etaHEN-installatieservice is niet geverifieerd.'));
  if (!blockers.length) {
    const labels = { debugPackageRuntime: 'kstuff', kernelPatchReady: 'kernel', packageInstallerReady: 'installer', artifactReady: 'package', runtimeIdentityReady: 'runtime identity' };
    const failed = Object.entries(labels).filter(([key]) => readiness.capabilities?.[key] === false).map(([, label]) => label);
    blockers.push(L(`PS5 installation checks are not ready${failed.length ? ` (${failed.join(', ')})` : ''}. Check the PS5 connection and fixed setup, then retry.`, `De PS5-installatiecontroles zijn niet gereed${failed.length ? ` (${failed.join(', ')})` : ''}. Controleer de PS5-verbinding en vaste setup en probeer opnieuw.`));
  }
  // Only these fixed summaries cross the UI boundary; raw readiness can contain host paths.
  throw failure(blockers.slice(0, 4).join(' '), readiness.errorCode || 'PS5_PKG_INSTALL_PREFLIGHT', { blockers: blockers.slice(0, 4) });
}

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

function createPs5NativePackageInstallService({ provider, stager, getStagingTransport = () => 'ftp', verifyStagedArtifact, writeOperationState = writeDurableJson, stateFile, scanTarget, getContext = () => null, serializeConsole = action => action(), resolveQueuedPackage = null, queueConnectionReady = () => true, onPreparationProgress, removeStagedArtifact = null, pollMs = 2_000, launchStabilityMs = 10_000, launchTimeoutMs = 30_000, now = Date.now, logger = { info() {}, warn() {} } } = {}) {
  const preflightInstall = provider?.preflightInstall || provider?.preflight;
  const install = provider?.install || provider?.start;
  const installStatus = provider?.installStatus || provider?.status;
  if (!provider || typeof preflightInstall !== 'function' || typeof install !== 'function' || typeof installStatus !== 'function') throw new TypeError(L('A PS5 package installer provider is required.', 'Een PS5 package-installerprovider is vereist.'));
  const file = path.resolve(String(stateFile || ''));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let operations = [], startPending = false, startReservedSetId = null, disposed = false, ownerHeld = false, cleanupRunning = false;
  let queueTimer = null, queueRunning = false;
  const activeInstall = new Set(['preparing', 'staging', 'installing']);
  const activeLaunch = new Set(['launch_preflight_pending', 'launch_test_pending', 'launching']);
  const executionLease=createJobExecutionLease(file,{lockSuffix:'.installer.execution.lock'});
  const diskDigest=()=>{const bytes=readOperationBytes(file,{maxBytes:64*1024*1024});return bytes?crypto.createHash('sha256').update(bytes).digest('hex'):null;};
  let expectedDiskDigest, knownStoreStat = null;
  // Progress is persisted every half second; re-hashing the whole store each time cost more than the write.
  // An unchanged inode, size, mtime and ctime means nobody else wrote it, so the hash is only rechecked when those move.
  const storeStat=()=>{try{const s=fs.statSync(file);return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;}catch(error){if(error.code==='ENOENT')return 'missing';throw error;}};
  function assertStore(){if(disposed)throw failure(L('This installer instance was closed. Reload its retained operations.','Deze installerinstantie is gesloten. Herlaad de bewaarde operaties.'),'PS5_PKG_STORE_CLOSED');if(knownStoreStat!==null&&storeStat()===knownStoreStat)return;if(diskDigest()!==expectedDiskDigest)throw failure(L('Another worker changed the installation store. Reload before continuing.','Een andere worker wijzigde de installatieopslag. Herlaad voordat je doorgaat.'),'PS5_PKG_STORE_STALE');}
  function acquireOwner(){if(!ownerHeld){executionLease.acquire();ownerHeld=true;}try{assertStore();}catch(error){ownerHeld=false;executionLease.release();throw error;}}
  function releaseIdleOwner(){if(ownerHeld&&!startPending&&!queueRunning&&!cleanupRunning&&!operations.some(item=>activeInstall.has(item.status)||activeLaunch.has(item.status))){ownerHeld=false;executionLease.release();}}
  const plans = new Map();
  const targetScans = new Map();
  function sameInstallTarget(left, right) {
    if (!left || !right) return left === right;
    const profile = left.id || left.profileId;
    const host = String(left.host || '').trim().toLowerCase();
    return Boolean(profile && profile === (right.id || right.profileId) || host && host === String(right.host || '').trim().toLowerCase());
  }
  function unresolvedInstall(context) {
    return operations.find(item => item.status === 'interrupted' && sameInstallTarget(item.consoleContext ?? null, context)
      && item.components?.some(component => ['intent-recorded', 'outcome-unknown', 'accepted'].includes(component.submission?.state)));
  }
  function queueBarrier(context) {
    return operations.find(item => activeInstall.has(item.status) || activeLaunch.has(item.status)
      || (item.status === 'awaiting_post_scan' && sameInstallTarget(item.consoleContext ?? null, context))) || unresolvedInstall(context);
  }
  const queuedOperations = () => operations.filter(item => item.status === 'queued');
  function sameQueuedConsole(approvedContext, currentContext) {
    return JSON.stringify(approvedContext) === JSON.stringify(currentContext)
      || sameConsoleExceptConnection(approvedContext, currentContext, { allowSelectionChange: true });
  }
  function queuePauseReason(operation, context = getContext()) {
    if (!sameQueuedConsole(operation.consoleContext, context)) return 'console';
    return queueConnectionReady(context) ? null : 'connection';
  }
  const providerIdentity = readiness => crypto.createHash('sha256').update(JSON.stringify({ runtime: runtimeEvidence(readiness), identity: readiness.runtimeIdentity || null })).digest('hex');
  const executionIdentity = (packageSet, titleId) => JSON.stringify({ packageSetId: packageSet.id, titleId, components: [...packageSet.components].sort((a, b) => Number(a.order || 0) - Number(b.order || 0)).map(item => ({ id: item.componentId || item.id || item.type, type: item.type, order: item.order || 0, sha256: item.sha256, size: Number(item.size), contentId: item.contentId || item.metadata?.contentId?.value })) });
  function assertTargetIdentity({ titleId, packageSet }, readiness) {
    const title = String(titleId || '').trim().toUpperCase();
    const components = packageSet?.components || [];
    const agrees = item => String(item?.metadata?.titleId?.value || '').trim().toUpperCase() === title
      && [item.contentId, item.metadata?.contentId?.value].filter(Boolean).every(id => String(id).split('-')[1]?.split('_')[0] === title);
    const artifacts = readiness?.artifacts;
    if (!/^[A-Z]{4}\d{5}$/.test(title) || !components.length || components.some(item => !agrees(item))
        || (packageSet.manifest?.title?.titleId && packageSet.manifest.title.titleId !== title)
        || (readiness && (!Array.isArray(artifacts) || artifacts.length !== components.length
          || components.some(component => !artifacts.some(artifact => artifact.titleId === title
            && artifact.componentId === String(component.componentId || component.id || component.type)
            && artifact.sha256 === component.sha256 && Number(artifact.size) === Number(component.size)))))) {
      throw failure(L('The scanned title and exact package identities do not agree.', 'De gescande titel en exacte pakketidentiteiten komen niet overeen.'), 'PS5_PKG_TARGET_IDENTITY_MISMATCH');
    }
  }
  async function observeTargetAbsence(input, context, onProgress) {
    if (typeof scanTarget !== 'function') throw failure(L('A fresh complete target scan is required before installation.', 'Een verse volledige doelscan is vereist vóór installatie.'), 'PS5_PKG_TARGET_OBSERVER_REQUIRED');
    if (input.packageSet?.components?.length !== 1 || input.packageSet.components[0].type !== 'base') throw failure(L('This component transition needs a separately verified installation and recovery contract.', 'Deze componentovergang vereist een afzonderlijk geverifieerd installatie- en herstelcontract.'), 'PS5_PKG_TARGET_TRANSITION_UNPROVEN');
    assertTargetIdentity(input);
    const titleId = String(input.titleId || '').toUpperCase(), requestStartedAt = now();
    const scan = await scanTarget({ titleId, roots: [...INSTALL_TARGET_ROOTS], requestStartedAt, consoleContext: JSON.parse(JSON.stringify(context)), onProgress });
    assertContext({ consoleContext: context });
    const proof = qualifyPs5InstallAbsence(scan, { titleId, requestStartedAt, receivedAt: now(), requiredRoots: INSTALL_TARGET_ROOTS });
    for (const [id, completedAt] of targetScans) if (now() - completedAt > 305_000) targetScans.delete(id);
    if (targetScans.has(proof.scanId)) throw failure(L('The target scan was already used. A new console observation is required.', 'De doelscan is al gebruikt. Een nieuwe consolewaarneming is vereist.'), 'PS5_PKG_TARGET_SCAN_REPLAY');
    if (targetScans.size >= 1000) throw failure(L('Too many target scans are pending.', 'Er staan te veel doelscans open.'), 'PS5_PKG_TARGET_SCAN_LIMIT');
    targetScans.set(proof.scanId, proof.completedAt);
    return { ...proof,
      consoleContextSha256: crypto.createHash('sha256').update(JSON.stringify(context)).digest('hex'),
      executionIdentitySha256: crypto.createHash('sha256').update(executionIdentity(input.packageSet, titleId)).digest('hex') };
  }
  executionLease.acquire();
  try{expectedDiskDigest=diskDigest();}catch(error){executionLease.release();throw error;}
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
      if (['launch_test_pending', 'launching'].includes(item.status)) return { ...normalized, status: 'interrupted', launchOutcome: 'outcome_unknown', launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_LAUNCH_INTERRUPTED', message: L('The server restarted while the game was starting. The result is unknown, so Chimera does not start it again by itself.', 'De server herstartte tijdens launch qualification; de uitkomst is onbekend en de launch wordt niet automatisch herhaald.') }, updatedAt: now() };
      if (['preparing', 'staging', 'installing'].includes(item.status)) return { ...normalized, components: item.status === 'installing' ? item.components.map(component => component.status === 'installing' || component.submission?.state === 'intent-recorded' ? { ...component, submission: { ...component.submission, state: 'outcome-unknown' } } : component) : item.components, status: 'interrupted', interruptedFrom: item.status, error: { code: 'PS5_PKG_INSTALL_INTERRUPTED', message: 'De server herstartte tijdens de PS5-installatie. Bewaar de operatie en controleer providerhistoriek en console vóór een nieuwe aanvraag.' }, updatedAt: now() };
      return normalized;
    });
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      executionLease.release();if (error?.code === 'PS5_PKG_OPERATION_STATE_CORRUPT') throw error;
      throw failure('De bestaande PS5-operation state is onleesbaar; launchbudget wordt niet vrijgegeven.', 'PS5_PKG_OPERATION_STATE_CORRUPT', { cause: error?.code || error?.name || 'unknown' });
    }
  }
  const timers = new Map();
  function persist(){executionLease.acquire();try{assertStore();knownStoreStat=null;writeOperationState(file,operations);expectedDiskDigest=diskDigest();knownStoreStat=storeStat();}finally{executionLease.release();}}
  try{if(operations.length)persist();}finally{executionLease.release();}
  function publicOperation(operation) {
    if (!operation) throw failure('PS5 .pkg-installatie niet gevonden.', 'PS5_PKG_INSTALL_NOT_FOUND');
    const result = JSON.parse(JSON.stringify(operation));
    for (const component of result.components || []) delete component.source;
    delete result.queueIdentity;
    if (operation.status === 'queued') {
      result.queuePosition = queuedOperations().indexOf(operation) + 1;
      const barrier = queueBarrier(operation.consoleContext);
      if (barrier) result.queueBlockedBy = barrier.id;
      result.queueNeedsReview = barrier?.status === 'interrupted';
      result.queuePauseReason = queuePauseReason(operation);
      result.queueDetail = result.queuePauseReason === 'console' ? L('Select the original PS5 profile to continue.', 'Selecteer het oorspronkelijke PS5-profiel om verder te gaan.')
        : result.queuePauseReason === 'connection' ? L('Waiting for a connection to the selected PS5.', 'Wacht op verbinding met de geselecteerde PS5.')
          : result.queueNeedsReview ? L('Check the interrupted installation in the Action Center to continue.', 'Controleer de onderbroken installatie in het Actiecentrum om verder te gaan.')
            : L(`Position ${result.queuePosition} in the installation queue`, `Plaats ${result.queuePosition} in de installatiewachtrij`);
    }
    // Current providers prove title/process presence, not the installed artifact's identity.
    // Keep historical records intact, but never turn their old booleans into authority.
    result.installedContentVerified = false;
    result.productionRestorable = false;
    result.restoreQualification = 'installed-content-unproven';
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
        productionRestorable: false,
        restoreQualification: 'installed-content-unproven',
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
  function update(operation, fields) { Object.assign(operation, fields, { updatedAt: now() }); persist();releaseIdleOwner();scheduleQueue(); }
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
  function assertContext(operation) {
    assertStore();
    if (JSON.stringify(operation.consoleContext ?? null) !== JSON.stringify(getContext())) throw failure(L('Console selection changed; the retained installation cannot continue on another console.', 'De consoleselectie is gewijzigd; de bewaarde installatie kan niet op een andere console doorgaan.'), 'PS5_PKG_CONSOLE_CONTEXT_CHANGED');
  }
  function newLaunchContext(operation) {
    const current = structuredClone(getContext());
    const historical = operation.consoleContext ?? null;
    if (JSON.stringify(historical) === JSON.stringify(current)) return current;
    // A completed installation outlives an FTP session. Only a new, exact-confirmed
    // launch may capture a new connection epoch. FTP ports belong to that transport,
    // not the title identity; a changed port additionally requires fresh native
    // app.db/AppInst registration below. Target and selection fields stay bound.
    const bound = context => context && typeof context.id === 'string' && context.id.trim()
      && Number.isSafeInteger(context.revision) && context.revision >= 0
      && typeof context.host === 'string' && context.host.trim()
      && Number.isInteger(context.ftpPort) && context.ftpPort > 0 && context.ftpPort <= 65535
      && typeof context.engineOrigin === 'string' && context.engineOrigin.trim()
      && Number.isSafeInteger(context.connectionRevision) && context.connectionRevision >= 0;
    const durable = context => { const { connectionRevision, ftpPort, ...rest } = context; return rest; };
    const changedFields = [...new Set([...Object.keys(historical || {}), ...Object.keys(current || {})])]
      .filter(key => key !== 'connectionRevision' && JSON.stringify(historical?.[key]) !== JSON.stringify(current?.[key]));
    const portChangedWithoutReconnect = historical?.ftpPort !== current?.ftpPort
      && historical?.connectionRevision === current?.connectionRevision;
    if (!bound(historical) || !bound(current) || portChangedWithoutReconnect || JSON.stringify(durable(historical)) !== JSON.stringify(durable(current))) {
      const labels = {
        id: L('console profile', 'consoleprofiel'), revision: L('console selection', 'consoleselectie'),
        host: L('console address', 'consoleadres'), ftpPort: L('FTP port', 'FTP-poort'),
        engineOrigin: L('package helper', 'packagehelper'),
      };
      const changed = [...new Set(changedFields.map(key => labels[key] || L('other console settings', 'andere console-instellingen')))];
      const incomplete = !bound(historical) || !bound(current);
      const reason = incomplete
        ? L('The saved or current console binding is incomplete.', 'De bewaarde of huidige consolebinding is onvolledig.')
        : L(`Changed console binding: ${changed.join(', ')}.`, `Gewijzigde consolebinding: ${changed.join(', ')}.`);
      throw failure(L(`${reason} The game was not started; reconcile this installation before launching.`, `${reason} Het spel is niet gestart; controleer de binding van deze installatie vóór het starten.`), 'PS5_PKG_CONSOLE_CONTEXT_CHANGED', { changedFields, incompleteBinding: incomplete });
    }
    return current;
  }
  // 2026-11-14 live: the upload of a package of many gigabytes ran inside the console queue, so every
  // other console read (trophies, scans, the storage list, even Disconnect) waited for it without a
  // word. The upload now runs before the queue is entered, on its own connection (ps5-package-stager);
  // only the checks and the install request that follow it are serialized.
  async function startCurrent(operation) {
    const staged = await stageCurrent(operation);
    return serializeConsole(() => submitCurrent(operation, staged));
  }
  async function startCurrentBound(operation) { return submitCurrent(operation, await stageCurrent(operation)); }
  async function stageCurrent(operation) {
    assertContext(operation);
    const component = operation.components[operation.currentIndex];
    const directUrl = operation.runtimeEvidence?.installStrategy === 'etahen-dpi-v2-url';
    let staged = { stagedPath: null };
    if (!directUrl) {
      if (typeof stager !== 'function') throw failure('De beveiligde PS5 .pkg-stager is niet beschikbaar.', 'PS5_PKG_STAGER');
      // Both stagers write to this exact path. Recording it before the upload starts lets the cleanup
      // find a partial copy even when a Chimera restart cuts the upload off.
      const contentId = String(component.source?.contentId || component.source?.metadata?.contentId?.value || '');
      if (/^[A-Za-z0-9_-]{1,64}$/.test(contentId) && /^[a-f0-9-]{36}$/.test(operation.id)) component.stagedPath = `/user/data/ps5upload/pkg_library/${operation.id}/${contentId}.pkg`;
      const stagingTransport = getStagingTransport();
      component.status = 'staging'; update(operation, { status: 'staging', stagingTransport, preparationPhase: null, currentSessionId: null });
      let lastProgressPersistedAt = 0;
      try {
        staged = await stager({ component: component.source, operationId: operation.id, stagingTransport, onProgress: progress => {
          const phaseChanged = component.stagingProgress?.phase !== progress?.phase;
          component.stagingProgress = progress;
          const progressAt = now();
          if (phaseChanged || progressAt - lastProgressPersistedAt >= 500 || Number(progress?.percent || 0) >= 100) { lastProgressPersistedAt = progressAt; update(operation, {}); }
        } });
      } catch (error) {
        // A stager that sent part of the package names where; the staging cleanup then removes it.
        const partial = String(error?.details?.stagedPath || '');
        if (partial.startsWith(`/user/data/ps5upload/pkg_library/${operation.id}/`)) component.stagedPath = partial;
        throw error;
      }
    } else {
      component.status = 'pending'; update(operation, { status: 'preparing', currentSessionId: null });
    }
    return staged;
  }
  async function submitCurrent(operation, staged) {
    const component = operation.components[operation.currentIndex];
    const directUrl = operation.runtimeEvidence?.installStrategy === 'etahen-dpi-v2-url';
    if (operation.status === 'cancelled') return;
    assertContext(operation);
    component.stagedPath = staged.stagedPath ? String(staged.stagedPath) : null; component.stagedAt = directUrl ? null : now();
    if (!directUrl) {
      if (typeof verifyStagedArtifact !== 'function') throw failure(L('Full remote package verification is required before installation.', 'Volledige remote pakketcontrole is vereist vóór installatie.'), 'PS5_PKG_STAGED_VERIFIER_REQUIRED');
      component.stagingProgress = null;
      update(operation, { preparationPhase: 'remote_verification' });
      const proof = await verifyStagedArtifact({ component: component.source, stagedPath: component.stagedPath, onProgress: progress => { assertContext(operation); component.stagingProgress = progress; operation.updatedAt = now(); } });
      assertContext(operation);
      if (proof?.sha256 !== component.sha256 || proof.size !== Number(component.size) || !stagedProofAccepted(proof)) throw failure(L('The remote package does not match the approved bytes.', 'Het remote pakket komt niet overeen met de goedgekeurde bytes.'), 'PS5_PKG_STAGED_HASH_MISMATCH');
      component.stagedVerification = { ...proof, observedAt: now() };
    }
    update(operation, { preparationPhase: 'provider_preflight' });
    const currentProvider = await preflightInstall.call(provider, { components: operation.components.map(item => item.source), onProgress: progress => {
      if (progress.phase !== 'hash' || !Number.isSafeInteger(progress.bytesRead) || !Number.isSafeInteger(progress.totalBytes)
        || progress.bytesRead < 0 || progress.bytesRead > progress.totalBytes || progress.totalBytes <= 0) return;
      component.preparationProgress = { transferred: progress.bytesRead, total: progress.totalBytes };
      operation.updatedAt = now();
    } });
    assertContext(operation);
    if (!currentProvider.ready || providerIdentity(currentProvider) !== operation.providerBinding.identitySha256) throw failure(L('The approved provider changed during staging; review a fresh plan.', 'De goedgekeurde provider wijzigde tijdens staging; controleer een nieuw plan.'), 'PS5_PKG_PROVIDER_CHANGED');
    assertTargetIdentity({ titleId: operation.titleId, packageSet: { components: operation.components.map(item => item.source) } }, currentProvider);
    component.preparationProgress = null;
    update(operation, { preparationPhase: 'target_scan' });
    let lastTargetProgressAt = 0;
    const targetEvidence = await observeTargetAbsence({ titleId: operation.titleId, packageSet: { id: operation.packageSetId, components: operation.components.map(item => item.source) } }, operation.consoleContext, progress => {
      component.preparationProgress = Object.fromEntries(['rootIndex', 'rootCount', 'items'].filter(key => Number.isSafeInteger(progress[key]) && progress[key] >= 0).map(key => [key, progress[key]]));
      if (now() - lastTargetProgressAt >= 500) { lastTargetProgressAt = now(); update(operation, {}); }
    });
    (operation.targetEvidence.submissions ||= []).push(targetEvidence);

    component.submission = { state: 'intent-recorded', committedAt: now() };
    update(operation, { status: 'installing', preparationPhase: 'submitting' });
    let result;
    try {
      result = await install.call(provider, { component: component.source, stagedPath: component.stagedPath, operationId: operation.id, expectedStrategy: operation.providerBinding.strategy });
      assertContext(operation);
    } catch (error) {
      component.submission.state = 'outcome-unknown';
      throw failure(L('Installation delivery is unknown. Reconcile this retained operation before submitting again.', 'De aflevering van de installatie is onbekend. Controleer deze bewaarde operatie vóór een nieuwe aanvraag.'), 'PS5_PKG_SUBMISSION_UNKNOWN', { cause: error.code || error.name });
    }
    component.submission = { ...component.submission, state: result.status === 'rejected' ? 'rejected' : 'accepted', observedAt: now() };
    Object.assign(component, { status: result.status, sessionId: result.sessionId, startedAt: now(), errCode: result.errCode, errMessage: result.errMessage || null, route: result.route || null, acceptedUnverified: result.acceptedUnverified === true, providerVerified: result.providerVerified === true, providerEvidence: result.providerEvidence || null, installed: false });
    if (result.status === 'accepted_unverified') {
      if (operation.components.length > 1) throw failure(L('Provider acceptance cannot complete an ordered multi-component installation.', 'Aanvaarding door de provider bewijst geen voltooide installatie van meerdere componenten.'), 'PS5_PKG_COMPONENT_POST_SCAN_REQUIRED');
      component.completedAt = now();
      update(operation, { status: 'awaiting_post_scan', preparationPhase: null, currentSessionId: null, providerCompletedAt: now(), installed: false, postScanRequired: true });
      logger.info('[PS5 FPKG] DPI-aanvaarding wacht op onafhankelijke post-scan', { operationId: operation.id, packageSetId: operation.packageSetId, route: result.route || null });
      return;
    }
    if (result.status !== 'installing') throw failure(result.errMessage || 'De PS5 wees de .pkg-installatie af.', 'PS5_PKG_INSTALL_REJECTED', result);
    update(operation, { status: 'installing', preparationPhase: null, currentSessionId: result.sessionId, installed: false, postScanRequired: true });
    schedule(operation);
  }
  function poll(operation) { return serializeConsole(() => pollBound(operation)); }
  async function pollBound(operation, reconciliation = false) {
    if (operation.status !== 'installing' && !(reconciliation && operation.status === 'interrupted')) return;
    try {
      assertContext(operation);
      const component = operation.components[operation.currentIndex];
      const snapshot = await installStatus.call(provider, { sessionId: component.sessionId });
      assertContext(operation);
      if((reconciliation||snapshot.sessionId!=null)&&snapshot.sessionId!==component.sessionId)throw failure(L('The provider response does not match the retained installation session.','Het providerantwoord komt niet overeen met de bewaarde installatiesessie.'),'PS5_PKG_RECONCILIATION_SESSION');
      Object.assign(component, { phase: snapshot.phase, reportedPhase: snapshot.reportedPhase, downloaded: snapshot.downloaded, total: snapshot.total, installedBytes: snapshot.installedBytes, launchable: snapshot.launchable, providerVerified: snapshot.providerVerified, acceptedUnverified: snapshot.acceptedUnverified, stalled: snapshot.stalled, errCode: snapshot.errCode, primaryError: Number.isInteger(snapshot.primaryError) ? snapshot.primaryError : null, errMessage: snapshot.errMessage || null, terminalReason: snapshot.terminalReason || null, route: snapshot.route || null, registerPath: snapshot.registerPath || null, appInstError: snapshot.appInstError || 0, shellUiError: snapshot.shellUiError || 0, intdebugAvailable: snapshot.intdebugAvailable === true, kernelRw: snapshot.kernelRw === true, installed: false });
      if (snapshot.providerVerified === true && snapshot.phase === 'done') {
        component.status = 'provider_verified'; component.completedAt = now();
        if (operation.currentIndex + 1 < operation.components.length) {
          operation.currentIndex += 1; update(operation, { currentSessionId: null }); await startCurrentBound(operation); return;
        }
        update(operation, { status: 'awaiting_post_scan', currentSessionId: null, providerCompletedAt: now(), installed: false, postScanRequired: true });
        logger.info('[PS5 FPKG] alle componenten provider-geverifieerd', { operationId: operation.id, packageSetId: operation.packageSetId });
        return;
      }
      // The console accepted and finished the install without any error, but the provider cannot prove
      // completion itself (e.g. the ShellUI route). Only the independent post-install scan decides.
      const acceptedClean = snapshot.phase === 'done' && snapshot.providerVerified !== true && snapshot.acceptedUnverified === true
        && !snapshot.stalled && !snapshot.cancelled && !snapshot.terminalReason && !Number(snapshot.errCode || 0) && !Number(snapshot.primaryError || 0);
      if (acceptedClean && operation.components.length === 1) {
        component.status = 'accepted_unverified'; component.completedAt = now();
        component.submission = { ...component.submission, state: 'accepted', observedAt: now() };
        update(operation, { status: 'awaiting_post_scan', currentSessionId: null, providerCompletedAt: now(), installed: false, postScanRequired: true, error: null });
        logger.info('[PS5 FPKG] aanvaard zonder providerbewijs; onafhankelijke scan vereist', { operationId: operation.id, packageSetId: operation.packageSetId });
        return;
      }
      if (snapshot.phase === 'error' || snapshot.cancelled || snapshot.stalled || (snapshot.phase === 'done' && !snapshot.providerVerified)) {
        const rejected = ['sony-appinst-rejected', 'shellui-rpc-failed'].includes(snapshot.terminalReason);
        const cancelled=snapshot.cancelled===true;component.status=cancelled?'cancelled':rejected?'rejected':'outcome-unknown';component.submission={...component.submission,state:cancelled?'cancelled':rejected?'rejected':'outcome-unknown',observedAt:now()};
        update(operation, { status: cancelled ? 'cancelled' : rejected ? 'blocked' : 'interrupted', error: { code: rejected ? 'PS5_PKG_INSTALL_REJECTED' : 'PS5_PKG_INSTALL_UNVERIFIED', message: snapshot.errMessage || snapshot.detail || 'PS5Upload kon de installatie niet sluitend verifiëren.', terminalReason: snapshot.terminalReason || null, route: snapshot.route || null, appInstError: snapshot.appInstError || 0, shellUiError: snapshot.shellUiError || 0, intdebugAvailable: snapshot.intdebugAvailable === true, kernelRw: snapshot.kernelRw === true, acceptedUnverified: snapshot.acceptedUnverified, launchable: snapshot.launchable }, installed: false });
        if (cancelled || rejected) scheduleStagingCleanup();
        return;
      }
      update(operation, {status:'installing',error:null}); schedule(operation);
    } catch (error) {
      const component = operation.components[operation.currentIndex];
      if (component) component.submission = { ...component.submission, state: 'outcome-unknown' };
      update(operation, { status: 'interrupted', error: { code: error.code || 'PS5_PKG_INSTALL_STATUS', message: error.message }, installed: false });
      logger.warn('[PS5 FPKG] installatiestatus geblokkeerd', { operationId: operation.id, error: error.message });
      if(reconciliation)throw error;
    }
  }
  function plan(input = {}) {
    input = JSON.parse(JSON.stringify(input));
    const context = JSON.parse(JSON.stringify(getContext())), identity = executionIdentity(input.packageSet, input.titleId);
    if (input.deferIfBusy === true && (startPending || queueRunning || queueBarrier(context) || queuedOperations().length)) {
      assertContext({ consoleContext: context });
      assertTargetIdentity(input);
      return Promise.resolve(savePlan({ context, identity, deferred: true }));
    }
    const report = createPreparationReporter({ requestId: input.requestId, context, titleId: input.titleId, packageSetId: input.packageSet.id, emit: onPreparationProgress, now });
    report({ phase: 'queued' });
    return serializeConsole(async () => {
      assertContext({ consoleContext: context });
      report({ phase: 'consoleScan' });
      const targetEvidence = await observeTargetAbsence(input, context, report);
      const readiness = await preflightInstall.call(provider, { components: JSON.parse(identity).components.map(item => input.packageSet.components.find(component => String(component.componentId || component.id || component.type) === String(item.id))), onProgress: report });
      assertTargetIdentity(input, readiness);
      if (readiness.installStrategy === 'etahen-dpi-v2-url' && input.packageSet.components.length > 1) Object.assign(readiness, { ready: false, errorCode: 'PS5_PKG_COMPONENT_POST_SCAN_REQUIRED' });
      assertContext({ consoleContext: context });
      assertInstallReady(readiness);
      return savePlan({ context, identity, readiness, targetEvidence });
    });
  }
  function savePlan({ context, identity, readiness = null, targetEvidence = null, deferred = false }) {
    for (const [key, value] of plans) if (value.expiresAt <= now() || value.consumed) plans.delete(key);
    if (plans.size >= 100) throw failure(L('Too many outstanding installation plans.', 'Er staan te veel installatieplannen open.'), 'PS5_PKG_PLAN_LIMIT');
    const planToken = crypto.randomUUID(), expiresAt = now() + 15 * 60 * 1000;
    plans.set(planToken, { context, identity, fingerprint: readiness ? providerIdentity(readiness) : null, expiresAt, consumed: false, targetEvidence });
    return { planToken, planIdentitySha256: crypto.createHash('sha256').update(planToken).digest('hex'), expiresAt, readiness, deferred, consoleContext: context, targetEvidence, automaticFallback: false, automaticReplay: false };
  }
  function start(input = {}) {
    input = JSON.parse(JSON.stringify(input));
    const context = JSON.parse(JSON.stringify(getContext()));
    if (startPending) return Promise.reject(failure(L('An installation preflight is already reserved.', 'Er is al een installatiepreflight gereserveerd.'), 'PS5_PKG_INSTALL_BUSY'));
    try{acquireOwner();}catch(error){return Promise.reject(error);}
    startPending = true; startReservedSetId = Number(input.packageSet?.id) || null;
    return Promise.resolve().then(() => serializeConsole(() => startBound(input, context))).finally(() => { startPending = false; startReservedSetId = null;releaseIdleOwner();scheduleQueue(); });
  }
  function orderedInstallComponents(packageSet) {
    if (!packageSet || !Array.isArray(packageSet.components) || !packageSet.components.length) throw failure('Een niet-lege PS5 FIH-packageset is vereist.', 'PS5_PKG_INSTALL_SET');
    const ordered = JSON.parse(JSON.stringify(packageSet.components)).sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    if (!hasCompletePackageIdentityInputs(ordered) || new Set(ordered.map(item => String(item.componentId || item.id || item.type))).size !== ordered.length) throw failure(L('The exact ordered component identities are invalid or duplicated.', 'De exacte geordende componentidentiteiten zijn ongeldig of dubbel.'), 'PS5_PKG_INSTALL_SET');
    const rank = { base: 0, update: 1, dlc: 2, 'data-dlc': 2, unknown: 3 };
    if (ordered.some((item, index) => !Number.isSafeInteger(Number(item.order || 0)) || index > 0 && rank[item.type] < rank[ordered[index - 1].type]) || ordered.filter(item => item.type === 'base').length > 1) throw failure(L('Install components must retain base, update and DLC order.', 'De installatievolgorde moet basis, update en DLC behouden.'), 'PS5_PKG_COMPONENT_ORDER');
    return ordered;
  }
  function approvePlan(planToken, identity, context) {
    const approved = plans.get(planToken);
    if (!approved || approved.consumed || approved.expiresAt <= now() || approved.identity !== identity || JSON.stringify(approved.context) !== JSON.stringify(context)) throw failure(L('The approved install plan expired, changed or was already consumed.', 'Het goedgekeurde installatieplan is verlopen, gewijzigd of al gebruikt.'), 'PS5_PKG_PLAN_CHANGED');
    return approved;
  }
  function createOperation({ packageSet, titleId, ordered, context, approved, tokenSha256, status }) {
    const createdAt = now();
    const normalizedTitleId = String(titleId || '').toUpperCase();
    if (!/^[A-Z]{4}\d{5}$/.test(normalizedTitleId)) throw failure('De PS5 restore mist een geldige title-ID.', 'PS5_FPKG_IDENTITY_INVALID');
    const identity = packageIdentity(ordered);
    return { id: crypto.randomUUID(), packageSetId: Number(packageSet.id), titleId: normalizedTitleId, packageIdentity: identity, packageIdentitySha256: crypto.createHash('sha256').update(identity).digest('hex'), status,
      approvedPlan: approved ? { tokenSha256, consumedAt: createdAt, providerIdentitySha256: approved.fingerprint } : null,
      consoleContext: context, orderedPackageIdentitySha256: crypto.createHash('sha256').update(JSON.stringify(ordered.map(item => [item.type, item.componentId || item.id || item.type, item.sha256, Number(item.size)]))).digest('hex'),
      automaticReplay: false, automaticFallback: false, currentIndex: 0, currentSessionId: null, installed: false, installedContentVerified: false, launchVerified: false, productionRestorable: false, postScanRequired: true, createdAt, updatedAt: createdAt,
      targetEvidence: { plan: approved?.targetEvidence || null, apply: null, submissions: [] },
      components: ordered.map((component, index) => ({ componentId: String(component.componentId || component.id || component.type), type: component.type, order: index, sha256: component.sha256, size: Number(component.size || 0), status: 'pending', installed: false, source: component })) };
  }
  function enqueue({ packageSet, titleId, planToken } = {}) {
    acquireOwner();
    try {
      const context = structuredClone(getContext());
      const ordered = orderedInstallComponents(packageSet);
      assertTargetIdentity({ packageSet, titleId });
      const identity = executionIdentity(packageSet, titleId);
      const queueIdentity = crypto.createHash('sha256').update(identity).digest('hex');
      const tokenSha256 = typeof planToken === 'string' ? crypto.createHash('sha256').update(planToken).digest('hex') : null;
      const replay = tokenSha256 && operations.find(item => item.approvedPlan?.tokenSha256 === tokenSha256 && item.queueIdentity === queueIdentity && JSON.stringify(item.consoleContext) === JSON.stringify(context));
      if (replay) return publicOperation(replay);
      const approved = approvePlan(planToken, identity, context);
      const existingQueued = queuedOperations().find(item => item.queueIdentity === queueIdentity && sameQueuedConsole(item.consoleContext, context));
      if (existingQueued) {
        approved.consumed = true;
        return publicOperation(existingQueued);
      }
      if (queuedOperations().length >= 100) throw failure(L('The installation queue is full.', 'De installatiewachtrij is vol.'), 'PS5_PKG_QUEUE_LIMIT');
      const operation = createOperation({ packageSet, titleId, ordered, context, approved, tokenSha256, status: 'queued' });
      operation.queueIdentity = queueIdentity;
      operations.push(operation);
      try { persist(); } catch (error) { operations.pop(); throw error; }
      approved.consumed = true;
      return publicOperation(operation);
    } finally { releaseIdleOwner(); scheduleQueue(); }
  }
  async function startBound({ packageSet, titleId, planToken } = {}, context) {
    assertContext({ consoleContext: context });
    const approved = planToken ? approvePlan(planToken, executionIdentity(packageSet, titleId), context) : null;
    const barrier = queueBarrier(context);
    if (queuedOperations().length || queueRunning || barrier && barrier.status !== 'interrupted') throw failure('Er loopt al een PS5 .pkg-installatie.', 'PS5_PKG_INSTALL_BUSY');
    const ordered = orderedInstallComponents(packageSet);
    if (approved) approved.consumed = true;
    const unresolved = unresolvedInstall(context);
    if (unresolved) throw failure(L('Reconcile the existing unknown submission before repeating this package set.', 'Controleer de bestaande aanvraag met onbekende uitkomst vóór een nieuwe installatie op deze console.'), 'PS5_PKG_RECONCILIATION_REQUIRED', { operationId: unresolved.id });
    const operation = createOperation({ packageSet, titleId, ordered, context, approved, tokenSha256: approved ? crypto.createHash('sha256').update(planToken).digest('hex') : null, status: 'preparing' });
    Object.assign(operation, await prepareInstall(operation, packageSet));
    operations.push(operation); persist();
    beginInstall(operation);
    return publicOperation(operation);
  }
  async function prepareInstall(operation, packageSet) {
    const { titleId, consoleContext: context, approvedPlan } = operation;
    const ordered = operation.components.map(item => item.source);
    const readiness = await preflightInstall.call(provider, { components: ordered });
    assertContext({ consoleContext: context });
    assertInstallReady(readiness);
    if (approvedPlan?.providerIdentitySha256 && approvedPlan.providerIdentitySha256 !== providerIdentity(readiness)) throw failure(L('The approved provider identity changed; review a fresh plan.', 'De goedgekeurde provideridentiteit is gewijzigd; controleer een nieuw plan.'), 'PS5_PKG_PROVIDER_CHANGED');
    if (readiness.installStrategy === 'etahen-dpi-v2-url' && ordered.length > 1) throw failure(L('This accepted-only provider requires a separate verified post-scan per component.', 'Deze provider vereist een afzonderlijke geverifieerde nascan per component.'), 'PS5_PKG_COMPONENT_POST_SCAN_REQUIRED');
    assertTargetIdentity({ packageSet, titleId }, readiness);
    const targetEvidence = await observeTargetAbsence({ packageSet, titleId }, context);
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
    return {
      providerBinding: { identitySha256: providerIdentity(readiness), strategy: evidence.installStrategy === 'primary-then-deferred-dpi-v1' ? 'ps5upload-appinst-v1' : evidence.installStrategy,
        providerId: evidence.installStrategy === 'etahen-dpi-v2-url' ? 'etahen-dpi-v2' : 'ps5upload', runtimeFingerprint: fingerprint },
      runtimeFingerprint: fingerprint, runtimeEvidence: evidence, targetEvidence: { ...operation.targetEvidence, apply: targetEvidence },
    };
  }
  function beginInstall(operation) {
    void startCurrent(operation).catch(error => {
      const component = operation.components[operation.currentIndex];
      if (component && ['pending', 'staging'].includes(component.status)) component.status = 'blocked';
      const details = error.details && typeof error.details === 'object' ? error.details : null;
      const rejected = error.code === 'PS5_PKG_INSTALL_REJECTED';
      const requiresReconciliation = component?.submission && component.submission.state !== 'rejected';
      if (requiresReconciliation) component.submission.state = 'outcome-unknown';
      try { update(operation, { status: requiresReconciliation || error.code === 'PS5_PKG_SUBMISSION_UNKNOWN' ? 'interrupted' : 'blocked', error: {
        code: error.code || 'PS5_PKG_INSTALL_START', message: error.message, details,
        terminalReason: rejected ? (details?.terminalReason || null) : null,
        route: rejected ? (details?.route || null) : null,
        appInstError: rejected ? (Number(details?.appInstError || details?.errCode || 0) >>> 0) : 0,
        shellUiError: rejected ? (Number(details?.shellUiError || 0) >>> 0) : 0,
      }, installed: false }); } catch (receiptError) {
        // The durable pre-dispatch intent remains on disk; retain the reservation in memory too.
        Object.assign(operation,{status:'interrupted',installed:false,receiptError:{code:receiptError.code || 'PS5_PKG_RECEIPT_FAILED'}});
      }
      logger.warn('[PS5 FPKG] installatiestart geblokkeerd', { operationId: operation.id, error: error.message });
      scheduleStagingCleanup();
    });
  }
  function scheduleQueue() {
    if (disposed || queueTimer || queueRunning || startPending) return;
    const next = queuedOperations()[0];
    if (!next || queueBarrier(next.consoleContext) || queuePauseReason(next)) return;
    queueTimer = setTimeout(() => {
      if (disposed) return;
      void Promise.resolve().then(() => serializeConsole(() => {
        queueTimer = null;
        return runQueueHead();
      })).catch(error => {
        queueTimer = null;
        logger.warn('[PS5 FPKG] installation queue could not advance', { code: error.code || error.name });
      });
    }, 0);
    queueTimer.unref?.();
  }
  async function runQueueHead() {
    if (disposed || queueRunning || startPending) return;
    const operation = queuedOperations()[0];
    const context = structuredClone(getContext());
    if (!operation || queueBarrier(operation.consoleContext) || queuePauseReason(operation, context)) return;
    acquireOwner();
    queueRunning = true;
    try {
      const components = operation.components.map(item => item.source);
      let packageSet = { id: operation.packageSetId, components };
      if (resolveQueuedPackage) packageSet = resolveQueuedPackage(operation.titleId, operation.packageSetId, operation.components.map(item => item.componentId));
      const identity = crypto.createHash('sha256').update(executionIdentity(packageSet, operation.titleId)).digest('hex');
      const pathsMatch = components.every(item => packageSet.components.some(candidate => String(candidate.componentId || candidate.id || candidate.type) === String(item.componentId || item.id || item.type)
        && candidate.metadata?.absolutePath === item.metadata?.absolutePath));
      if (identity !== operation.queueIdentity || !pathsMatch) throw failure(L('The queued package changed. Select it again before installing.', 'Het pakket in de wachtrij is gewijzigd. Selecteer het opnieuw vóór installatie.'), 'PS5_PKG_QUEUE_PACKAGE_CHANGED');
      update(operation, { status: 'preparing', consoleContext: context });
      update(operation, await prepareInstall(operation, packageSet));
      beginInstall(operation);
    } catch (error) {
      update(operation, { status: 'blocked', installed: false, error: { code: error.code || 'PS5_PKG_INSTALL_START', message: error.message } });
    } finally {
      queueRunning = false;
      releaseIdleOwner();
      if (operation.status === 'blocked') scheduleQueue();
    }
  }
  function cancel(id) { return serializeConsole(async()=>{acquireOwner();try{return await cancelBound(id);}finally{releaseIdleOwner();}}); }
  async function cancelBound(id) {
    const operation=find(id);if(!operation)return publicOperation(operation);
    if (operation.status === 'queued') {
      update(operation, { status: 'cancelled', installed: false });
      scheduleQueue();
      return publicOperation(operation);
    }
    assertContext(operation);
    if(operation.status!=='installing'||!operation.currentSessionId)throw failure(L('Only an active installation session can be cancelled.','Alleen een actieve installatiesessie kan worden geannuleerd.'),'PS5_PKG_CANCEL_STATE');
    const sessionId=operation.currentSessionId;
    try{
      const result=await provider.cancel({sessionId});assertContext(operation);
      if(result?.cancelled!==true||result.sessionId!=null&&result.sessionId!==sessionId)throw failure(L('The provider did not confirm cancellation. Observation continues; do not submit another installation.','De provider bevestigde de annulering niet. De waarneming gaat door; vraag geen nieuwe installatie aan.'),'PS5_PKG_CANCEL_UNVERIFIED');
      const snapshot=await installStatus.call(provider,{sessionId});assertContext(operation);
      if(snapshot?.sessionId!==sessionId||snapshot.cancelled!==true)throw failure(L('Cancellation was requested but is not yet observed. Keep following this installation.','Annulering is aangevraagd maar nog niet waargenomen. Blijf deze installatie volgen.'),'PS5_PKG_CANCEL_UNVERIFIED');
      const component=operation.components[operation.currentIndex];component.status='cancelled';component.submission={...component.submission,state:'cancelled',observedAt:now()};
      update(operation,{status:'cancelled',currentSessionId:null,installed:false,sourcePackageDeleted:false,error:null,cancellation:{state:'observed',observedAt:now()}});scheduleStagingCleanup();
      const timer=timers.get(operation.id);if(timer)clearTimeout(timer);timers.delete(operation.id);return publicOperation(operation);
    }catch(error){
      operation.cancellation={state:'unverified',requestedAt:now(),code:error.code||'PS5_PKG_CANCEL_UNKNOWN'};
      if(error.code==='PS5_PKG_CONSOLE_CONTEXT_CHANGED'){const component=operation.components[operation.currentIndex];component.submission={...component.submission,state:'outcome-unknown'};update(operation,{status:'interrupted',installed:false});}
      else{update(operation,{});schedule(operation);}throw error;
    }
  }
  // A reconnect only raises connectionRevision; every other field still names the same console target.
  // The independent post-install scan only reads, so on the same console profile and host it may also
  // follow the FTP server to another port (one FTP payload died, another answers). Submissions never do.
  function sameConsoleExceptConnection(historical,current,{allowPortChange=false,allowSelectionChange=false}={}){
    if(!historical||!current)return false;
    const strip=({connectionRevision:_connection,revision,ftpPort,...rest})=>({ ...rest, ...(allowPortChange ? {} : { ftpPort }), ...(allowSelectionChange ? {} : { revision }) });
    const was=strip(historical),is=strip(current);
    const keys=[...new Set([...Object.keys(was),...Object.keys(is)])];return keys.every(key=>JSON.stringify(was[key])===JSON.stringify(is[key]));
  }
  function rebindReconnect(operation,options={}){
    const current=getContext();if(JSON.stringify(operation.consoleContext??null)===JSON.stringify(current))return;
    if(!sameConsoleExceptConnection(operation.consoleContext,current,options))return assertContext(operation);
    const rebinds=[...(operation.reconnectRebinds||[]),{from:operation.consoleContext.connectionRevision??null,to:current.connectionRevision??null,
      ...(operation.consoleContext.ftpPort!==current.ftpPort?{fromPort:operation.consoleContext.ftpPort??null,toPort:current.ftpPort??null}:{}),at:now()}].slice(-16);
    update(operation,{consoleContext:structuredClone(current),reconnectRebinds:rebinds});
  }
  function queueObservationRebind(operation) {
    return queuedOperations().some(item => sameInstallTarget(operation.consoleContext ?? null, item.consoleContext ?? null)) && queueConnectionReady(getContext());
  }
  // The provider instance that held the retained session is gone (PS5 or engine restarted), so that
  // session cannot be observed again. A fresh, complete, independent console scan settles what is on
  // the console. Nothing is submitted again and the package is never marked installed by this path.
  async function settleByScan(operation,reason='provider-instance-gone'){
    if(typeof scanTarget!=='function')throw failure(L('The independent target observer is unavailable.','De onafhankelijke doelobserver is niet beschikbaar.'),'PS5_PKG_TARGET_OBSERVER_REQUIRED');
    const requestStartedAt=now(),scan=await scanTarget({titleId:operation.titleId,roots:[...INSTALL_TARGET_ROOTS],requestStartedAt,consoleContext:structuredClone(operation.consoleContext)});
    assertContext(operation);const receivedAt=now(),component=operation.components[operation.currentIndex];
    let evidence,present;
    try{evidence=qualifyPs5InstallPresence(scan,{titleId:operation.titleId,requestStartedAt,receivedAt});present=true;}
    catch(error){if(error.code!=='PS5_PKG_POST_SCAN_NOT_OBSERVED')throw error;evidence=qualifyPs5InstallAbsence(scan,{titleId:operation.titleId,requestStartedAt,receivedAt,requiredRoots:[...INSTALL_TARGET_ROOTS]});present=false;}
    component.submission={...component.submission,state:present?'observed-present':'observed-absent',observedAt:receivedAt};
    component.status=present?'observed_present':'observed_absent';
    update(operation,{status:present?'reconciled_observed':'reconciled_absent',installed:false,installedContentVerified:false,launchVerified:false,productionRestorable:false,titleObserved:present,currentSessionId:null,error:null,
      evidence:boundedEvidence({...evidence,reconciliation:reason,previousError:operation.error||null})});
    scheduleStagingCleanup();
    return publicOperation(operation);
  }
  const sessionGone=error=>error?.code==='PS5_PKG_PROVIDER_HTTP'&&error.details?.status===404&&/no install session/i.test(String(error.details?.upstream||''));
  function reconcile(id){return serializeConsole(async()=>{
    acquireOwner();try{
    const operation=find(id);if(!operation||!['installing','interrupted'].includes(operation.status))throw failure(L('This installation has no retained session awaiting observation.','Deze installatie heeft geen bewaarde sessie die op waarneming wacht.'),'PS5_PKG_RECONCILIATION_STATE');rebindReconnect(operation, { allowSelectionChange: queueObservationRebind(operation) });
    const component=operation.components?.[operation.currentIndex];
    if(operation.components?.length!==1||component?.type!=='base')throw failure(L('This retained component transition needs a separately reviewed recovery contract. No new component will be submitted.','Deze bewaarde componentovergang vereist een afzonderlijk beoordeeld herstelcontract. Er wordt geen nieuw component aangevraagd.'),'PS5_PKG_RECONCILIATION_TRANSITION');
    if(!component?.sessionId||!operation.providerBinding?.identitySha256)throw failure(L('The unknown delivery has no proven provider session. Keep this operation; it cannot be replayed.','De onbekende aflevering heeft geen bewezen providersessie. Bewaar deze operatie; ze kan niet opnieuw worden aangevraagd.'),'PS5_PKG_RECONCILIATION_UNAVAILABLE');
    // Observation probes only the engine and console instance: the retained package is never re-hashed
    // or firmware-gated here, because nothing is submitted.
    const readiness=await preflightInstall.call(provider,{components:[]});assertContext(operation);
    const live=readiness.engine?.available===true&&readiness.console?.reachable===true;
    if(providerIdentity(readiness)!==operation.providerBinding.identitySha256){
      if(!live)throw failure(L('The PS5 package service is not reachable. The original submission remains unresolved.','De PS5-pakketservice is niet bereikbaar. De oorspronkelijke aanvraag blijft onopgelost.'),'PS5_PKG_RECONCILIATION_PROVIDER');
      return await settleByScan(operation);
    }
    if(readiness.engine?.available===false||readiness.console?.reachable===false)throw failure(L('The PS5 package service is not reachable. The original submission remains unresolved.','De PS5-pakketservice is niet bereikbaar. De oorspronkelijke aanvraag blijft onopgelost.'),'PS5_PKG_RECONCILIATION_PROVIDER');
    const timer=timers.get(operation.id);if(timer)clearTimeout(timer);timers.delete(operation.id);
    // The engine answers that it no longer knows this exact session (it restarted): the session can
    // never be observed again, so only the independent scan settles it. Any other failure stays unresolved.
    try{await pollBound(operation,true);}catch(error){if(!(live&&sessionGone(error)))throw error;return await settleByScan(operation,'provider-session-gone');}
    return publicOperation(operation);
    }finally{releaseIdleOwner();}
  });}
  // A staged .pkg on the console is only a delivery copy. Once the console scan proved the title
  // installed, or the operation ended before anything was submitted, nothing can reuse it: a new
  // attempt is a new operation with its own staging folder. Removing it is bookkeeping, never part of
  // the install verdict, so a failed removal is recorded and retried after the next post-scan.
  const STAGING_CLEANUP_STATES = new Set(['installed_observed', 'launch_test_pending', 'launch_verified', 'launch_failed', 'reconciled_observed', 'reconciled_absent', 'blocked', 'cancelled', 'interrupted']);
  function stagedCopyReleasable(operation) {
    // 'not_owned': a copy outside this operation's own folder (the older shared layout). The remover
    // refuses it by design, so asking again on every run only repeats the refusal.
    if (!STAGING_CLEANUP_STATES.has(operation.status) || ['removed', 'not_owned'].includes(operation.stagingCleanup?.state)) return false;
    if (!(operation.components || []).some(component => component.stagedPath)) return false;
    if (operation.error?.code === 'PS5UPLOAD_V12_JOB_NOT_STOPPED') return false;
    if (operation.interruptedFrom === 'staging' && operation.stagingTransport !== 'ftp') return false;
    // After a submission the console installer may still read the copy, unless the scan proved the
    // title installed or Sony refused the package outright.
    if (['blocked', 'cancelled', 'interrupted'].includes(operation.status)) return operation.components.every(component => !component.submission || component.submission.state === 'rejected'
      || (operation.status === 'cancelled' && component.submission.state === 'cancelled'));
    return true;
  }
  async function releaseStagedCopies() {
    if (typeof removeStagedArtifact !== 'function') return [];
    cleanupRunning = true;
    try {
      acquireOwner();
      return await releaseStagedCopiesBound();
    } finally {
      cleanupRunning = false;
      releaseIdleOwner();
    }
  }
  async function releaseStagedCopiesBound() {
    const results = [];
    for (const operation of operations.filter(stagedCopyReleasable)) {
      const context = getContext();
      if (!context?.id || !context.host || !sameConsoleExceptConnection(operation.consoleContext, context, { allowPortChange: true })) continue;
      let state = 'removed', reason = null, bytes = 0;
      for (const component of operation.components.filter(item => item.stagedPath)) {
        try {
          const assertCleanupTarget = () => assertContext({ consoleContext: context });
          assertCleanupTarget();
          const removed = await removeStagedArtifact({ stagedPath: component.stagedPath, operationId: operation.id }, { context, assertCleanupTarget });
          bytes += Number(removed?.bytes || 0);
        }
        catch (error) { state = error?.code === 'PS5_PKG_STAGING_CLEANUP_PATH' ? 'not_owned' : 'retained'; reason = String(error.code || error.message || 'remove-failed').slice(0, 120); }
      }
      operation.stagingCleanup = { state, reason, bytes, at: now(), attempts: Number(operation.stagingCleanup?.attempts || 0) + 1 };
      try { update(operation, {}); } catch (error) { logger.warn('[PS5 FPKG] staging cleanup receipt failed', { operationId: operation.id, error: error.code || error.message }); }
      if (state === 'removed') logger.info('[PS5 FPKG] staged package copy removed from the console', { operationId: operation.id, status: operation.status });
      else if (state === 'not_owned') logger.info('[PS5 FPKG] staged package copy is not in its own operation folder; left in place', { operationId: operation.id });
      else logger.warn('[PS5 FPKG] staged package copy kept on the console', { operationId: operation.id, reason });
      results.push({ operationId: operation.id, state, reason });
    }
    return results;
  }
  function scheduleStagingCleanup() {
    if (typeof removeStagedArtifact !== 'function') return;
    void Promise.resolve().then(() => serializeConsole(() => releaseStagedCopies())).catch(error => logger.warn('[PS5 FPKG] staging cleanup failed', { error: error.code || error.message }));
  }
  function verifyPostScan(id) {
    return serializeConsole(async () => {
      const operation = find(id); if (!operation || operation.status !== 'awaiting_post_scan') throw failure(L('This installation is not awaiting its independent scan.', 'Deze installatie wacht niet op haar onafhankelijke scan.'),'PS5_PKG_POST_SCAN_STATE');
      // A reconnect to the same console only raises connectionRevision; any other change still refuses.
      rebindReconnect(operation, { allowPortChange: true, allowSelectionChange: queueObservationRebind(operation) });
      if (typeof scanTarget !== 'function') throw failure(L('The independent target observer is unavailable.','De onafhankelijke doelobserver is niet beschikbaar.'),'PS5_PKG_TARGET_OBSERVER_REQUIRED');
      const requestStartedAt = now(), scan = await scanTarget({ titleId: operation.titleId, roots: [...INSTALL_TARGET_ROOTS], requestStartedAt, consoleContext: JSON.parse(JSON.stringify(operation.consoleContext)) });
      assertContext(operation);
      const proof = qualifyPs5InstallPresence(scan,{ titleId: operation.titleId, requestStartedAt, receivedAt: now(), providerCompletedAt: operation.providerCompletedAt, requiredRoots: INSTALL_TARGET_ROOTS });
      return markPostScan(id,{ source: 'post-install-console-scan', ...proof });
    });
  }
  function markPostScan(id, evidence) {
    const operation = find(id);
    if (operation) assertContext(operation);
    if (!operation || operation.status !== 'awaiting_post_scan') throw failure('Deze PS5 .pkg-installatie wacht niet op een post-scan.', 'PS5_PKG_POST_SCAN_STATE');
    update(operation, { status: 'installed_observed', installed: true, installedContentVerified: false, launchVerified: false, productionRestorable: false, launchQualificationRequired: true, postScanRequired: false, installedObservedAt: now(), evidence: boundedEvidence(evidence) });
    scheduleStagingCleanup();
    return publicOperation(operation);
  }

  function startLaunchQualification(id, input = {}) { return serializeConsole(async()=>{acquireOwner();try{return await startLaunchBound(id,input);}finally{releaseIdleOwner();}}); }
  async function startLaunchBound(id, input = {}) {
    const operation = find(id);
    if (!operation || operation.status !== 'installed_observed') throw failure('Deze PS5 restore is niet gereed voor launch qualification.', 'PS5_FPKG_LAUNCH_STATE');
    const launchContext = newLaunchContext(operation);
    if (Object.keys(input).some(key => !['confirmation'].includes(key))) throw failure('Launch qualification aanvaardt geen caller-selected host, pad, package of title.', 'PS5_FPKG_PROVIDER_INPUT');
    const confirmation = `LAUNCH VERIFY ${operation.titleId}`;
    if (String(input.confirmation || '') !== confirmation) throw failure(`Exacte bevestiging vereist: ${confirmation}`, 'PS5_FPKG_LAUNCH_CONFIRMATION');
    const currentIdentity = packageIdentity(operation.components || []);
    const currentIdentitySha256 = crypto.createHash('sha256').update(currentIdentity).digest('hex');
    if (currentIdentity !== operation.packageIdentity || currentIdentitySha256 !== operation.packageIdentitySha256) throw failure('De geregistreerde PS5 package-set identity is gewijzigd.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT');
    if (typeof provider.preflightLaunch !== 'function' || typeof provider.registerIfRequired !== 'function' || typeof provider.launch !== 'function' || typeof provider.observeLaunch !== 'function') throw failure('De vastgepinde runtimeprovider ondersteunt geen bewijsbare launch qualification.', 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY');
    update(operation, {
      status: 'launch_preflight_pending', launchOutcome: 'pending', launchVerified: false,
      productionRestorable: false, launchPreflightStartedAt: now(), error: null,
    });
    let readiness;
    try {
      readiness = await provider.preflightLaunch({ titleId: operation.titleId, components: operation.components.map(component => component.source) });
      assertContext({ consoleContext: launchContext });
    } catch (error) {
      const errorCode = /^[A-Z0-9_]{1,96}$/.test(String(error?.code || '')) ? String(error.code) : null;
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_PREFLIGHT_FAILED', message: 'De read-only launchpreflight faalde vóór de request-commit.', details: { providerCode: errorCode } } });
      throw error;
    }
    const missingCapabilities = LAUNCH_CAPABILITIES.filter(name => readiness?.capabilities?.[name] !== true);
    if (readiness?.ready !== true || missingCapabilities.length) {
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY', message: L('The check before starting found that your PS5 is not ready to start this game.', 'De read-only launchpreflight kwalificeerde de runtime niet.') } });
      throw failure('De PS5 fPKG-runtime is niet aantoonbaar launch-ready.', 'PS5_FPKG_LAUNCH_RUNTIME_NOT_READY', { missingCapabilities, readiness: boundedEvidence(readiness) });
    }
    let registration;
    try {
      const base = operation.components.find(component => component.type === 'base')?.source;
      registration = await provider.registerIfRequired({ titleId: operation.titleId, contentId: String(base?.contentId || base?.metadata?.contentId?.value || ''), installedObserved: true });
      assertContext({ consoleContext: launchContext });
    } catch (error) {
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_REGISTRATION_FAILED', message: 'Registratiecontrole faalde vóór de launchrequest-commit.' } });
      throw error;
    }
    const base = operation.components.find(component => component.type === 'base')?.source;
    const expectedContentId = String(base?.contentId || base?.metadata?.contentId?.value || '');
    const portChanged = operation.consoleContext?.ftpPort !== launchContext?.ftpPort;
    const nativePortReconciliation = registration?.readOnly === true
      && registration?.basis === 'shadowmount-appdb-appinst'
      && registration?.titleId === operation.titleId
      && expectedContentId && registration?.contentId === expectedContentId;
    if (registration?.registered !== true || (portChanged && !nativePortReconciliation)) {
      update(operation, { status: 'installed_observed', launchOutcome: null, launchPreflightStartedAt: null,
        error: { code: 'PS5_FPKG_LAUNCH_UNVERIFIED', message: L('Your PS5 has not confirmed that this package is installed.', 'De package-registratie is niet bewezen.') } });
      throw failure('De geïnstalleerde PS5 package is niet aantoonbaar geregistreerd.', 'PS5_FPKG_LAUNCH_UNVERIFIED', boundedEvidence(registration));
    }
    const startedAt = now();
    update(operation, {
      status: 'launch_test_pending', launchOutcome: 'pending', launchVerified: false, productionRestorable: false,
      launchStartedAt: startedAt, launchDeadlineAt: startedAt + launchTimeoutMs,
      launchEvidence: {
        schema: 'chimera.ps5-fpkg-launch-evidence.v2', titleId: operation.titleId,
        consoleContext: launchContext,
        packageIdentitySha256: operation.packageIdentitySha256,
        runtimeFingerprint: String(readiness.runtimeFingerprint || crypto.createHash('sha256').update(JSON.stringify(readiness)).digest('hex')),
        runtime: boundedEvidence(readiness), logWatermark: boundedEvidence(readiness.logWatermark), registration: boundedEvidence(registration), request: null,
        requestedAt: null, preflightCompletedAt: startedAt, firstObservedAt: null, observationCount: 0, process: null, rawEvidence: [],
      },
    });
    let request;
    try {
      request = await provider.launch({ titleId: operation.titleId, operationId: operation.id });
      assertContext({ consoleContext: launchContext });
    } catch (error) {
      const details = boundedEvidence({ code: error?.code || null, message: error?.message || 'launch request failed' });
      update(operation, {
        status: 'interrupted', launchOutcome: 'outcome_unknown', launchVerified: false, productionRestorable: false,
        error: { code: 'PS5_FPKG_LAUNCH_OUTCOME_UNKNOWN', message: L('Chimera could not tell whether the game started. It does not try again by itself.', 'De launchrequest kon niet eenduidig worden afgerond; de uitkomst is onbekend en wordt niet automatisch herhaald.'), details },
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

  function pollLaunchQualification(id) { return serializeConsole(() => pollLaunchBound(id)); }
  async function pollLaunchBound(id) {
    const operation = find(id);
    if (!operation || operation.status !== 'launching') throw failure('Deze PS5 restore wacht niet op launch-observatie.', 'PS5_FPKG_LAUNCH_STATE');
    const launchContext = { consoleContext: operation.launchEvidence?.consoleContext ?? operation.consoleContext };
    assertContext(launchContext);
    const snapshot = await provider.observeLaunch({ titleId: operation.titleId, logWatermark: operation.launchEvidence.logWatermark });
    assertContext(launchContext);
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
        update(operation, { status: 'launch_verified', launchOutcome: 'verified', launchVerified: true, installedContentVerified: false, productionRestorable: false, launchQualificationRequired: false, launchVerifiedAt: now(), error: null });
        return publicOperation(operation);
      }
    } else if (now() >= operation.launchDeadlineAt) {
      update(operation, { status: 'launch_failed', launchOutcome: 'failed', launchVerified: false, productionRestorable: false, error: { code: 'PS5_FPKG_EXECUTABLE_NOT_REACHED', message: L('The game did not start in time on your PS5.', 'Geen exact title-proces werd vóór de launch-timeout waargenomen.'), details: raw }, launchFailedAt: now() });
      return publicOperation(operation);
    }
    update(operation, {});
    return publicOperation(operation);
  }

  scheduleQueue();
  return Object.freeze({ artifactReservations: () => [...[...plans.values()].filter(item => !item.consumed && item.expiresAt > now()).map(item => ({ packageSetId: JSON.parse(item.identity).packageSetId, expiresAt: item.expiresAt })), ...(startReservedSetId ? [{ packageSetId: startReservedSetId, expiresAt: Number.MAX_SAFE_INTEGER }] : []), ...queuedOperations().map(item => ({ packageSetId: item.packageSetId, expiresAt: Number.MAX_SAFE_INTEGER }))], plan, start, enqueue, wakeQueue: scheduleQueue, get: id => {assertStore();return publicOperation(find(id));}, list: () => {assertStore();return operations.map(publicOperation);}, retainedLaunchEvidence, cancel, reconcile, dispose:()=>{disposed=true;clearTimeout(queueTimer);for(const timer of timers.values())clearTimeout(timer);timers.clear();if(ownerHeld){ownerHeld=false;executionLease.release();}}, markPostScan, verifyPostScan, releaseStagedCopies: () => serializeConsole(() => releaseStagedCopies()), startLaunchQualification, pollLaunchQualification });
}

module.exports = { createPs5NativePackageInstallService };
