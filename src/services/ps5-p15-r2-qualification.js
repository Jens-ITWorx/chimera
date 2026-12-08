'use strict';

const crypto = require('node:crypto');
const { P15_A10_RUNTIME_PROFILE } = require('./ps5-p15-a10-runtime-profile');
const { PS5UPLOAD_RUNTIME } = require('./ps5upload-runtime-service');
const { SAMPLE_OFFSETS_MS } = require('./ps5-shellui-transition-observation');

const PROFILE_SCHEMA = 'chimera.ps5-p15-r2-profile.v2';
const PROFILE_ID = 'P15-R2-PPSA99099';
const TITLE_ID = 'PPSA99099';
const CONTENT_ID = 'UP9000-PPSA99099_00-PROSPERO00000000';
const LIBPROSPERO_REVISION = '9084c0e88cd8d7cd9c0b353b8b6b89f7d1cc4275';
const KSTUFF_REVISION = '3b2ab4a16ba43c8ab38daf7ec83cc297014e0e47';
const CONFIRMATION = 'LAUNCH VERIFY PPSA99099';
const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const SENSITIVE_KEY = /(token|secret|password|credential|private.?key|console.?host|ip.?address|origin)/i;

const PPSA_ARTIFACT = deepFreeze({
  titleId: TITLE_ID,
  contentId: CONTENT_ID,
  version: '01.000.000',
  size: 1_062_161,
  sha256: '00a1563abd7e931e2e2d37b0186d2f479053af2179ebbc18717b36b7a4feebab',
  sourceRevision: LIBPROSPERO_REVISION,
});

const PRODUCTION_RUNTIME = deepFreeze({
  version: PS5UPLOAD_RUNTIME.version,
  revision: PS5UPLOAD_RUNTIME.revision,
  engineSha256: PS5UPLOAD_RUNTIME.engineSha256,
  payloadSha256: PS5UPLOAD_RUNTIME.payloadSha256,
});

const A10_OBSERVER = deepFreeze({
  identity: P15_A10_RUNTIME_PROFILE.identity,
  observationSchema: P15_A10_RUNTIME_PROFILE.observationSchema,
  baseRevision: P15_A10_RUNTIME_PROFILE.baseRevision,
  sourceSha256: P15_A10_RUNTIME_PROFILE.sourceSha256,
  diffSha256: P15_A10_RUNTIME_PROFILE.diffSha256,
  engineSha256: P15_A10_RUNTIME_PROFILE.engine.sha256,
  payloadSha256: P15_A10_RUNTIME_PROFILE.payload.sha256,
  scheduleMs: [...SAMPLE_OFFSETS_MS],
});

const INSTALLED_REQUIRED = Object.freeze([
  'scanCoverageComplete',
  'scanCurrent',
  'titleIdExact',
  'contentIdExact',
  'versionExact',
  'applicationDrmTypeExpected',
  'sonyManagedInstallation',
  'appPkgPresent',
  'appPkgFullRead',
  'appPkgSizeCoherent',
  'appPkgHashStable',
  'paramJsonPresent',
  'paramJsonMatchesReference',
  'sourceManifestEbootPresent',
  'manifestCoverageComplete',
  'materiallyComplete',
  'ghostRegistrationAbsent',
  'mountRedirectAbsent',
]);

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
}

function gitTreeDigest(tree) {
  return crypto.createHash('sha256').update(`git-tree:${tree}`).digest('hex');
}

function clone(value) {
  return structuredClone(value);
}

function assertNoSecrets(value, at = 'profile') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) {
      throw coded('P15-R2 evidence contains a forbidden host or secret field.', 'P15_R2_PROFILE_SECRET', { field: `${at}.${key}` });
    }
    assertNoSecrets(child, `${at}.${key}`);
  }
}

