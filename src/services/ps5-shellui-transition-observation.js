'use strict';

const crypto = require('node:crypto');
const { normalizeShellUiLaunchObservation } = require('./ps5-shellui-launch-observation');

const BASE_REVISION = 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41';
const IDENTITY = 'chimera-p15-shellui-transition-observe-v1';
const SCHEMA = 'ps5upload.shellui-transition-observation.v1';
const LEGACY_IDENTITY = 'chimera-p15-shellui-observe-v1';
const LEGACY_SCHEMA = 'ps5upload.shellui-launch-observation.v1';
const SAMPLE_OFFSETS_MS = Object.freeze([0, 50, 100, 250, 500, 1000, 2000]);
const APPLICATION_TRANSITION_CLASSIFICATIONS = new Set([
  'lnc_not_accepted',
  'outcome_unknown',
  'exact_target_process_observed',
  'big_app_transition_observed_unattributed',
  'accepted_lnc_without_big_app_transition',
]);
const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;

const BASE_KEYS = Object.freeze([
  'schema', 'diagnostic_identity', 'base_revision', 'operation_id', 'title_id',
  'shellui', 'foreground_user_present', 'attempts', 'internal_retry_occurred',
  'retry_delay_ms', 'terminal_attempt_index', 'terminal_wrapper_rc',
  'terminal_wrapper_hex', 'provider_normalized_result', 'provider_accepted',
  'application_transition',
]);
const TRANSITION_KEYS = Object.freeze(['pre_running_big_app_id', 'samples']);
const SAMPLE_KEYS = Object.freeze([
  'scheduled_offset_ms', 'observed_after_ms', 'running_big_app_id', 'shellui_pid',
  'process_inventory_complete', 'target_pid',
]);

