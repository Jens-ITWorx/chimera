'use strict';

const crypto = require('node:crypto');

const SHA256 = /^[a-f0-9]{64}$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const OPERATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const EXACT_ROUTE = '/api/ps5/app/launch';
const MINIMUM_STABLE_PROCESS_MS = 10_000;
const MAX_PROCESS_SAMPLES = 64;

function coded(message, code) {
  return Object.assign(new Error(message), { code });
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return crypto.createHash('sha256').update(stable(value)).digest('hex');
}

function timestamp(value, field) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw coded(`A8 control ${field} timestamp is invalid.`, 'P15_A8_CONTROL_EVIDENCE_INVALID');
  }
  return result;
}

function titleId(value) {
  const result = String(value || '').trim().toUpperCase();
  if (!TITLE_ID.test(result)) {
    throw coded('A8 control title is invalid.', 'P15_A8_CONTROL_EVIDENCE_INVALID');
  }
  return result;
}

function sha256(value, field) {
  const result = String(value || '').trim().toLowerCase();
  if (!SHA256.test(result)) {
    throw coded(`A8 control ${field} digest is invalid.`, 'P15_A8_CONTROL_EVIDENCE_INVALID');
  }
  return result;
}

function qualifyA8ControlEvidence(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw coded('A8 control evidence is missing.', 'P15_A8_CONTROL_EVIDENCE_INVALID');
  }
  const controlTitleId = titleId(input.titleId);
  const packageClass = String(input.packageClass || '').trim();
  if (packageClass !== 'fpkg' && packageClass !== 'signed_retail') {
    throw coded('A8 control package class is invalid.', 'P15_A8_CONTROL_PACKAGE_CLASS_UNPROVEN');
  }
  if (input.route !== EXACT_ROUTE) {
    throw coded('A8 control did not use the exact launch route.', 'P15_A8_CONTROL_ROUTE_MISMATCH');
  }

  const preflight = input.preflight || {};
  const request = input.request || {};
  const preflightAt = timestamp(preflight.observedAtMs, 'preflight');
  const requestAt = timestamp(request.observedAtMs, 'request');
  if (preflight.coverageComplete !== true || preflight.truncated !== false) {
    throw coded('A8 control preflight coverage is incomplete.', 'P15_A8_CONTROL_PROCESS_EVIDENCE_INCOMPLETE');
  }
  if (preflight.exactTitleAbsent !== true || preflightAt >= requestAt
      || titleId(request.titleId) !== controlTitleId
      || request.clientRequests !== 1 || request.retryPerformed !== false
      || !OPERATION_ID.test(String(request.operationId || ''))) {
    throw coded('A8 control is not request-bound.', 'P15_A8_CONTROL_NOT_REQUEST_BOUND');
  }

  const samples = Array.isArray(input.processSamples) ? input.processSamples : [];
  if (samples.length < 2 || samples.length > MAX_PROCESS_SAMPLES) {
    throw coded('A8 control process evidence is incomplete.', 'P15_A8_CONTROL_PROCESS_EVIDENCE_INCOMPLETE');
  }
  let stablePid = null;
  let previousAt = requestAt;
  const normalizedSamples = samples.map((sample, index) => {
    const observedAtMs = timestamp(sample?.observedAtMs, `process sample ${index}`);
    const pid = Number(sample?.pid);
    if (sample?.coverageComplete !== true || sample?.truncated !== false) {
      throw coded('A8 control process coverage is incomplete.', 'P15_A8_CONTROL_PROCESS_EVIDENCE_INCOMPLETE');
    }
    if (observedAtMs <= previousAt || titleId(sample?.titleId) !== controlTitleId
        || sample?.kind !== 'app' || !Number.isSafeInteger(pid) || pid <= 0) {
      throw coded('A8 control process is not stably attributable.', 'P15_A8_CONTROL_PROCESS_NOT_STABLE');
    }
    if (stablePid == null) stablePid = pid;
    if (pid !== stablePid) {
      throw coded('A8 control process PID changed.', 'P15_A8_CONTROL_PROCESS_NOT_STABLE');
    }
    previousAt = observedAtMs;
    return { observedAtMs, coverageComplete: true, truncated: false, titleId: controlTitleId, kind: 'app', pid };
  });
  const stableDurationMs = normalizedSamples.at(-1).observedAtMs - normalizedSamples[0].observedAtMs;
  if (stableDurationMs < MINIMUM_STABLE_PROCESS_MS) {
    throw coded('A8 control process was not stable for ten seconds.', 'P15_A8_CONTROL_PROCESS_NOT_STABLE');
  }

  const packageEvidence = input.packageEvidence || {};
  const expectedFakePackage = packageClass === 'fpkg';
  if (packageEvidence.fakePackage !== expectedFakePackage) {
    throw coded('A8 control package class is not proven.', 'P15_A8_CONTROL_PACKAGE_CLASS_UNPROVEN');
  }
  const body = {
    schema: 'chimera.p15-a8-control-qualification.v1',
    titleId: controlTitleId,
    packageClass,
    qualificationScope: expectedFakePackage ? 'full_fpkg_route' : 'shellui_route_only',
    independentlyLaunchProven: true,
    sameApiRoute: EXACT_ROUTE,
    sourceEvidenceSha256: sha256(input.sourceEvidenceSha256, 'source evidence'),
    operationId: String(request.operationId),
    preflightObservedAtMs: preflightAt,
    requestObservedAtMs: requestAt,
    clientRequests: 1,
    retryPerformed: false,
    processPid: stablePid,
    processSampleCount: normalizedSamples.length,
    firstProcessObservedAtMs: normalizedSamples[0].observedAtMs,
    lastProcessObservedAtMs: normalizedSamples.at(-1).observedAtMs,
    stableDurationMs,
    stableExactTitleProcess: true,
    artifactSha256: sha256(packageEvidence.artifactSha256, 'artifact'),
    installedEvidenceSha256: sha256(packageEvidence.installedEvidenceSha256, 'installed evidence'),
  };
  return deepFreeze({ ...body, qualificationDigest: digest(body) });
}