function normalizeSha256(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeRevision(value) {
  return String(value || '').trim().toLowerCase();
}

function assessP15R2Dependencies(input = {}) {
  const ftpOnline = input.ftp?.online === true;
  const alternativeComplete = input.alternativeInstalledContentProvider?.complete === true;
  const blocking = [];
  if (!ftpOnline && !alternativeComplete) blocking.push('installed_content_provider_unavailable');
  const optionalOffline = Object.entries(input.optionalProviders || {})
    .filter(([, online]) => online !== true)
    .map(([name]) => name);
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-dependencies.v1',
    ready: blocking.length === 0,
    installedContentProvider: ftpOnline ? 'ftp' : alternativeComplete ? 'alternative' : null,
    blocking,
    optionalOffline,
  });
}

function assessP15R2InstalledContent(input = {}) {
  const evidence = clone(input || {});
  const falseFields = INSTALLED_REQUIRED.filter(field => evidence[field] === false);
  const missingFields = INSTALLED_REQUIRED.filter(field => evidence[field] !== true && evidence[field] !== false);
  let status = 'installed_unproven';
  if (evidence.installedObserved === false) status = 'not_installed';
  else if (evidence.installedObserved === true && falseFields.length > 0) status = 'installed_incomplete';
  else if (evidence.installedObserved === true && missingFields.length === 0) status = 'installed_complete';
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-installed-content.v1',
    titleId: TITLE_ID,
    contentId: CONTENT_ID,
    status,
    installedObserved: evidence.installedObserved === true,
    falseFields,
    missingFields,
    transportHashComparisonRequired: false,
    evidenceDigest: digest(evidence),
    evidence,
  });
}

function assessP15R2Runtime(input = {}) {
  const reasons = [];
  if (input.production?.identityExact !== true
      || input.production?.status !== 'exact'
      || input.production?.lane !== 'production') reasons.push('production_runtime_identity_unproven');
  if (normalizeRevision(input.ps5uploadRevision) !== A10_OBSERVER.baseRevision
      || normalizeSha256(input.engineSha256) !== A10_OBSERVER.engineSha256
      || normalizeSha256(input.payloadSha256) !== A10_OBSERVER.payloadSha256
      || input.identityExact !== true) reasons.push('active_runtime_identity_unproven');
  if (normalizeRevision(input.kstuffRevision) !== KSTUFF_REVISION || input.kstuffIdentityExact !== true) {
    reasons.push('active_kstuff_identity_unproven');
  }
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-runtime.v1',
    exact: reasons.length === 0,
    reasons,
    production: {
      status: String(input.production?.status || '') || null,
      lane: String(input.production?.lane || '') || null,
      identityExact: input.production?.identityExact === true,
    },
    ps5uploadRevision: normalizeRevision(input.ps5uploadRevision) || null,
    engineSha256: normalizeSha256(input.engineSha256) || null,
    payloadSha256: normalizeSha256(input.payloadSha256) || null,
    kstuffRevision: normalizeRevision(input.kstuffRevision) || null,
  });
}

function assessP15R2Observer(input = {}) {
  const schedule = Array.isArray(input.scheduleMs) ? input.scheduleMs.map(Number) : [];
  const exact = input.identityExact === true
    && input.identity === A10_OBSERVER.identity
    && input.observationSchema === A10_OBSERVER.observationSchema
    && normalizeRevision(input.baseRevision) === A10_OBSERVER.baseRevision
    && normalizeSha256(input.sourceSha256) === A10_OBSERVER.sourceSha256
    && normalizeSha256(input.diffSha256) === A10_OBSERVER.diffSha256
    && normalizeSha256(input.engineSha256) === A10_OBSERVER.engineSha256
    && normalizeSha256(input.payloadSha256) === A10_OBSERVER.payloadSha256
    && JSON.stringify(schedule) === JSON.stringify(A10_OBSERVER.scheduleMs);
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-observer.v1',
    exact,
    reasons: exact ? [] : ['observer_identity_unproven'],
    identity: String(input.identity || '') || null,
    baseRevision: normalizeRevision(input.baseRevision) || null,
    scheduleMs: schedule,
  });
}