function failure(message, code = 'PS5_FPKG_TRANSITION_OBSERVATION_INVALID', details = null) {
  return Object.assign(new Error(message), { code, details });
}
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure(`${label} moet een object zijn.`);
  return value;
}
function exactKeys(value, expected, label) {
  const keys = Object.keys(value).sort();
  const accepted = [...expected].sort();
  if (keys.length !== accepted.length || keys.some((key, index) => key !== accepted[index])) {
    throw failure(`${label} heeft een onbekende of ontbrekende veldset.`, undefined, { label, keys });
  }
}
function int32(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < -2147483648 || number > 2147483647) throw failure(`${label} is geen geldige int32.`);
  return number;
}
function positivePidOrNull(value, label) {
  if (value == null) return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw failure(`${label} is geen geldige PID.`);
  return number;
}
function boolean(value, label) {
  if (typeof value !== 'boolean') throw failure(`${label} moet boolean zijn.`);
  return value;
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
function legacyObservation(input) {
  const copy = { ...input, schema: LEGACY_SCHEMA, diagnostic_identity: LEGACY_IDENTITY };
  delete copy.application_transition;
  return copy;
}

function idleBigAppId(value) {
  return value === -1 || value === 0;
}

function classifyApplicationTransition({ providerAccepted, preRunningBigAppId, samples, shellUiStable, inventoryComplete, timingQualified }) {
  const exactTargetProcessObserved = samples.some(sample => sample.targetPid != null);
  const firstPositive = samples.find(sample => sample.runningBigAppId > 0 && sample.runningBigAppId !== preRunningBigAppId) || null;
  const bigAppTransitionObserved = Boolean(firstPositive);
  const cleanBaseline = idleBigAppId(preRunningBigAppId);
  const bigAppSampleDomainQualified = samples.every(sample => idleBigAppId(sample.runningBigAppId) || sample.runningBigAppId > 0);
  const outcomeQualified = providerAccepted && cleanBaseline && shellUiStable && inventoryComplete
    && timingQualified && bigAppSampleDomainQualified;
  const classification = !providerAccepted
    ? 'lnc_not_accepted'
    : !outcomeQualified
    ? 'outcome_unknown'
    : exactTargetProcessObserved
      ? 'exact_target_process_observed'
      : bigAppTransitionObserved
        ? 'big_app_transition_observed_unattributed'
        : 'accepted_lnc_without_big_app_transition';
  return {
    baselineIdleSentinel: cleanBaseline ? preRunningBigAppId : null,
    bigAppSampleDomainQualified,
    bigAppTransitionObserved,
    cleanBaseline,
    exactTargetProcessObserved,
    firstPositiveOffsetMs: firstPositive?.observedAfterMs ?? null,
    outcomeQualified,
    classification,
  };
}

function reclassifyRetainedApplicationTransition(diagnostic) {
  if (diagnostic?.applicationTransition == null) return null;
  try {
    const transition = object(diagnostic?.applicationTransition, 'retained.applicationTransition');
    if (transition.schema !== 'chimera.ps5-shellui-application-transition.v1'
      || !Array.isArray(transition.samples) || transition.samples.length !== SAMPLE_OFFSETS_MS.length) {
      throw failure('Retained application transition has an unknown schema or incomplete sample set.');
    }
    const retainedClassification = String(transition.classification || '');
    if (!APPLICATION_TRANSITION_CLASSIFICATIONS.has(retainedClassification)) {
      throw failure('Retained application transition has an unknown classification.');
    }
    const preRunningBigAppId = int32(transition.preRunningBigAppId, 'retained.preRunningBigAppId');
    let priorObservedAfterMs = -1;
    const samples = transition.samples.map((entry, index) => {
      const sample = object(entry, `retained.sample[${index}]`);
      const scheduledOffsetMs = Number(sample.scheduledOffsetMs);
      const observedAfterMs = Number(sample.observedAfterMs);
      if (scheduledOffsetMs !== SAMPLE_OFFSETS_MS[index] || !Number.isSafeInteger(observedAfterMs)
        || observedAfterMs < scheduledOffsetMs || observedAfterMs < priorObservedAfterMs
        || observedAfterMs > 60000) throw failure('Retained sample timing is invalid.');
      priorObservedAfterMs = observedAfterMs;
      return {
        scheduledOffsetMs, observedAfterMs,
        runningBigAppId: int32(sample.runningBigAppId, `retained.sample[${index}].runningBigAppId`),
        shellUiPid: positivePidOrNull(sample.shellUiPid, `retained.sample[${index}].shellUiPid`),
        processInventoryComplete: boolean(sample.processInventoryComplete, `retained.sample[${index}].processInventoryComplete`),
        targetPid: positivePidOrNull(sample.targetPid, `retained.sample[${index}].targetPid`),
      };
    });
    const shellUi = object(diagnostic?.shellUi, 'retained.shellUi');
    const shellUiPid = positivePidOrNull(shellUi.pidBefore, 'retained.shellUi.pidBefore');
    if (shellUiPid == null) throw failure('Retained ShellUI PID is missing.');
    const shellUiStable = boolean(shellUi.sameProcess, 'retained.shellUi.sameProcess')
      && samples.every(sample => sample.shellUiPid === shellUiPid);
    const inventoryComplete = samples.every(sample => sample.processInventoryComplete);
    const timingQualified = samples.at(-1).observedAfterMs <= 4000;
    const result = classifyApplicationTransition({
      providerAccepted: boolean(diagnostic?.providerAccepted, 'retained.providerAccepted'),
      preRunningBigAppId, samples, shellUiStable, inventoryComplete, timingQualified,
    });
    return deepFreeze({
      schema: 'chimera.ps5-shellui-application-transition-retrospective.v1',
      retainedClassification,
      retrospectiveClassification: result.classification,
      classificationChanged: retainedClassification !== result.classification,
      baselineIdleSentinel: result.baselineIdleSentinel,
      cleanBaseline: result.cleanBaseline,
      bigAppSampleDomainQualified: result.bigAppSampleDomainQualified,
      shellUiStable,
      inventoryComplete,
      timingQualified,
      bigAppTransitionObserved: result.bigAppTransitionObserved,
      exactTargetProcessObserved: result.exactTargetProcessObserved,
      outcomeQualified: result.outcomeQualified,
      launchVerified: false,
      productionRestorable: false,
      sourceRecordMutated: false,
      interpretation: 'The immutable retained record is reclassified without changing its stored bytes or launch outcome.',
    });
  } catch (error) {
    return deepFreeze({
      schema: 'chimera.ps5-shellui-application-transition-retrospective.v1',
      retainedClassification: null,
      retrospectiveClassification: 'invalid_retained_transition',
      classificationChanged: false,
      launchVerified: false,
      productionRestorable: false,
      sourceRecordMutated: false,
      errorCode: String(error?.code || 'PS5_FPKG_TRANSITION_OBSERVATION_INVALID'),
    });
  }
}

function normalizeShellUiTransitionObservation(value, { operationId, titleId } = {}) {
  const input = object(value, 'transitionObservation');
  exactKeys(input, BASE_KEYS, 'transitionObservation');
  if (input.schema !== SCHEMA || input.diagnostic_identity !== IDENTITY || input.base_revision !== BASE_REVISION) {
    throw failure('Onbekende ShellUI-transitionruntime.', 'PS5_FPKG_DIAGNOSTIC_IDENTITY');
  }
  let base;
  try {
    base = normalizeShellUiLaunchObservation(legacyObservation(input), {
      expectedIdentity: LEGACY_IDENTITY, operationId, titleId,
    });
  } catch (error) {
    throw failure('De ingebedde LNC-observatie is ongeldig.', error.code || undefined, error.details || null);
  }
  const transition = object(input.application_transition, 'application_transition');
  exactKeys(transition, TRANSITION_KEYS, 'application_transition');
  const preRunningBigAppId = int32(transition.pre_running_big_app_id, 'pre_running_big_app_id');
  if (!Array.isArray(transition.samples) || transition.samples.length !== SAMPLE_OFFSETS_MS.length) {
    throw failure('De ShellUI-transitiesamples zijn onvolledig.');
  }
  let priorObservedAfterMs = -1;
  const samples = transition.samples.map((entry, index) => {
    const sample = object(entry, `sample[${index}]`);
    exactKeys(sample, SAMPLE_KEYS, `sample[${index}]`);
    const scheduledOffsetMs = Number(sample.scheduled_offset_ms);
    const observedAfterMs = Number(sample.observed_after_ms);
    if (scheduledOffsetMs !== SAMPLE_OFFSETS_MS[index]) throw failure('De ShellUI-sampleoffsets wijken af van het vaste profiel.');
    if (!Number.isSafeInteger(observedAfterMs) || observedAfterMs < scheduledOffsetMs
      || observedAfterMs < priorObservedAfterMs || observedAfterMs > 60000) {
      throw failure('De werkelijke ShellUI-sampletiming is ongeldig of niet monotoon.');
    }
    priorObservedAfterMs = observedAfterMs;
    return Object.freeze({
      scheduledOffsetMs,
      observedAfterMs,
      runningBigAppId: int32(sample.running_big_app_id, `sample[${index}].running_big_app_id`),
      shellUiPid: positivePidOrNull(sample.shellui_pid, `sample[${index}].shellui_pid`),
      processInventoryComplete: boolean(sample.process_inventory_complete, `sample[${index}].process_inventory_complete`),
      targetPid: positivePidOrNull(sample.target_pid, `sample[${index}].target_pid`),
    });
  });
  const shellUiStable = base.shellUi.sameProcess
    && samples.every(sample => sample.shellUiPid === base.shellUi.pidBefore);
  const inventoryComplete = samples.every(sample => sample.processInventoryComplete);
  const timingQualified = samples.at(-1).observedAfterMs <= 4000;
  const classification = classifyApplicationTransition({
    providerAccepted: base.providerAccepted,
    preRunningBigAppId, samples, shellUiStable, inventoryComplete, timingQualified,
  });
  return deepFreeze({
    ...base,
    schema: SCHEMA,
    diagnosticIdentity: IDENTITY,
    applicationTransition: {
      schema: 'chimera.ps5-shellui-application-transition.v1',
      preRunningBigAppId,
      samples,
      sampleOffsetsMs: [...SAMPLE_OFFSETS_MS],
      baselineIdleSentinel: classification.baselineIdleSentinel,
      cleanBaseline: classification.cleanBaseline,
      bigAppSampleDomainQualified: classification.bigAppSampleDomainQualified,
      shellUiStable,
      inventoryComplete,
      timingQualified,
      bigAppTransitionObserved: classification.bigAppTransitionObserved,
      firstPositiveOffsetMs: classification.firstPositiveOffsetMs,
      exactTargetProcessObserved: classification.exactTargetProcessObserved,
      outcomeQualified: classification.outcomeQualified,
      classification: classification.classification,
      launchVerified: false,
      productionRestorable: false,
    },
  });
}

function artifact(value, label) {
  const input = object(value, label);
  const path = String(input.path || '').trim().replaceAll('\\', '/');
  const size = Number(input.size);
  const sha256 = String(input.sha256 || '').trim().toLowerCase();
  if (!path || path.includes('\0') || !Number.isSafeInteger(size) || size <= 0 || !SHA256.test(sha256)) {
    throw failure(`${label} mist exacte artifactidentiteit.`, 'PS5_FPKG_TRANSITION_PLAN_ARTIFACT');
  }
  return { path, size, sha256 };
}
function createPs5ShellUiTransitionHostPlan({ engine, payload, source, previousResult } = {}) {
  const prior = object(previousResult, 'previousResult');
  if (String(prior.titleId || '').toUpperCase() !== 'CHIM00002'
    || prior.installedObserved !== true
    || prior.launchRequests !== 1
    || prior.clientRetries !== 0
    || prior.terminalCode !== 'PS5_FPKG_SHELLUI_LAUNCH_FLOW_FAILED') {
    throw failure('A10 vereist het exacte terminale A9-resultaat.', 'PS5_FPKG_TRANSITION_PLAN_PRECONDITION');
  }
  const sourceInput = object(source, 'source');
  const revision = String(sourceInput.revision || '').toLowerCase();
  const sourceSha256 = String(sourceInput.sha256 || '').toLowerCase();
  const diffSha256 = String(sourceInput.diffSha256 || '').toLowerCase();
  if (!REVISION.test(revision) || revision !== BASE_REVISION || !SHA256.test(sourceSha256) || !SHA256.test(diffSha256)) {
    throw failure('A10 vereist exacte bron- en diffprovenance.', 'PS5_FPKG_TRANSITION_PLAN_SOURCE');
  }
  const body = {
    schema: 'chimera.p15-a10-shellui-transition-host-plan.v1',
    phase: 'P15-A10',
    purpose: 'Observe the downstream application transition after an accepted LNC call without changing package semantics.',
    runtime: {
      identity: IDENTITY,
      observationSchema: SCHEMA,
      baseRevision: BASE_REVISION,
      sampleOffsetsMs: [...SAMPLE_OFFSETS_MS],
      engine: artifact(engine, 'engine'),
      payload: artifact(payload, 'payload'),
      sourceSha256,
      diffSha256,
    },
    supersedesOnly: 'A9 metadata-as-sufficient-fix hypothesis',
    previousResult: {
      titleId: 'CHIM00002',
      installedObserved: true,
      launchRequests: 1,
      clientRetries: 0,
      terminalCode: prior.terminalCode,
    },
    consumedTitleIds: ['FAKE00000', 'CHIM00001', 'CHIM00002'],
    requiresFreshDistinctTitle: true,
    liveActionAuthorized: false,
    automaticRetryAllowed: false,
    reinstallAllowed: false,
    packageSemanticChangeAllowed: false,
    separateExactConfirmationsRequired: ['runtime-stage', 'profile-payload-start', 'fresh-control-install', 'fresh-control-launch'],
    successStillRequiresStableExactTitleProcess: true,
    productionRestorable: false,
  };
  const planDigest = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  return deepFreeze({ ...body, planDigest });
}

module.exports = {
  BASE_REVISION,
  IDENTITY,
  SAMPLE_OFFSETS_MS,
  SCHEMA,
  createPs5ShellUiTransitionHostPlan,
  normalizeShellUiTransitionObservation,
  reclassifyRetainedApplicationTransition,
};