function qualifyA8ControlOperation(input = {}) {
  const operation = input.operation || {};
  const launchEvidence = operation.launchEvidence || {};
  const runtime = launchEvidence.runtime || {};
  const request = launchEvidence.request || {};
  const requiredCapabilities = [
    'debugPackageRuntime', 'fpkgEnableActive', 'kernelPatchReady', 'packageInstallerReady',
    'launchServiceReady', 'processObservationReady', 'syslogObservationReady', 'foregroundClean',
  ];
  if (operation.status !== 'launch_verified' || operation.launchVerified !== true
      || operation.productionRestorable !== true
      || launchEvidence.schema !== 'chimera.ps5-fpkg-launch-evidence.v2'
      || !SHA256.test(String(launchEvidence.runtimeFingerprint || ''))
      || request.accepted !== true
      || launchEvidence.boundaries?.verifyImage !== 'passed'
      || launchEvidence.boundaries?.pfsMount !== 'passed'
      || launchEvidence.boundaries?.executable !== 'reached'
      || launchEvidence.boundaries?.process !== 'stable'
      || launchEvidence.boundaries?.basis !== 'stable-exact-title-process') {
    throw coded('A8 control operation is not durably launch-verified.', 'P15_A8_CONTROL_OPERATION_UNQUALIFIED');
  }
  if (request.route !== EXACT_ROUTE) {
    throw coded('A8 control operation used another launch route.', 'P15_A8_CONTROL_ROUTE_MISMATCH');
  }
  if (runtime.ready !== true || requiredCapabilities.some(name => runtime.capabilities?.[name] !== true)
      || !Array.isArray(runtime.runtime?.foregroundGameProcesses)
      || runtime.runtime.foregroundGameProcesses.length !== 0) {
    throw coded('A8 control preflight did not prove a complete clean foreground.', 'P15_A8_CONTROL_PROCESS_EVIDENCE_INCOMPLETE');
  }
  const processSamples = (Array.isArray(launchEvidence.rawEvidence) ? launchEvidence.rawEvidence : [])
    .filter(item => item?.summary?.observed === true)
    .map(item => ({
      observedAtMs: item.observedAt,
      coverageComplete: item.summary.processListTruncated === false,
      truncated: item.summary.processListTruncated === true,
      titleId: item.summary.process?.titleId,
      kind: item.summary.process?.kind || 'app',
      pid: item.summary.process?.pid,
    }));
  return qualifyA8ControlEvidence({
    titleId: operation.titleId,
    packageClass: input.packageClass,
    sourceEvidenceSha256: input.sourceEvidenceSha256,
    route: request.route,
    preflight: {
      observedAtMs: launchEvidence.preflightCompletedAt,
      coverageComplete: true,
      truncated: false,
      exactTitleAbsent: true,
    },
    request: {
      observedAtMs: launchEvidence.requestedAt,
      operationId: operation.id,
      titleId: request.titleId,
      clientRequests: 1,
      retryPerformed: request.clientAutomaticRetry !== false,
    },
    processSamples,
    packageEvidence: input.packageEvidence,
  });
}

function verifyA8ControlQualification(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw coded('A8 control qualification is missing.', 'P15_A8_CONTROL_QUALIFICATION_CORRUPT');
  }
  const copy = structuredClone(value);
  const qualificationDigest = String(copy.qualificationDigest || '').toLowerCase();
  delete copy.qualificationDigest;
  if (!SHA256.test(qualificationDigest) || digest(copy) !== qualificationDigest
      || copy.schema !== 'chimera.p15-a8-control-qualification.v1'
      || copy.independentlyLaunchProven !== true || copy.sameApiRoute !== EXACT_ROUTE
      || copy.stableExactTitleProcess !== true || copy.stableDurationMs < MINIMUM_STABLE_PROCESS_MS) {
    throw coded('A8 control qualification integrity failed.', 'P15_A8_CONTROL_QUALIFICATION_CORRUPT');
  }
  return value;
}

module.exports = {
  EXACT_ROUTE,
  MINIMUM_STABLE_PROCESS_MS,
  qualifyA8ControlOperation,
  qualifyA8ControlEvidence,
  verifyA8ControlQualification,
};