function assessP15R2Foreground(input = {}) {
  const applicationProcesses = Array.isArray(input.applicationProcesses) ? input.applicationProcesses : [];
  const runningBigAppId = Number(input.runningBigAppId);
  const shellUiPid = Number(input.shellUiPid);
  const inventoryComplete = input.inventoryComplete === true;
  const idleBigApp = runningBigAppId === -1 || runningBigAppId === 0;
  const shellUiExact = Number.isSafeInteger(shellUiPid) && shellUiPid > 0;
  const processesValid = applicationProcesses.every(process => process && typeof process === 'object'
    && Number.isSafeInteger(Number(process.pid)) && Number(process.pid) > 0
    && typeof process.titleId === 'string');
  const clean = inventoryComplete && idleBigApp && shellUiExact && processesValid && applicationProcesses.length === 0;
  const reasons = [];
  if (!inventoryComplete) reasons.push('process_inventory_incomplete');
  if (!idleBigApp) reasons.push('big_app_not_idle');
  if (!shellUiExact) reasons.push('shellui_pid_unproven');
  if (!processesValid || applicationProcesses.length > 0) reasons.push('application_process_present');
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-foreground.v1',
    clean,
    reasons,
    inventoryComplete,
    shellUiPid: shellUiExact ? shellUiPid : null,
    runningBigAppId: Number.isSafeInteger(runningBigAppId) ? runningBigAppId : null,
    applicationProcesses: clone(applicationProcesses),
  });
}

function createP15R2Profile(input = {}) {
  assertNoSecrets(input);
  const installed = assessP15R2InstalledContent(input.installedContent);
  const runtime = assessP15R2Runtime(input.runtime);
  const observer = assessP15R2Observer(input.observer);
  const foreground = assessP15R2Foreground(input.foreground);
  const repository = input.repository || {};
  const commit = normalizeRevision(repository.commit);
  const tree = normalizeRevision(repository.tree);
  const workingTreeDigest = normalizeSha256(repository.workingTreeDigest);
  const firmware = String(input.firmware || '').trim();
  const reasons = [];
  if (!REVISION.test(commit) || !REVISION.test(tree) || !SHA256.test(workingTreeDigest) || workingTreeDigest !== gitTreeDigest(tree)) reasons.push('repository_identity_unproven');
  if (firmware !== '9.60') reasons.push('firmware_identity_unproven');
  if (installed.status !== 'installed_complete') reasons.push('installed_content_integrity_unproven');
  reasons.push(...runtime.reasons, ...observer.reasons);
  if (!foreground.clean) reasons.push('foreground_not_clean');
  if (reasons.length > 0) {
    throw coded('P15-R2 profile cannot be frozen until every read-only gate is exact.', 'P15_R2_PROFILE_UNPROVEN', { reasons: [...new Set(reasons)] });
  }
  const body = {
    schema: PROFILE_SCHEMA,
    id: PROFILE_ID,
    titleId: TITLE_ID,
    contentId: CONTENT_ID,
    artifact: clone(PPSA_ARTIFACT),
    repository: { commit, tree, workingTreeDigest },
    firmware,
    installedContent: installed,
    runtime,
    observer,
    foreground,
  };
  return deepFreeze({ ...body, fingerprint: digest(body) });
}

function isP15R2Profile(value) {
  if (!value || value.schema !== PROFILE_SCHEMA || value.id !== PROFILE_ID) return false;
  const body = clone(value);
  const fingerprint = normalizeSha256(body.fingerprint);
  delete body.fingerprint;
  return SHA256.test(fingerprint) && digest(body) === fingerprint;
}

function assessP15R2LaunchReadiness(input = {}) {
  const profile = isP15R2Profile(input) ? input : null;
  const installed = profile?.installedContent || assessP15R2InstalledContent(input.installedContent);
  const runtime = profile?.runtime || assessP15R2Runtime(input.runtime);
  const observer = profile?.observer || assessP15R2Observer(input.observer);
  const foreground = profile?.foreground || assessP15R2Foreground(input.foreground);
  const reasons = [];
  if (installed.status !== 'installed_complete') reasons.push('installed_content_integrity_unproven');
  reasons.push(...runtime.reasons, ...observer.reasons);
  if (!foreground.clean) reasons.push('foreground_not_clean');
  if (!profile) {
    const repository = input.repository || {};
    const tree = normalizeRevision(repository.tree);
    if (!REVISION.test(normalizeRevision(repository.commit)) || !REVISION.test(tree)
        || normalizeSha256(repository.workingTreeDigest) !== gitTreeDigest(tree)) {
      reasons.push('repository_identity_unproven');
    }
    if (String(input.firmware || '') !== '9.60') reasons.push('firmware_identity_unproven');
  }
  const uniqueReasons = [...new Set(reasons)];
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-readiness.v1',
    profileId: profile?.id || null,
    profileFingerprint: profile?.fingerprint || null,
    titleId: TITLE_ID,
    launchEligible: uniqueReasons.length === 0,
    reasons: uniqueReasons,
    launchBudget: { state: 'blocked', used: 0, total: 1, remaining: 1 },
    confirmation: uniqueReasons.length === 0 ? CONFIRMATION : null,
    installAuthorized: false,
    reinstallAuthorized: false,
    rebootAuthorized: false,
  });
}

function createP15R2LaunchBudget() {
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-launch-budget.v1',
    state: 'blocked',
    used: 0,
    total: 1,
    profileFingerprint: null,
    operationId: null,
    terminalOutcome: null,
  });
}

function validateBudget(state) {
  if (!state || state.schema !== 'chimera.ps5-p15-r2-launch-budget.v1'
      || !['blocked', 'armed', 'consumed'].includes(state.state)
      || !Number.isSafeInteger(state.used) || state.used < 0 || state.used > 1 || state.total !== 1) {
    throw coded('P15-R2 launch budget state is corrupt.', 'P15_R2_LAUNCH_BUDGET_CORRUPT');
  }
}

function armP15R2LaunchBudget(state, readiness) {
  validateBudget(state);
  if (state.state === 'consumed') throw coded('P15-R2 one-run launch budget is final.', 'P15_R2_LAUNCH_BUDGET_FINAL');
  if (state.state === 'armed') throw coded('P15-R2 launch budget was already armed.', 'P15_R2_LAUNCH_BUDGET_ALREADY_ARMED');
  if (readiness?.launchEligible !== true || !SHA256.test(normalizeSha256(readiness.profileFingerprint))
      || readiness.confirmation !== CONFIRMATION) {
    throw coded('P15-R2 launch budget cannot arm before exact profile readiness.', 'P15_R2_LAUNCH_BUDGET_BLOCKED');
  }
  return deepFreeze({ ...clone(state), state: 'armed', profileFingerprint: normalizeSha256(readiness.profileFingerprint) });
}

function consumeP15R2LaunchBudget(state, input = {}) {
  validateBudget(state);
  if (state.state !== 'armed' || state.used !== 0) {
    throw coded('P15-R2 launch budget is not armed.', state.state === 'consumed' ? 'P15_R2_LAUNCH_BUDGET_FINAL' : 'P15_R2_LAUNCH_BUDGET_BLOCKED');
  }
  const operationId = String(input.operationId || '').trim();
  if (input.confirmation !== CONFIRMATION || normalizeSha256(input.profileFingerprint) !== state.profileFingerprint
      || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/.test(operationId)) {
    throw coded('P15-R2 launch dispatch confirmation is invalid.', 'P15_R2_LAUNCH_CONFIRMATION_INVALID');
  }
  return deepFreeze({ ...clone(state), state: 'consumed', used: 1, operationId, terminalOutcome: 'dispatch_started_outcome_pending' });
}

function stableExactProcess(samples) {
  const exact = samples.filter(sample => sample?.processInventoryComplete === true
    && String(sample?.targetTitleId || '').toUpperCase() === TITLE_ID
    && Number.isSafeInteger(Number(sample?.targetPid)) && Number(sample.targetPid) > 0
    && Number.isSafeInteger(Number(sample?.observedAfterMs)) && Number(sample.observedAfterMs) >= 0);
  return exact.length >= 2
    && new Set(exact.map(sample => Number(sample.targetPid))).size === 1
    && Number(exact.at(-1).observedAfterMs) > Number(exact[0].observedAfterMs);
}

function classifyP15R2LaunchResult(input = {}) {
  const samples = Array.isArray(input.samples) ? input.samples : [];
  const completeInventory = samples.length > 0 && samples.every(sample => sample?.processInventoryComplete === true);
  const cleanBaseline = input.preRunningBigAppId === -1 || input.preRunningBigAppId === 0;
  const stableProcess = stableExactProcess(samples);
  const exactTitleBigApp = samples.some(sample => Number.isSafeInteger(Number(sample?.runningBigAppId))
    && Number(sample.runningBigAppId) > 0 && String(sample?.resolvedTitleId || '').toUpperCase() === TITLE_ID);
  const unattributedBigApp = samples.some(sample => Number.isSafeInteger(Number(sample?.runningBigAppId))
    && Number(sample.runningBigAppId) > 0);
  let classification = 'outcome_unknown';
  let launchVerified = false;
  if (input.lncAccepted === false) classification = 'lnc_rejected';
  else if (input.lncAccepted === true && cleanBaseline && completeInventory && stableProcess) {
    classification = 'stable_exact_title_process_observed';
    launchVerified = true;
  } else if (input.lncAccepted === true && cleanBaseline && completeInventory && exactTitleBigApp) {
    classification = 'exact_title_bigapp_observed';
  } else if (input.lncAccepted === true && cleanBaseline && completeInventory && unattributedBigApp) {
    classification = 'accepted_unattributed_bigapp';
  } else if (input.lncAccepted === true && cleanBaseline && completeInventory) {
    classification = 'accepted_without_application_transition';
  }
  return deepFreeze({
    schema: 'chimera.ps5-p15-r2-launch-result.v1',
    titleId: TITLE_ID,
    classification,
    launchVerified,
    stableExactTitleProcess: stableProcess,
    exactTitleBigApp,
    numericBigAppUnattributed: unattributedBigApp && !exactTitleBigApp,
    contentAuthentication: { verifyImage: 'unknown', eicv: 'unknown', pfs: 'unknown' },
    launchBudgetRearmAllowed: false,
  });
}

function selectP15R2ObserverLane({ titleId, readiness } = {}) {
  const normalized = String(titleId || '').trim().toUpperCase();
  if (normalized !== TITLE_ID) return 'production';
  return readiness?.launchEligible === true && readiness?.confirmation === CONFIRMATION ? 'a10_transition' : 'blocked';
}

module.exports = {
  A10_OBSERVER,
  CONFIRMATION,
  CONTENT_ID,
  KSTUFF_REVISION,
  PPSA_ARTIFACT,
  PRODUCTION_RUNTIME,
  PROFILE_ID,
  PROFILE_SCHEMA,
  TITLE_ID,
  armP15R2LaunchBudget,
  assessP15R2Dependencies,
  assessP15R2Foreground,
  assessP15R2InstalledContent,
  assessP15R2LaunchReadiness,
  assessP15R2Observer,
  assessP15R2Runtime,
  classifyP15R2LaunchResult,
  consumeP15R2LaunchBudget,
  createP15R2LaunchBudget,
  createP15R2Profile,
  selectP15R2ObserverLane,
};
